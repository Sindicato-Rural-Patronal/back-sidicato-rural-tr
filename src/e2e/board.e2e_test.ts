import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { hash } from 'bcrypt';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { Permission } from '../generated/prisma/enums.js';
import { addWallDays, todayWallDay } from '../lib/brasilia-time.js';
import { createTestApp } from './helpers/create-test-app.js';
import { createTestPrisma, cleanDatabase, seedSuperAdmin, loginAndGetToken, bearer } from './helpers/db.js';

// Diretoria no site (decisão 009, SR-176): GET /board e /admin/board-terms de
// ponta a ponta, com o banco de verdade (o índice parcial, o CHECK, as
// transações da exclusão e da junção de cadastros e a trilha de auditoria).

type Member = {
    id: string;
    userDataId: string;
    section: string;
    position: string | null;
    isSubstitute: boolean;
    showPhoto: boolean;
    order: number;
    person: {
        id: string;
        name: string;
        avatar: string | null;
    };
};
type Term = {
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    isPublished: boolean;
    status: string;
    mandateEnded: boolean;
    members: Member[];
};

let app: FastifyInstance;
let prisma: PrismaClient;
let superToken: string;
let readOnly: string;
let updateOnly: string;
let noPerms: string;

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

let cpfSeq = 0;
/** Pessoa com tudo preenchido: CPF, e-mail, telefone, nascimento e foto. */
async function person(name: string, data: Record<string, unknown> = {}) {
    cpfSeq += 1;
    return prisma.userData.create({
        data: {
            name,
            cpf: String(10000000000 + cpfSeq),
            email: `${name.toLowerCase().replace(/\s+/g, '.')}@exemplo.com`,
            phone: '44999990000',
            birthDate: new Date('1970-05-01T00:00:00.000Z'),
            avatar: `https://storage.exemplo/avatars/${cpfSeq}.jpg`,
            ...data,
        },
    });
}

async function createTerm(body: Record<string, unknown>): Promise<Term> {
    const res = await call('POST', '/admin/board-terms', { name: 'Gestão 2024–2027',
        startDate: '2024-01-01',
        endDate: '2027-12-31',
        ...body });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as Term;
}

async function addMember(termId: string, body: Record<string, unknown>): Promise<Member> {
    const res = await call('POST', `/admin/board-terms/${termId}/members`, body);
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as Member;
}

async function publicBoard() {
    const res = await app.inject({ method: 'GET',
        url: '/board' });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
        term: {
            name: string;
            startDate: string;
            endDate: string;
        } | null;
        groups: {
            section: string;
            label: string;
            members: Record<string, unknown>[];
        }[];
    };
}

async function adminTerms(): Promise<Term[]> {
    const res = await call('GET', '/admin/board-terms');
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Term[];
}

/** Zera as gestões entre os blocos (o resto do banco fica). */
async function clearBoard() {
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "BoardMember", "BoardTerm"');
}

/** A linha da auditoria é gravada depois da resposta (onResponse): espera ela aparecer. */
async function auditRow(method: string, path: string) {
    for (let i = 0; i < 60; i++) {
        const row = await prisma.auditLog.findFirst({ where: { method,
            path },
        orderBy: { createdAt: 'desc' } });
        if (row) return row;
        await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(`linha de auditoria não gravada: ${method} ${path}`);
}

beforeAll(async () => {
    prisma = createTestPrisma();
    await cleanDatabase(prisma);
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditLog"');
    await seedSuperAdmin(prisma);
    app = await createTestApp(prisma);
    superToken = await loginAndGetToken(app);
    readOnly = await adminWith('diretoria.ver', ['READ_USER']);
    updateOnly = await adminWith('diretoria.editar', ['READ_USER', 'UPDATE_USER']);
    noPerms = await adminWith('diretoria.nada', ['READ_COURSE']);
});

afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
});

describe('permissões', () => {
    const T = randomUUID();
    const M = randomUUID();
    const routes: [Method, string, Permission][] = [
        ['GET', '/admin/board-terms', 'READ_USER'],
        ['POST', '/admin/board-terms', 'UPDATE_USER'],
        ['PATCH', `/admin/board-terms/${T}`, 'UPDATE_USER'],
        ['DELETE', `/admin/board-terms/${T}`, 'DELETE_USER'],
        ['POST', `/admin/board-terms/${T}/members`, 'UPDATE_USER'],
        ['PATCH', `/admin/board-terms/${T}/members/reorder`, 'UPDATE_USER'],
        ['PATCH', `/admin/board-terms/${T}/members/${M}`, 'UPDATE_USER'],
        ['DELETE', `/admin/board-terms/${T}/members/${M}`, 'UPDATE_USER'],
    ];

    it.each(routes)('%s %s: 401 sem token e 403 sem a permissão', async (method, url) => {
        const noToken = await call(method, url, method === 'GET' || method === 'DELETE' ? undefined : {}, null);
        expect(noToken.statusCode).toBe(401);
        const forbidden = await call(method, url, method === 'GET' || method === 'DELETE' ? undefined : {}, noPerms);
        expect(forbidden.statusCode).toBe(403);
        expect(forbidden.json()).toEqual({ error: 'Forbidden' });
    });

    it('só READ_USER vê, mas não muda; excluir a gestão com só UPDATE_USER → 403', async () => {
        await clearBoard();
        expect((await call('GET', '/admin/board-terms', undefined, readOnly)).statusCode).toBe(200);
        expect((await call('POST', '/admin/board-terms', { name: 'X1',
            startDate: '2024-01-01',
            endDate: '2024-12-31' }, readOnly)).statusCode).toBe(403);
        const t = await createTerm({});
        const del = await call('DELETE', `/admin/board-terms/${t.id}`, undefined, updateOnly);
        expect(del.statusCode).toBe(403);
        expect((await call('PATCH', `/admin/board-terms/${t.id}`, { isPublished: true }, updateOnly)).statusCode).toBe(200);
    });

    it('GET /board responde sem token', async () => {
        expect((await app.inject({ method: 'GET',
            url: '/board' })).statusCode).toBe(200);
    });
});

describe('gestão atual no site', () => {
    it('rascunho com membros não aparece; publicar aparece; gestão com início amanhã não aparece', async () => {
        await clearBoard();
        expect(await publicBoard()).toEqual({ term: null,
            groups: [] });

        const joao = await person('JOAO DA SILVA');
        const maria = await person('MARIA SOUZA');
        const t = await createTerm({});
        expect(t).toMatchObject({ isPublished: false,
            status: 'DRAFT',
            startDate: '2024-01-01',
            endDate: '2027-12-31',
            members: [] });
        await addMember(t.id, { userDataId: joao.id,
            section: 'DIRETORIA',
            position: 'Presidente',
            showPhoto: true });
        await addMember(t.id, { userDataId: maria.id,
            section: 'DIRETORIA',
            isSubstitute: true });
        expect(await publicBoard()).toEqual({ term: null,
            groups: [] });

        const pub = await call('PATCH', `/admin/board-terms/${t.id}`, { isPublished: true });
        expect(pub.statusCode, pub.body).toBe(200);
        expect(pub.json()).toMatchObject({ status: 'CURRENT',
            isPublished: true });
        expect(await publicBoard()).toEqual({
            term: { name: 'Gestão 2024–2027',
                startDate: '2024-01-01',
                endDate: '2027-12-31' },
            groups: [{
                section: 'DIRETORIA',
                label: 'Diretoria executiva',
                members: [
                    { name: 'JOAO DA SILVA',
                        position: 'Presidente',
                        isSubstitute: false,
                        photo: joao.avatar },
                    // A foto do cadastro existe, mas showPhoto está desligado.
                    { name: 'MARIA SOUZA',
                        position: null,
                        isSubstitute: true,
                        photo: null },
                ],
            }],
        });

        // A próxima gestão, publicada com início amanhã: ainda não entra.
        const tomorrow = addWallDays(todayWallDay(), 1);
        const next = await createTerm({ name: 'Gestão seguinte',
            startDate: tomorrow,
            endDate: addWallDays(tomorrow, 365 * 3),
            isPublished: true });
        expect(next.status).toBe('UPCOMING');
        expect((await publicBoard()).term?.name).toBe('Gestão 2024–2027');
        const list = await adminTerms();
        expect(list.map(x => [x.name, x.status])).toEqual([
            ['Gestão seguinte', 'UPCOMING'],
            ['Gestão 2024–2027', 'CURRENT'],
        ]);

        // Tirar do site volta para a gestão nenhuma.
        await call('PATCH', `/admin/board-terms/${t.id}`, { isPublished: false });
        expect(await publicBoard()).toEqual({ term: null,
            groups: [] });
    });

    it('a resposta pública nunca traz id, userDataId, CPF, e-mail, telefone nem nascimento', async () => {
        await clearBoard();
        const p = await person('PESSOA COMPLETA');
        const t = await createTerm({ isPublished: true });
        await addMember(t.id, { userDataId: p.id,
            section: 'CONSELHO_FISCAL',
            position: 'Membro efetivo',
            showPhoto: true });
        const res = await app.inject({ method: 'GET',
            url: '/board' });
        const body = res.json();
        expect(Object.keys(body.groups[0].members[0]).sort()).toEqual(['isSubstitute', 'name', 'photo', 'position']);
        for (const secret of [p.id, p.cpf!, p.email!, p.phone, '1970-05-01', t.id]) {
            expect(res.body).not.toContain(secret);
        }
        for (const key of ['"id"', '"userDataId"', '"cpf"', '"email"', '"phone"', '"birthDate"', '"avatar"', '"person"']) {
            expect(res.body).not.toContain(key);
        }
    });

    it('gestão atual sem membros → a gestão com groups []', async () => {
        await clearBoard();
        await createTerm({ isPublished: true });
        expect(await publicBoard()).toMatchObject({ term: { name: 'Gestão 2024–2027' },
            groups: [] });
    });
});

describe('validações', () => {
    it('400 do Ajv e do use case, 404 de gestão e pessoa', async () => {
        await clearBoard();
        const t = await createTerm({});
        const cases: [Method, string, object, number, string][] = [
            ['POST', '/admin/board-terms', { startDate: '2024-01-01',
                endDate: '2024-12-31' }, 400, 'Informe o campo "name".'],
            ['POST', '/admin/board-terms', { name: ' x ',
                startDate: '2024-01-01',
                endDate: '2024-12-31' }, 400, 'Dê um nome à gestão (de 2 a 80 letras).'],
            ['POST', '/admin/board-terms', { name: 'Gestão',
                startDate: '01/01/2024',
                endDate: '2024-12-31' }, 400, 'Data inválida: use AAAA-MM-DD, com ano entre 1900 e 2999.'],
            ['POST', '/admin/board-terms', { name: 'Gestão',
                startDate: '2024-01-01',
                endDate: '2023-12-31' }, 400, 'O fim do mandato precisa ser no mesmo dia do início ou depois.'],
            ['POST', '/admin/board-terms', { name: 'Gestão',
                startDate: '2024-01-01',
                endDate: '2035-01-01' }, 400, 'O mandato passa de 10 anos. Confira as datas.'],
            ['PATCH', `/admin/board-terms/${t.id}`, { startDate: '2028-01-01' }, 400, 'O fim do mandato precisa ser no mesmo dia do início ou depois.'],
            ['PATCH', `/admin/board-terms/${randomUUID()}`, { name: 'Outra' }, 404, 'Gestão não encontrada.'],
            ['POST', `/admin/board-terms/${t.id}/members`, { userDataId: randomUUID(),
                section: 'SUPLENTES' }, 400, 'Valor não aceito em "section".'],
            ['POST', `/admin/board-terms/${t.id}/members`, { section: 'DIRETORIA' }, 400, 'Informe o campo "userDataId".'],
            ['POST', `/admin/board-terms/${t.id}/members`, { userDataId: randomUUID(),
                section: 'DIRETORIA',
                position: 'x'.repeat(81) }, 400, 'O cargo pode ter até 80 letras.'],
            ['POST', `/admin/board-terms/${t.id}/members`, { userDataId: randomUUID(),
                section: 'DIRETORIA' }, 404, 'Invalid userDataId: user not found'],
            ['POST', `/admin/board-terms/${randomUUID()}/members`, { userDataId: randomUUID(),
                section: 'DIRETORIA' }, 404, 'Gestão não encontrada.'],
        ];
        for (const [method, url, body, status, error] of cases) {
            const res = await call(method, url, body);
            expect(res.statusCode, `${method} ${url} ${JSON.stringify(body)}: ${res.body}`).toBe(status);
            expect(res.json()).toEqual({ error });
        }
        // O CHECK do banco também segura (gravação direta).
        await expect(prisma.boardTerm.create({ data: { name: 'Errada',
            startDate: new Date('2024-01-02T00:00:00.000Z'),
            endDate: new Date('2024-01-01T00:00:00.000Z') } })).rejects.toThrow();
    });

    it('pessoa excluída não entra', async () => {
        await clearBoard();
        const t = await createTerm({});
        const gone = await person('PESSOA EXCLUIDA', { isDeleted: true });
        const res = await call('POST', `/admin/board-terms/${t.id}/members`, { userDataId: gone.id,
            section: 'DIRETORIA' });
        expect(res.statusCode).toBe(404);
    });
});

describe('membros: grupo, ordem e conflitos', () => {
    it('mesma pessoa no mesmo grupo → 409; em outro grupo → 201', async () => {
        await clearBoard();
        const p = await person('PRESIDENTE DELEGADO');
        const t = await createTerm({});
        await addMember(t.id, { userDataId: p.id,
            section: 'DIRETORIA',
            position: 'Presidente' });
        const dup = await call('POST', `/admin/board-terms/${t.id}/members`, { userDataId: p.id,
            section: 'DIRETORIA' });
        expect(dup.statusCode).toBe(409);
        expect(dup.json()).toEqual({ error: 'Esta pessoa já está neste grupo da gestão.' });
        const other = await addMember(t.id, { userDataId: p.id,
            section: 'DELEGADOS' });
        expect(other.order).toBe(1);
    });

    it('dez pedidos iguais ao mesmo tempo → um 201 e nove 409, com a mesma mensagem', async () => {
        await clearBoard();
        const p = await person('PEDIDO REPETIDO');
        const t = await createTerm({});
        const results = await Promise.all(Array.from({ length: 10 }, () =>
            call('POST', `/admin/board-terms/${t.id}/members`, { userDataId: p.id,
                section: 'CONSELHO_FISCAL' })));
        const statuses = results.map(r => r.statusCode).sort();
        expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
        for (const r of results.filter(x => x.statusCode === 409)) {
            expect(r.json()).toEqual({ error: 'Esta pessoa já está neste grupo da gestão.' });
        }
        expect(await prisma.boardMember.count({ where: { termId: t.id,
            isDeleted: false } })).toBe(1);
    });

    it('trocar para um grupo em que a pessoa já está → 409; reorder incompleto → 400; membro de outra gestão → 404', async () => {
        await clearBoard();
        const p = await person('JOSE TROCA');
        const q = await person('ANA ORDEM');
        const t = await createTerm({});
        const other = await createTerm({ name: 'Outra gestão' });
        const dir = await addMember(t.id, { userDataId: p.id,
            section: 'DIRETORIA' });
        await addMember(t.id, { userDataId: p.id,
            section: 'DELEGADOS' });
        const ana = await addMember(t.id, { userDataId: q.id,
            section: 'DIRETORIA' });

        const busy = await call('PATCH', `/admin/board-terms/${t.id}/members/${dir.id}`, { section: 'DELEGADOS' });
        expect(busy.statusCode).toBe(409);
        expect(busy.json()).toEqual({ error: 'Esta pessoa já está neste grupo da gestão.' });

        const partial = await call('PATCH', `/admin/board-terms/${t.id}/members/reorder`, { order: [ana.id, dir.id] });
        expect(partial.statusCode).toBe(400);
        expect(partial.json()).toEqual({ error: 'A ordem precisa conter todos os membros da gestão, uma vez cada.' });

        for (const [method, url] of [
            ['PATCH', `/admin/board-terms/${other.id}/members/${dir.id}`],
            ['DELETE', `/admin/board-terms/${other.id}/members/${dir.id}`],
        ] as [Method, string][]) {
            const res = await call(method, url, method === 'PATCH' ? { position: 'X' } : undefined);
            expect(res.statusCode).toBe(404);
            expect(res.json()).toEqual({ error: 'Membro não encontrado.' });
        }

        // A ordem completa vale, e a lista do painel sai nela.
        const members = (await adminTerms()).find(x => x.id === t.id)!.members;
        const reversed = members.map(m => m.id).reverse();
        const ok = await call('PATCH', `/admin/board-terms/${t.id}/members/reorder`, { order: reversed });
        expect(ok.statusCode, ok.body).toBe(200);
        expect(ok.json()).toEqual({ message: 'ok' });
        const after = (await adminTerms()).find(x => x.id === t.id)!.members;
        expect(after.map(m => m.id)).toEqual(reversed);
        expect(after.map(m => m.order)).toEqual([0, 1, 2]);

        // Editar: muda só o que veio; corpo vazio não muda nada.
        const edited = await call('PATCH', `/admin/board-terms/${t.id}/members/${ana.id}`, { position: '  Secretária ',
            showPhoto: true });
        expect(edited.statusCode, edited.body).toBe(200);
        expect(edited.json()).toMatchObject({ id: ana.id,
            section: 'DIRETORIA',
            position: 'Secretária',
            showPhoto: true,
            isSubstitute: false,
            person: { id: q.id,
                name: 'ANA ORDEM' } });
        const empty = await call('PATCH', `/admin/board-terms/${t.id}/members/${ana.id}`, {});
        expect(empty.json()).toMatchObject({ position: 'Secretária' });

        // Tirar: 204, e o membro sai do painel.
        expect((await call('DELETE', `/admin/board-terms/${t.id}/members/${ana.id}`)).statusCode).toBe(204);
        expect((await adminTerms()).find(x => x.id === t.id)!.members.map(m => m.id)).not.toContain(ana.id);
        // Tirado, a vaga no grupo fica livre de novo.
        await addMember(t.id, { userDataId: q.id,
            section: 'DIRETORIA' });
    });
});

describe('exclusão e junção', () => {
    it('excluir a pessoa: o membro some do painel e do site', async () => {
        await clearBoard();
        const p = await person('SAI DO CADASTRO');
        const stays = await person('FICA NO CADASTRO');
        const t = await createTerm({ isPublished: true });
        const m = await addMember(t.id, { userDataId: p.id,
            section: 'DIRETORIA' });
        await addMember(t.id, { userDataId: stays.id,
            section: 'DIRETORIA' });

        const del = await call('DELETE', `/users/${p.id}`);
        expect(del.statusCode, del.body).toBe(204);
        expect((await prisma.boardMember.findUnique({ where: { id: m.id } }))?.isDeleted).toBe(true);
        expect((await adminTerms())[0].members.map(x => x.person.name)).toEqual(['FICA NO CADASTRO']);
        expect((await publicBoard()).groups[0].members.map(x => x.name)).toEqual(['FICA NO CADASTRO']);
    });

    it('juntar cadastros: o membro passa para o que fica; os dois no mesmo grupo → fica um só', async () => {
        await clearBoard();
        const keep = await person('DIRETOR REPETIDO');
        const remove = await person('DIRETOR REPETIDO DOIS', { cpf: null });
        const t = await createTerm({ isPublished: true });
        const keepDir = await addMember(t.id, { userDataId: keep.id,
            section: 'DIRETORIA',
            position: 'Presidente' });
        const removeDir = await addMember(t.id, { userDataId: remove.id,
            section: 'DIRETORIA',
            position: 'Duplicado' });
        const removeFiscal = await addMember(t.id, { userDataId: remove.id,
            section: 'CONSELHO_FISCAL',
            position: 'Fiscal' });

        const res = await call('POST', '/admin/users/merge', { keepId: keep.id,
            removeId: remove.id });
        expect(res.statusCode, res.body).toBe(200);

        const rows = await prisma.boardMember.findMany({ where: { termId: t.id } });
        const byId = new Map(rows.map(r => [r.id, r]));
        expect(byId.get(keepDir.id)).toMatchObject({ userDataId: keep.id,
            isDeleted: false });
        expect(byId.get(removeDir.id)?.isDeleted).toBe(true);
        expect(byId.get(removeFiscal.id)).toMatchObject({ userDataId: keep.id,
            isDeleted: false });

        const site = await publicBoard();
        expect(site.groups.map(g => [g.section, g.members.map(m => `${m.name} ${m.position}`)])).toEqual([
            ['DIRETORIA', ['DIRETOR REPETIDO Presidente']],
            ['CONSELHO_FISCAL', ['DIRETOR REPETIDO Fiscal']],
        ]);
    });

    it('excluir a gestão: 204, os membros ficam marcados como excluídos e a gestão some', async () => {
        await clearBoard();
        const p = await person('MEMBRO DA GESTAO EXCLUIDA');
        const t = await createTerm({ isPublished: true });
        await addMember(t.id, { userDataId: p.id,
            section: 'DELEGADOS' });
        const del = await call('DELETE', `/admin/board-terms/${t.id}`);
        expect(del.statusCode).toBe(204);
        const rows = await prisma.boardMember.findMany({ where: { termId: t.id } });
        expect(rows.length).toBe(1);
        expect(rows.every(r => r.isDeleted && r.deletedAt)).toBe(true);
        expect((await prisma.boardTerm.findUnique({ where: { id: t.id } }))?.isDeleted).toBe(true);
        expect(await adminTerms()).toEqual([]);
        expect(await publicBoard()).toEqual({ term: null,
            groups: [] });
        expect((await call('DELETE', `/admin/board-terms/${t.id}`)).statusCode).toBe(404);
    });
});

describe('auditoria', () => {
    it('as frases da gestão e dos membros, e o antes e depois do membro', async () => {
        await clearBoard();
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditLog"');
        const p = await person('JOAO AUDITADO');
        const t = await createTerm({});
        const m = await addMember(t.id, { userDataId: p.id,
            section: 'DIRETORIA',
            position: 'Presidente' });
        await call('PATCH', `/admin/board-terms/${t.id}/members/${m.id}`, { section: 'DELEGADOS',
            position: 'Delegado representante' });
        await call('PATCH', `/admin/board-terms/${t.id}/members/reorder`, { order: [m.id] });
        await call('PATCH', `/admin/board-terms/${t.id}`, { isPublished: true });
        await call('DELETE', `/admin/board-terms/${t.id}/members/${m.id}`);
        await call('DELETE', `/admin/board-terms/${t.id}`);

        const memberPath = `/admin/board-terms/${t.id}/members/${m.id}`;
        await auditRow('DELETE', `/admin/board-terms/${t.id}`);
        await auditRow('DELETE', memberPath);
        await auditRow('PATCH', memberPath);

        const res = await call('GET', '/admin/audit-logs?entity=Diretoria&limit=50');
        expect(res.statusCode, res.body).toBe(200);
        const logs = res.json().data as {
            summary: string;
            method: string;
            path: string;
            changes: {
                field: string;
                before: unknown;
                after: unknown;
            }[] | null;
        }[];
        const summaries = logs.map(l => l.summary);
        expect(summaries).toEqual(expect.arrayContaining([
            'Criou a gestão da diretoria "Gestão 2024–2027"',
            'Adicionou "JOAO AUDITADO — Presidente (Gestão 2024–2027)" à diretoria',
            'Editou "JOAO AUDITADO — Delegado representante (Gestão 2024–2027)" na diretoria',
            'Reordenou a diretoria "Gestão 2024–2027"',
            'Editou a gestão da diretoria "Gestão 2024–2027"',
            'Tirou "JOAO AUDITADO — Delegado representante (Gestão 2024–2027)" da diretoria',
            'Excluiu a gestão da diretoria "Gestão 2024–2027"',
        ]));
        expect(logs).toHaveLength(7);

        const edit = logs.find(l => l.method === 'PATCH' && l.path === memberPath)!;
        expect(edit.changes).toEqual(expect.arrayContaining([
            { field: 'section',
                before: 'Diretoria executiva',
                after: 'Delegados representantes' },
            { field: 'position',
                before: 'Presidente',
                after: 'Delegado representante' },
        ]));
        expect(JSON.stringify(edit.changes)).not.toContain(p.id);

        const publish = logs.find(l => l.method === 'PATCH' && l.path === `/admin/board-terms/${t.id}`)!;
        expect(publish.changes).toEqual([{ field: 'isPublished',
            before: false,
            after: true }]);
    });

    it('excluir a gestão guarda quem estava nela', async () => {
        await clearBoard();
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditLog"');
        const p = await person('MARIA NA GESTAO');
        const t = await createTerm({ name: 'Gestão para excluir' });
        await addMember(t.id, { userDataId: p.id,
            section: 'CONSELHO_FISCAL',
            isSubstitute: true });
        await call('DELETE', `/admin/board-terms/${t.id}`);
        const row = await auditRow('DELETE', `/admin/board-terms/${t.id}`);
        expect(row.entity).toBe('Diretoria');
        expect(row.targetLabel).toBe('Gestão para excluir');
        expect(row.changes).toEqual(expect.arrayContaining([
            { field: 'members',
                before: 'Conselho fiscal: Suplente MARIA NA GESTAO',
                after: null },
            { field: 'startDate',
                before: '2024-01-01',
                after: null },
        ]));
    });
});
