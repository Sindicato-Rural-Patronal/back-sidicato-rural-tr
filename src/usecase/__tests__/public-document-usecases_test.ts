import { describe, it, expect, beforeEach } from 'vitest';
import {
    DOCUMENT_NO_SPACE,
    DOCUMENT_NOT_FOUND,
    DOCUMENT_REPLACE_FORBIDDEN,
    type PublicDocumentFileInput,
    type PublicDocumentInput,
    type PublicDocumentRepository,
    type PublicDocumentRow,
} from '../../ports/external/public-document-repository.js';
import { PUBLIC_DOCUMENT_LIMITS, PUBLIC_DOCUMENT_MESSAGES, PublicDocumentUseCase } from '../public-document-usecases.js';
import { PDF_UPLOAD_MESSAGES } from '../../lib/pdf-upload.js';
import { PublicDocumentNotFoundError } from '../../errors/not-found.js';
import { ConflictError } from '../../errors/conflict.js';
import { ForbiddenError } from '../../errors/auth.js';

// Documentos do site (decisão 012, parte A): as validações do use case, com um
// repositório em memória.

const pdf = Buffer.from('%PDF-1.7\nconteudo\n%%EOF\n', 'latin1');

class FakeRepo implements PublicDocumentRepository {
    rows = new Map<string, PublicDocumentRow>();
    deleted = new Set<string>();
    noSpace = false;
    lastUpdate: Partial<PublicDocumentInput> | null = null;
    private seq = 0;

    async listActive() {
        return [...this.rows.values()].filter(r => !this.deleted.has(r.id));
    }

    async listPublished() {
        return (await this.listActive()).filter(r => r.isPublished && r.file);
    }

    async find(id: string) {
        return this.deleted.has(id) ? null : (this.rows.get(id) ?? null);
    }

    async countActive() {
        return (await this.listActive()).length;
    }

    async create(data: PublicDocumentInput, actorId: string | null) {
        const now = new Date('2026-12-17T12:00:00.000Z');
        const row: PublicDocumentRow = { ...data,
            id: `doc-${++this.seq}`,
            createdById: actorId,
            updatedById: null,
            createdAt: now,
            updatedAt: now,
            file: null };
        this.rows.set(row.id, row);
        return row;
    }

    async update(id: string, data: Partial<PublicDocumentInput>, actorId: string | null) {
        const row = await this.find(id);
        if (!row) return null;
        this.lastUpdate = data;
        const next = { ...row,
            ...data,
            updatedById: actorId };
        this.rows.set(id, next);
        return next;
    }

    async softDelete(id: string) {
        if (!(await this.find(id))) return false;
        this.deleted.add(id);
        return true;
    }

    async saveFile(id: string, file: PublicDocumentFileInput, _actorId: string | null, _max: number, canReplace: boolean) {
        const row = await this.find(id);
        if (!row) return DOCUMENT_NOT_FOUND;
        if (row.file && !canReplace) return DOCUMENT_REPLACE_FORBIDDEN;
        if (this.noSpace) return DOCUMENT_NO_SPACE;
        const next = { ...row,
            file: { originalName: file.originalName,
                size: file.size,
                sha256: file.sha256,
                uploadedAt: new Date() } };
        this.rows.set(id, next);
        return next;
    }

    async publishedFileMeta(id: string) {
        const row = await this.find(id);
        return row?.isPublished && row.file ? { title: row.title,
            sha256: row.file.sha256,
            size: row.file.size } : null;
    }

    async fileData(id: string) {
        return (await this.find(id))?.file ? pdf : null;
    }
}

let repo: FakeRepo;
let uc: PublicDocumentUseCase;

beforeEach(() => {
    repo = new FakeRepo();
    uc = new PublicDocumentUseCase(repo, () => '2026-12-17');
});

const base = { category: 'CONVENCOES',
    title: 'Convenção coletiva 2026/2027' };

describe('criar', () => {
    it('apara o título, "" vira null, datas puras, rascunho sem PDF', async () => {
        const r = await uc.create({ ...base,
            title: '  Convenção   coletiva  ',
            description: '  ',
            registrationNumber: ' MR1/2025 ',
            validFrom: '2026-05-01',
            validUntil: '2027-04-30' }, 'admin-1');
        expect(r.error).toBeUndefined();
        expect(r.document).toMatchObject({
            title: 'Convenção coletiva',
            description: null,
            registrationNumber: 'MR1/2025',
            validFrom: '2026-05-01',
            validUntil: '2027-04-30',
            protocolDate: null,
            isPublished: false,
            status: 'NO_FILE',
            isCurrent: true,
            validityEnded: false,
            file: null,
            createdById: 'admin-1',
        });
        expect(r.auditLabel).toBe('Convenção coletiva');
    });

    it.each([
        [{ title: 'ab' }, PUBLIC_DOCUMENT_MESSAGES.title],
        [{ title: 'x'.repeat(151) }, PUBLIC_DOCUMENT_MESSAGES.title],
        [{ description: 'x'.repeat(301) }, PUBLIC_DOCUMENT_MESSAGES.description],
        [{ registrationNumber: 'x'.repeat(41) }, PUBLIC_DOCUMENT_MESSAGES.registrationNumber],
        [{ validFrom: '2026-02-30' }, PUBLIC_DOCUMENT_MESSAGES.date],
        [{ protocolDate: '1899-12-31' }, PUBLIC_DOCUMENT_MESSAGES.date],
        [{ validUntil: '17/12/2026' }, PUBLIC_DOCUMENT_MESSAGES.date],
        [{ validFrom: '2026-05-01',
            validUntil: '2026-04-30' }, PUBLIC_DOCUMENT_MESSAGES.validity],
        [{ isPublished: true }, PUBLIC_DOCUMENT_MESSAGES.publishWithoutFile],
        [{ category: 'EDITAIS' }, PUBLIC_DOCUMENT_MESSAGES.category],
    ])('recusa %j', async (over, message) => {
        const r = await uc.create({ ...base,
            ...over }, null);
        expect(r.error?.message).toBe(message);
        expect(repo.rows.size).toBe(0);
    });

    it('o mesmo dia no início e no fim vale', async () => {
        const r = await uc.create({ ...base,
            validFrom: '2026-05-01',
            validUntil: '2026-05-01' }, null);
        expect(r.error).toBeUndefined();
    });

    it('até 200 documentos', async () => {
        for (let i = 0; i < PUBLIC_DOCUMENT_LIMITS.documents; i++) await repo.create({ ...base,
            description: null,
            validFrom: null,
            validUntil: null,
            registrationNumber: null,
            protocolDate: null,
            isPublished: false }, null);
        const r = await uc.create(base, null);
        expect(r.error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.tooMany);
    });
});

describe('editar', () => {
    async function created() {
        return (await uc.create({ ...base,
            validFrom: '2026-05-01',
            validUntil: '2027-04-30' }, null)).document!.id;
    }

    it('inexistente → 404', async () => {
        const r = await uc.update('nada', { title: 'Outro título' }, null);
        expect(r.error).toBeInstanceOf(PublicDocumentNotFoundError);
    });

    it('corpo vazio → o documento, sem gravar', async () => {
        const id = await created();
        const r = await uc.update(id, {}, null);
        expect(r.document?.id).toBe(id);
        expect(repo.lastUpdate).toBeNull();
    });

    it('confere o fim contra o início gravado', async () => {
        const id = await created();
        expect((await uc.update(id, { validUntil: '2026-04-01' }, null)).error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.validity);
        expect((await uc.update(id, { validFrom: '2028-01-01' }, null)).error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.validity);
        // Limpar o fim deixa qualquer início.
        expect((await uc.update(id, { validFrom: '2028-01-01',
            validUntil: null }, null)).error).toBeUndefined();
    });

    it('null limpa os opcionais e só manda o que veio', async () => {
        const id = await created();
        const r = await uc.update(id, { registrationNumber: null,
            description: 'Assinada em maio.' }, 'admin-2');
        expect(repo.lastUpdate).toEqual({ registrationNumber: null,
            description: 'Assinada em maio.' });
        expect(r.document).toMatchObject({ registrationNumber: null,
            updatedById: 'admin-2' });
    });

    it('publicar só com PDF', async () => {
        const id = await created();
        expect((await uc.update(id, { isPublished: true }, null)).error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.publishWithoutFile);
        await uc.uploadFile(id, pdf, 'cct.pdf', null, true);
        const r = await uc.update(id, { isPublished: true }, null);
        expect(r.document?.status).toBe('PUBLISHED');
        // Tirar do site não pede PDF.
        expect((await uc.update(id, { isPublished: false }, null)).document?.status).toBe('DRAFT');
    });
});

describe('PDF', () => {
    it('confere o arquivo antes de gravar', async () => {
        const id = (await uc.create(base, null)).document!.id;
        expect((await uc.uploadFile(id, Buffer.alloc(0), 'a.pdf', null, true)).error?.message).toBe(PDF_UPLOAD_MESSAGES.empty);
        expect((await uc.uploadFile(id, Buffer.from('GIF89a %%EOF'), 'a.pdf', null, true)).error?.message).toBe(PDF_UPLOAD_MESSAGES.notPdf);
        expect(repo.rows.get(id)?.file).toBeNull();
    });

    it('grava com o SHA-256 e o nome original', async () => {
        const id = (await uc.create(base, null)).document!.id;
        const r = await uc.uploadFile(id, pdf, '  CCT  assinada.pdf ', 'admin-1', true);
        expect(r.document?.file).toMatchObject({ originalName: 'CCT assinada.pdf',
            size: pdf.length });
        expect(repo.rows.get(id)?.file?.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(r.document?.status).toBe('DRAFT');
    });

    it('sem espaço → 409; documento inexistente → 404', async () => {
        const id = (await uc.create(base, null)).document!.id;
        repo.noSpace = true;
        const r = await uc.uploadFile(id, pdf, 'a.pdf', null, true);
        expect(r.error).toBeInstanceOf(ConflictError);
        expect(r.error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.noSpace);
        expect((await uc.uploadFile('nada', pdf, 'a.pdf', null, true)).error).toBeInstanceOf(PublicDocumentNotFoundError);
    });

    it('só CREATE_BANNER: envia o primeiro PDF, mas não troca (SR-200)', async () => {
        const id = (await uc.create(base, null)).document!.id;
        expect(await uc.checkUpload(id, false)).toBeNull();
        const first = await uc.uploadFile(id, pdf, 'a.pdf', null, false);
        expect(first.error).toBeUndefined();
        expect(first.document?.status).toBe('DRAFT');

        const denied = await uc.checkUpload(id, false);
        expect(denied).toBeInstanceOf(ForbiddenError);
        expect(denied?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.replaceForbidden);
        const replace = await uc.uploadFile(id, Buffer.from('%PDF-1.7\noutro\n%%EOF'), 'b.pdf', null, false);
        expect(replace.error).toBeInstanceOf(ForbiddenError);
        expect(repo.rows.get(id)?.file?.originalName).toBe('a.pdf');
        // A permissão vem antes da conferência do arquivo.
        expect((await uc.uploadFile(id, Buffer.alloc(0), 'c.pdf', null, false)).error).toBeInstanceOf(ForbiddenError);
        // Com UPDATE_BANNER, troca.
        expect((await uc.uploadFile(id, Buffer.from('%PDF-1.7\noutro\n%%EOF'), 'b.pdf', null, true)).document?.file?.originalName).toBe('b.pdf');
        expect(await uc.checkUpload('nada', true)).toBeInstanceOf(PublicDocumentNotFoundError);
    });

    it('a recusa do saveFile (dentro da trava) também vira 403', async () => {
        const id = (await uc.create(base, null)).document!.id;
        // Outro envio gravou o PDF entre a conferência (que ainda viu o
        // documento sem PDF) e a trava do saveFile.
        await repo.saveFile(id, { originalName: 'outro.pdf',
            size: pdf.length,
            sha256: 'f'.repeat(64),
            data: pdf }, null, Infinity, true);
        const original = repo.find.bind(repo);
        let calls = 0;
        repo.find = async (x: string) => {
            calls += 1;
            const row = await original(x);
            return calls === 1 && row ? { ...row,
                file: null } : row;
        };
        const r = await uc.uploadFile(id, pdf, 'a.pdf', null, false);
        expect(calls).toBe(2);
        expect(r.error).toBeInstanceOf(ForbiddenError);
        expect(r.error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.replaceForbidden);
        expect(repo.rows.get(id)?.file?.originalName).toBe('outro.pdf');
    });

    it('"Ver PDF" do painel: sem PDF tem mensagem própria', async () => {
        const id = (await uc.create(base, null)).document!.id;
        expect((await uc.adminFile(id)).error?.message).toBe(PUBLIC_DOCUMENT_MESSAGES.noFile);
        expect((await uc.adminFile('nada')).error?.message).toBe('Documento não encontrado.');
        await uc.uploadFile(id, pdf, 'a.pdf', null, true);
        const r = await uc.adminFile(id);
        expect(r.fileName).toBe('convencao-coletiva-2026-2027.pdf');
        expect(r.data).toEqual(pdf);
    });

    it('o público só acha o publicado', async () => {
        const id = (await uc.create(base, null)).document!.id;
        await uc.uploadFile(id, pdf, 'a.pdf', null, true);
        expect(await uc.publishedFile(id)).toBeNull();
        await uc.update(id, { isPublished: true }, null);
        expect(await uc.publishedFile(id)).toMatchObject({ fileName: 'convencao-coletiva-2026-2027.pdf' });
        await uc.remove(id, null);
        expect(await uc.publishedFile(id)).toBeNull();
    });
});

describe('excluir', () => {
    it('soft, com o título para a auditoria; de novo → 404', async () => {
        const id = (await uc.create(base, null)).document!.id;
        expect(await uc.remove(id, null)).toEqual({ auditLabel: base.title });
        expect((await uc.remove(id, null)).error).toBeInstanceOf(PublicDocumentNotFoundError);
        expect(await uc.adminList()).toEqual([]);
    });
});
