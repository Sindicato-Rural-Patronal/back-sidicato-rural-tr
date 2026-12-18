import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { hash } from 'bcrypt';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { Permission } from '../generated/prisma/enums.js';
import { createTestApp } from './helpers/create-test-app.js';
import { createTestPrisma, cleanDatabase, seedSuperAdmin, loginAndGetToken, bearer } from './helpers/db.js';

// Documentos do site (decisão 012, parte A; SR-191): /public-documents e
// /admin/public-documents de ponta a ponta, com o banco de verdade (o PDF em
// Bytes, a soma do espaço na transação, o CHECK da vigência, a ETag, o limite
// por IP e a trilha de auditoria).

type AdminDoc = {
    id: string;
    category: string;
    title: string;
    description: string | null;
    validFrom: string | null;
    validUntil: string | null;
    registrationNumber: string | null;
    protocolDate: string | null;
    isPublished: boolean;
    status: string;
    isCurrent: boolean;
    validityEnded: boolean;
    file: {
        originalName: string;
        size: number;
        uploadedAt: string;
    } | null;
    createdById: string | null;
    updatedById: string | null;
};

let app: FastifyInstance;
let prisma: PrismaClient;
let superToken: string;
let readOnly: string;
let updateOnly: string;
let noPerms: string;
let createOnly: string;

async function adminWith(username: string, permissions: Permission[]): Promise<string> {
    const rule = await prisma.rule.create({ data: { name: `RULE_${username}`,
        description: 'x',
        permissions } });
    const person = await prisma.userData.create({ data: { name: `ADMIN ${username}`,
        phone: '44900000000' } });
    await prisma.userAdmin.create({
        data: { username,
            passwordHash: await hash('Senha12345!', 4),
            userDataId: person.id,
            rulesId: rule.id },
    });
    return loginAndGetToken(app, username, 'Senha12345!');
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const call = (method: Method, url: string, payload?: object, token: string | null = superToken) =>
    app.inject({
        method,
        url,
        headers: token ? bearer(token) : {},
        ...(payload !== undefined && { payload }),
    });

/** Um PDF mínimo que passa pela conferência (assinatura e %%EOF). */
const pdf = (body = 'documento') => Buffer.from(`%PDF-1.7\n${body}\n%%EOF\n`, 'latin1');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function multipart(filename: string, content: Buffer, contentType = 'application/pdf') {
    const boundary = `----sr191${Math.random().toString(16).slice(2)}`;
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    return { payload: Buffer.concat([head, content, tail]),
        contentType: `multipart/form-data; boundary=${boundary}` };
}

function upload(id: string, content: Buffer, filename = 'cct.pdf', token: string | null = superToken, target = app) {
    const m = multipart(filename, content);
    return target.inject({ method: 'POST',
        url: `/admin/public-documents/${id}/file`,
        headers: { ...(token ? bearer(token) : {}),
            'content-type': m.contentType },
        payload: m.payload });
}

async function create(body: Record<string, unknown> = {}): Promise<AdminDoc> {
    const res = await call('POST', '/admin/public-documents', { category: 'CONVENCOES',
        title: 'Convenção coletiva 2026/2027',
        ...body });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as AdminDoc;
}

/** Documento publicado, com PDF. */
async function published(body: Record<string, unknown> = {}, content = pdf()): Promise<AdminDoc> {
    const doc = await create(body);
    expect((await upload(doc.id, content)).statusCode).toBe(200);
    const res = await call('PATCH', `/admin/public-documents/${doc.id}`, { isPublished: true });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as AdminDoc;
}

async function publicList() {
    const res = await app.inject({ method: 'GET',
        url: '/public-documents' });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
        groups: {
            category: string;
            label: string;
            documents: Record<string, unknown>[];
        }[];
    };
}

const download = (id: string, headers: Record<string, string> = {}, target = app) =>
    target.inject({ method: 'GET',
        url: `/public-documents/${id}/file?v=qualquer`,
        headers });

/** A linha da auditoria é gravada depois da resposta (onResponse): espera ela aparecer. */
async function auditRow(method: string, path: string, targetLabel?: string) {
    for (let i = 0; i < 60; i++) {
        // Com o alvo, espera a linha deste pedido, e não a de um teste anterior no mesmo caminho.
        const row = await prisma.auditLog.findFirst({ where: { method,
            path,
            ...(targetLabel !== undefined && { targetLabel }) },
        orderBy: { createdAt: 'desc' } });
        if (row) return row;
        await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(`linha de auditoria não gravada: ${method} ${path}`);
}

const clearDocuments = () => prisma.$executeRawUnsafe('TRUNCATE TABLE "PublicDocumentFile", "PublicDocument"');

beforeAll(async () => {
    prisma = createTestPrisma();
    await cleanDatabase(prisma);
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditLog"');
    await seedSuperAdmin(prisma);
    app = await createTestApp(prisma);
    superToken = await loginAndGetToken(app);
    readOnly = await adminWith('docs_leitura', ['READ_BANNER']);
    updateOnly = await adminWith('docs_edicao', ['UPDATE_BANNER']);
    noPerms = await adminWith('docs_nada', ['READ_USER']);
    createOnly = await adminWith('docs_criacao', ['CREATE_BANNER']);
});

afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
});

beforeEach(async () => {
    await clearDocuments();
});

describe('acesso (item 1)', () => {
    it('painel: 401 sem token, 403 sem a permissão de banner', async () => {
        const doc = await create();
        expect((await call('GET', '/admin/public-documents', undefined, null)).statusCode).toBe(401);
        expect((await call('GET', '/admin/public-documents', undefined, noPerms)).statusCode).toBe(403);
        expect((await call('GET', '/admin/public-documents', undefined, readOnly)).statusCode).toBe(200);
        expect((await call('GET', `/admin/public-documents/${doc.id}/file`, undefined, noPerms)).statusCode).toBe(403);
        expect((await call('POST', '/admin/public-documents', { category: 'ESTATUTO',
            title: 'Estatuto' }, updateOnly)).statusCode).toBe(403);
        expect((await call('PATCH', `/admin/public-documents/${doc.id}`, { title: 'Outro título' }, readOnly)).statusCode).toBe(403);
        expect((await upload(doc.id, pdf(), 'a.pdf', readOnly)).statusCode).toBe(403);
        expect((await upload(doc.id, pdf(), 'a.pdf', null)).statusCode).toBe(401);
        expect((await call('DELETE', `/admin/public-documents/${doc.id}`, undefined, updateOnly)).statusCode).toBe(403);
        expect((await call('PATCH', `/admin/public-documents/${doc.id}`, { title: 'Outro título' }, updateOnly)).statusCode).toBe(200);
        expect((await upload(doc.id, pdf(), 'a.pdf', updateOnly)).statusCode).toBe(200);
    });

    it('quem só tem CREATE_BANNER cria e envia o primeiro PDF, mas não troca, não edita nem publica (SR-200)', async () => {
        const res = await call('POST', '/admin/public-documents', { category: 'ESTATUTO',
            title: 'Estatuto social' }, createOnly);
        expect(res.statusCode, res.body).toBe(201);
        const doc = res.json() as AdminDoc;
        const sent = await upload(doc.id, pdf('estatuto'), 'estatuto.pdf', createOnly);
        expect(sent.statusCode, sent.body).toBe(200);
        expect(sent.json()).toMatchObject({ status: 'DRAFT',
            file: { originalName: 'estatuto.pdf' } });
        const sentRow = await auditRow('POST', `/admin/public-documents/${doc.id}/file`);
        expect(sentRow.entity).toBe('Documento do site');

        // Trocar o PDF que já existe pede UPDATE_BANNER, publicado ou não.
        const replace = await upload(doc.id, pdf('estatuto v2'), 'estatuto v2.pdf', createOnly);
        expect(replace.statusCode, replace.body).toBe(403);
        expect(replace.json()).toEqual({ error: 'Trocar o PDF exige a permissão de editar banners.' });
        const row = await prisma.publicDocumentFile.findUniqueOrThrow({ where: { documentId: doc.id } });
        expect(row.sha256).toBe(sha(pdf('estatuto')));
        // Publicar e editar seguem pedindo UPDATE_BANNER.
        expect((await call('PATCH', `/admin/public-documents/${doc.id}`, { isPublished: true }, createOnly)).statusCode).toBe(403);
        expect((await call('PATCH', `/admin/public-documents/${doc.id}`, { isPublished: true }, updateOnly)).statusCode).toBe(200);
        expect((await upload(doc.id, pdf('estatuto v3'), 'estatuto v3.pdf', createOnly)).statusCode).toBe(403);
        // Com UPDATE_BANNER, troca.
        const swapped = await upload(doc.id, pdf('estatuto v3'), 'estatuto v3.pdf', updateOnly);
        expect(swapped.statusCode, swapped.body).toBe(200);
        expect(swapped.json().file.originalName).toBe('estatuto v3.pdf');
    });

    it('dois primeiros envios ao mesmo tempo, só com CREATE_BANNER: um grava, o outro leva 403', async () => {
        const doc = await create({ title: 'Folder',
category: 'INSTITUCIONAL' });
        const results = await Promise.all([
            upload(doc.id, pdf('a'), 'a.pdf', createOnly),
            upload(doc.id, pdf('b'), 'b.pdf', createOnly),
        ]);
        expect(results.map(r => r.statusCode).sort()).toEqual([200, 403]);
        const ok = results.find(r => r.statusCode === 200)!;
        const row = await prisma.publicDocumentFile.findUniqueOrThrow({ where: { documentId: doc.id } });
        expect(row.originalName).toBe(ok.json().file.originalName);
    });

    it('as duas rotas públicas abrem sem login', async () => {
        const doc = await published();
        expect((await publicList()).groups).toHaveLength(1);
        expect((await download(doc.id)).statusCode).toBe(200);
    });
});

describe('cadastro e validações', () => {
    it('cria rascunho sem PDF, com quem criou', async () => {
        const doc = await create({ title: '  Convenção   2026 ',
            description: '',
            validFrom: '2026-05-01',
            validUntil: '2027-04-30',
            registrationNumber: 'MR002811/2025',
            protocolDate: '2025-06-10' });
        expect(doc).toMatchObject({ title: 'Convenção 2026',
            description: null,
            status: 'NO_FILE',
            isPublished: false,
            file: null,
            validFrom: '2026-05-01',
            protocolDate: '2025-06-10' });
        expect(doc.createdById).toEqual(expect.any(String));
        const row = await prisma.publicDocument.findUniqueOrThrow({ where: { id: doc.id } });
        expect(row.validFrom?.toISOString()).toBe('2026-05-01T00:00:00.000Z');
    });

    it.each([
        [{ title: 'ab' }, 'Dê um título ao documento (de 3 a 150 letras).'],
        [{ category: 'EDITAIS' }, 'Valor não aceito em "category".'],
        [{ title: undefined }, 'Informe o campo "title".'],
        [{ validFrom: '2026-13-01' }, 'Data inválida: use AAAA-MM-DD, com ano entre 1900 e 2999.'],
        [{ validFrom: '2026-05-01',
            validUntil: '2026-04-01' }, 'O fim da vigência precisa ser no mesmo dia do início ou depois.'],
        [{ isPublished: true }, 'Envie o PDF antes de publicar o documento.'],
        [{ description: 'x'.repeat(301) }, 'A descrição pode ter até 300 letras.'],
        [{ registrationNumber: 'x'.repeat(41) }, 'O nº de registro pode ter até 40 letras.'],
    ])('POST recusa %j', async (over, message) => {
        const res = await call('POST', '/admin/public-documents', { category: 'CONVENCOES',
            title: 'Convenção',
            ...over });
        expect(res.statusCode, res.body).toBe(400);
        expect(res.json()).toEqual({ error: message });
        expect(await prisma.publicDocument.count()).toBe(0);
    });

    it('PATCH: fim contra o início gravado, null limpa, corpo vazio não muda, publicar sem PDF', async () => {
        const doc = await create({ validFrom: '2026-05-01',
            validUntil: '2027-04-30',
            registrationNumber: 'MR1' });
        const url = `/admin/public-documents/${doc.id}`;
        const bad = await call('PATCH', url, { validUntil: '2026-01-01' });
        expect(bad.statusCode).toBe(400);
        expect(bad.json().error).toBe('O fim da vigência precisa ser no mesmo dia do início ou depois.');
        const cleared = await call('PATCH', url, { registrationNumber: null,
            validUntil: null });
        expect(cleared.json()).toMatchObject({ registrationNumber: null,
            validUntil: null,
            isCurrent: false });
        const empty = await call('PATCH', url, {});
        expect(empty.statusCode).toBe(200);
        expect(empty.json().title).toBe(doc.title);
        const pub = await call('PATCH', url, { isPublished: true });
        expect(pub.statusCode).toBe(400);
        expect(pub.json().error).toBe('Envie o PDF antes de publicar o documento.');
        expect((await call('PATCH', '/admin/public-documents/00000000-0000-4000-8000-000000000000', { title: 'Abc' })).statusCode).toBe(404);
    });

    it('o CHECK do banco segura a vigência invertida', async () => {
        await expect(prisma.publicDocument.create({ data: { category: 'CONVENCOES',
            title: 'X',
            validFrom: new Date('2026-05-01T00:00:00.000Z'),
            validUntil: new Date('2026-04-01T00:00:00.000Z') } })).rejects.toThrow();
    });
});

describe('envio do PDF', () => {
    it.each([
        ['vazio', Buffer.alloc(0), 'Arquivo vazio.'],
        ['imagem renomeada', Buffer.from('\x89PNG\r\n\x1a\n%%EOF', 'latin1'), 'O arquivo não é um PDF. Envie o documento em PDF.'],
        ['cortado', Buffer.from('%PDF-1.7\nmetade', 'latin1'), 'O PDF parece incompleto. Baixe o arquivo de novo e envie outra vez.'],
    ])('recusa %s', async (_name, content, message) => {
        const doc = await create();
        const res = await upload(doc.id, content);
        expect(res.statusCode, res.body).toBe(400);
        expect(res.json()).toEqual({ error: message });
        expect(await prisma.publicDocumentFile.count()).toBe(0);
    });

    it('sem arquivo → 400; documento inexistente → 404', async () => {
        const doc = await create();
        const res = await app.inject({ method: 'POST',
            url: `/admin/public-documents/${doc.id}/file`,
            headers: { ...bearer(superToken),
                'content-type': 'multipart/form-data; boundary=x' },
            payload: '--x--\r\n' });
        expect(res.statusCode, res.body).toBe(400);
        expect(res.json()).toEqual({ error: 'Nenhum arquivo enviado.' });
        const missing = await upload('00000000-0000-4000-8000-000000000000', pdf());
        expect(missing.statusCode).toBe(404);
        expect(missing.json()).toEqual({ error: 'Documento não encontrado.' });
    });

    it('acima de 10 MB → 400; acima de 15 MB → 413 do envio', async () => {
        const doc = await create();
        const eleven = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(11 * 1024 * 1024, 0x20), Buffer.from('\n%%EOF\n')]);
        const big = await upload(doc.id, eleven);
        expect(big.statusCode).toBe(400);
        expect(big.json().error).toBe('O PDF pode ter até 10 MB. Reduza o arquivo e envie de novo.');
        const huge = await upload(doc.id, Buffer.alloc(16 * 1024 * 1024, 0x20));
        expect(huge.statusCode).toBe(413);
        expect(await prisma.publicDocumentFile.count()).toBe(0);
    });

    it('o espaço de 200 MB conta só os não excluídos e não conta o PDF trocado', async () => {
        const big = 120 * 1024 * 1024;
        // O tamanho é a coluna `size`: os bytes podem ser poucos para o teste.
        const a = await create({ title: 'Documento A' });
        await prisma.publicDocumentFile.create({ data: { documentId: a.id,
            originalName: 'a.pdf',
            size: big,
            sha256: 'a'.repeat(64),
            data: pdf() } });
        const b = await create({ title: 'Documento B' });
        await prisma.publicDocumentFile.create({ data: { documentId: b.id,
            originalName: 'b.pdf',
            size: 79 * 1024 * 1024,
            sha256: 'b'.repeat(64),
            data: pdf() } });
        const c = await create({ title: 'Documento C' });
        const full = await upload(c.id, Buffer.concat([pdf(), Buffer.alloc(1024 * 1024 + 10, 0x0a), Buffer.from('%%EOF')]));
        expect(full.statusCode, full.body).toBe(409);
        expect(full.json().error).toBe('O espaço dos documentos do site acabou (200 MB). Exclua um documento antigo ou reduza o PDF.');
        // Trocar o PDF de B não conta o de B.
        expect((await upload(b.id, pdf('novo'))).statusCode).toBe(200);
        // Excluir A libera o espaço dele.
        expect((await call('DELETE', `/admin/public-documents/${a.id}`)).statusCode).toBe(204);
        expect((await upload(c.id, pdf('c'))).statusCode).toBe(200);
    });

    it('troca regrava a linha, com quem enviou', async () => {
        const doc = await create();
        const first = await upload(doc.id, pdf('v1'), 'CCT 2026.pdf');
        expect(first.json()).toMatchObject({ status: 'DRAFT',
            file: { originalName: 'CCT 2026.pdf',
                size: pdf('v1').length } });
        await upload(doc.id, pdf('v2'), 'CCT 2026 assinada.pdf');
        const rows = await prisma.publicDocumentFile.findMany({ where: { documentId: doc.id } });
        expect(rows).toHaveLength(1);
        expect(rows[0].sha256).toBe(sha(pdf('v2')));
        expect(rows[0].uploadedById).toEqual(expect.any(String));
    });
});

describe('site (itens 2, 3 e 5)', () => {
    it('só os publicados, por categoria, com as chaves exatas', async () => {
        const cct = await published({ validFrom: '2026-05-01',
            validUntil: '2099-04-30',
            registrationNumber: 'MR002811/2025',
            protocolDate: '2025-06-10' });
        await published({ category: 'INSTITUCIONAL',
            title: 'Folder institucional' });
        const draft = await create({ title: 'Rascunho' });
        await upload(draft.id, pdf());
        await create({ title: 'Sem PDF' });

        const list = await publicList();
        expect(list.groups.map(g => [g.category, g.label, g.documents.length]))
            .toEqual([['CONVENCOES', 'Convenções trabalhistas', 1], ['INSTITUCIONAL', 'Institucional', 1]]);
        const item = list.groups[0].documents[0];
        expect(Object.keys(item).sort()).toEqual(['description', 'file', 'id', 'isCurrent', 'protocolDate', 'registrationNumber', 'title', 'validFrom', 'validUntil']);
        expect(Object.keys(item.file as object).sort()).toEqual(['name', 'size', 'url']);
        expect(item).toMatchObject({ id: cct.id,
            isCurrent: true,
            validFrom: '2026-05-01',
            file: { name: 'convencao-coletiva-2026-2027.pdf',
                url: `/public-documents/${cct.id}/file?v=${sha(pdf()).slice(0, 12)}` } });
        expect(JSON.stringify(list)).not.toMatch(/cct\.pdf|createdById|uploadedBy|sha256/);
    });

    it('nada publicado → groups vazio', async () => {
        await create();
        expect(await publicList()).toEqual({ groups: [] });
    });

    it('o PDF: cabeçalhos do 200, 304 pela ETag, 404 do rascunho, do excluído e do inexistente', async () => {
        const content = pdf('conteudo do site');
        const doc = await published({}, content);
        const res = await download(doc.id);
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('application/pdf');
        expect(res.headers['content-disposition']).toBe('inline; filename="convencao-coletiva-2026-2027.pdf"');
        expect(res.headers['cache-control']).toBe('public, max-age=3600');
        expect(res.headers['etag']).toBe(`"${sha(content)}"`);
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.rawPayload.equals(content)).toBe(true);

        for (const inm of [`"${sha(content)}"`, `"outra", W/"${sha(content)}"`, '*']) {
            const cached = await download(doc.id, { 'if-none-match': inm });
            expect(cached.statusCode, inm).toBe(304);
            expect(cached.body).toBe('');
            expect(cached.headers['etag']).toBe(`"${sha(content)}"`);
            expect(cached.headers['cache-control']).toBe('public, max-age=3600');
        }
        expect((await download(doc.id, { 'if-none-match': '"outra"' })).statusCode).toBe(200);

        await call('PATCH', `/admin/public-documents/${doc.id}`, { isPublished: false });
        const draft = await download(doc.id);
        expect(draft.statusCode).toBe(404);
        expect(draft.json()).toEqual({ error: 'Documento não encontrado.' });
        expect((await download(doc.id, { 'if-none-match': '*' })).statusCode).toBe(404);

        await call('PATCH', `/admin/public-documents/${doc.id}`, { isPublished: true });
        await call('DELETE', `/admin/public-documents/${doc.id}`);
        expect((await download(doc.id)).statusCode).toBe(404);
        expect((await download('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
        expect(await publicList()).toEqual({ groups: [] });
    });

    it('trocar o PDF muda o `v` do link e a ETag (item 3)', async () => {
        const doc = await published({}, pdf('v1'));
        const before = (await publicList()).groups[0].documents[0].file as { url: string };
        const etag1 = (await download(doc.id)).headers['etag'];
        await upload(doc.id, pdf('v2'));
        const after = (await publicList()).groups[0].documents[0].file as { url: string };
        const res2 = await download(doc.id, { 'if-none-match': String(etag1) });
        expect(after.url).not.toBe(before.url);
        expect(res2.statusCode).toBe(200);
        expect(res2.headers['etag']).not.toBe(etag1);
        expect(res2.rawPayload.equals(pdf('v2'))).toBe(true);
    });

    it('"Ver PDF" do painel: rascunho sim, no-store, sem ETag; sem PDF tem mensagem própria', async () => {
        const doc = await create();
        const none = await call('GET', `/admin/public-documents/${doc.id}/file`, undefined, readOnly);
        expect(none.statusCode).toBe(404);
        expect(none.json()).toEqual({ error: 'O documento ainda não tem PDF.' });
        await upload(doc.id, pdf());
        const res = await call('GET', `/admin/public-documents/${doc.id}/file`, undefined, readOnly);
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('application/pdf');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['etag']).toBeUndefined();
        expect(res.rawPayload.equals(pdf())).toBe(true);
    });
});

describe('painel', () => {
    it('lista na ordem do site, com status e sem os excluídos (item 4)', async () => {
        const old = await published({ title: 'CCT 2024',
validFrom: '2024-05-01',
validUntil: '2025-04-30' });
        const cur = await published({ title: 'CCT 2026',
validFrom: '2026-05-01',
validUntil: '2099-04-30' });
        const est = await create({ category: 'ESTATUTO',
title: 'Estatuto' });
        const gone = await create({ title: 'Excluído' });
        await call('DELETE', `/admin/public-documents/${gone.id}`);

        const res = await call('GET', '/admin/public-documents', undefined, readOnly);
        const list = res.json() as AdminDoc[];
        expect(list.map(x => [x.id, x.status])).toEqual([[cur.id, 'PUBLISHED'], [old.id, 'PUBLISHED'], [est.id, 'NO_FILE']]);
        expect(list[1]).toMatchObject({ isCurrent: false,
validityEnded: true });
        expect(list[0]).toMatchObject({ isCurrent: true,
validityEnded: false });
        expect(JSON.stringify(list)).not.toContain('sha256');
        const row = await prisma.publicDocument.findUniqueOrThrow({ where: { id: gone.id } });
        expect(row.isDeleted).toBe(true);
        expect(row.deletedAt).not.toBeNull();
        expect((await call('DELETE', `/admin/public-documents/${gone.id}`)).statusCode).toBe(404);
    });
});

describe('auditoria (item 7)', () => {
    it('criar, enviar, trocar, editar e excluir, sem os bytes', async () => {
        const doc = await create({ title: 'CCT 2026' });
        const created = await auditRow('POST', '/admin/public-documents', 'CCT 2026');
        expect(created.entity).toBe('Documento do site');
        expect(created.targetLabel).toBe('CCT 2026');

        const filePath = `/admin/public-documents/${doc.id}/file`;
        await upload(doc.id, pdf('v1'), 'cct v1.pdf');
        const sent = await auditRow('POST', filePath);
        expect(sent.targetLabel).toBe('CCT 2026');
        expect(sent.changes).toEqual([{ field: 'file',
            before: null,
            after: `cct v1.pdf · 1 KB · ${sha(pdf('v1')).slice(0, 8)}` }]);

        await prisma.auditLog.deleteMany({ where: { path: filePath } });
        await upload(doc.id, pdf('v2'), 'cct v2.pdf');
        const replaced = await auditRow('POST', filePath);
        expect(replaced.changes).toEqual([{ field: 'file',
            before: `cct v1.pdf · 1 KB · ${sha(pdf('v1')).slice(0, 8)}`,
            after: `cct v2.pdf · 1 KB · ${sha(pdf('v2')).slice(0, 8)}` }]);

        const logs = await call('GET', `/admin/audit-logs?q=${encodeURIComponent('CCT 2026')}`);
        const summaries = (logs.json().data as { summary: string }[]).map(r => r.summary);
        expect(summaries).toContain('Trocou o PDF do documento do site "CCT 2026"');
        expect(summaries).toContain('Criou o documento do site "CCT 2026"');

        await call('PATCH', `/admin/public-documents/${doc.id}`, { isPublished: true,
            category: 'INSTITUCIONAL' });
        const edited = await auditRow('PATCH', `/admin/public-documents/${doc.id}`);
        expect(edited.changes).toEqual(expect.arrayContaining([
            { field: 'isPublished',
                before: false,
                after: true },
            { field: 'category',
                before: 'Convenções trabalhistas',
                after: 'Institucional' },
        ]));

        await call('DELETE', `/admin/public-documents/${doc.id}`);
        const removed = await auditRow('DELETE', `/admin/public-documents/${doc.id}`);
        expect(removed.targetLabel).toBe('CCT 2026');
        const all = JSON.stringify(await prisma.auditLog.findMany({ where: { entity: 'Documento do site' } }));
        expect(all).not.toContain('%PDF');
        expect(all).not.toContain(sha(pdf('v2')));
    });

    it('download público e "Ver PDF" não gravam linha', async () => {
        const doc = await published();
        // As linhas do cadastro chegam depois das respostas: espera antes de limpar.
        await auditRow('POST', `/admin/public-documents/${doc.id}/file`);
        await auditRow('PATCH', `/admin/public-documents/${doc.id}`);
        await prisma.auditLog.deleteMany();
        await download(doc.id);
        await call('GET', `/admin/public-documents/${doc.id}/file`);
        await new Promise(r => setTimeout(r, 300));
        expect(await prisma.auditLog.count()).toBe(0);
    });
});

describe('limite por IP (item 6)', () => {
    let limited: FastifyInstance;

    beforeAll(async () => {
        limited = await createTestApp(prisma, { rateLimit: true });
    });

    afterAll(async () => {
        await limited.close();
    });

    it('60 downloads por minuto; o 61º → 429, contando o 304', async () => {
        const doc = await published();
        const etag = (await download(doc.id, {}, limited)).headers['etag'];
        const codes: number[] = [];
        for (let i = 0; i < 59; i++) codes.push((await download(doc.id, i % 2 ? { 'if-none-match': String(etag) } : {}, limited)).statusCode);
        expect(new Set(codes)).toEqual(new Set([200, 304]));
        const blocked = await download(doc.id, {}, limited);
        expect(blocked.statusCode).toBe(429);
        expect(blocked.json()).toEqual({ error: 'Muitos downloads seguidos. Aguarde um minuto e tente de novo.' });
        // A lista não tem limite próprio.
        expect((await limited.inject({ method: 'GET',
            url: '/public-documents' })).statusCode).toBe(200);
    });
});
