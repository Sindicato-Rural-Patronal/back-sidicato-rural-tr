import { describe, it, expect } from 'vitest';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { PDF_UPLOAD_MESSAGES, PUBLIC_PDF_MAX_BYTES, validatePdfUpload } from '../pdf-upload.js';
import { DOCUMENT_CATEGORIES, documentCategoryLabel, isDocumentCategory } from '../document-categories.js';
import {
    documentAuditSnapshot,
    documentFileName,
    documentStatus,
    etagMatches,
    fileAuditText,
    fileSizeLabel,
    isCurrentDocument,
    publicDocuments,
    sortDocuments,
    validityEnded,
    type DocumentForRules,
} from '../public-documents.js';
import { deriveAuditEntity } from '../audit-entity.js';
import { AUDIT_ENTITY_NOUNS, describeAuditAction } from '../audit-sentence.js';
import { shouldSnapshot, snapshotTarget } from '../audit-snapshot.js';
import { AUDIT_FIELD_LABELS, diffSnapshots } from '../audit-diff.js';

// Documentos do site (decisão 012, parte A): as regras puras e a auditoria.

const pdf = (body = 'conteudo', tail = '\n%%EOF\n') => Buffer.from(`%PDF-1.7\n${body}${tail}`, 'latin1');
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const SHA = 'a'.repeat(64);

function doc(over: Partial<DocumentForRules> = {}): DocumentForRules {
    return {
        id: 'id-1',
        category: 'CONVENCOES',
        title: 'Convenção coletiva 2026/2027',
        description: null,
        validFrom: d('2026-05-01'),
        validUntil: d('2027-04-30'),
        registrationNumber: 'MR002811/2025',
        protocolDate: d('2025-06-10'),
        isPublished: true,
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        file: { originalName: 'CCT assinada.pdf',
            size: 1234567,
            sha256: SHA },
        ...over,
    };
}

describe('validatePdfUpload', () => {
    it('aceita um PDF inteiro', () => {
        expect(validatePdfUpload(pdf())).toBeNull();
    });

    it('vazio, grande demais, sem assinatura e cortado, nesta ordem', () => {
        expect(validatePdfUpload(Buffer.alloc(0))).toBe(PDF_UPLOAD_MESSAGES.empty);
        expect(validatePdfUpload(Buffer.alloc(11), 10)).toBe(PDF_UPLOAD_MESSAGES.tooBig);
        expect(validatePdfUpload(Buffer.from('\x89PNG\r\n%%EOF', 'latin1'))).toBe(PDF_UPLOAD_MESSAGES.notPdf);
        expect(validatePdfUpload(pdf('x', ''))).toBe(PDF_UPLOAD_MESSAGES.truncated);
    });

    it('a assinatura pode vir depois de lixo, dentro do primeiro 1 KB', () => {
        expect(validatePdfUpload(Buffer.concat([Buffer.alloc(500, 0x20), pdf()]))).toBeNull();
        expect(validatePdfUpload(Buffer.concat([Buffer.alloc(1100, 0x20), pdf()]))).toBe(PDF_UPLOAD_MESSAGES.notPdf);
    });

    it('o %%EOF vale nos últimos 2 KB (há PDFs com lixo depois)', () => {
        expect(validatePdfUpload(Buffer.concat([pdf(), Buffer.alloc(1500, 0x0a)]))).toBeNull();
        expect(validatePdfUpload(Buffer.concat([pdf(), Buffer.alloc(2100, 0x0a)]))).toBe(PDF_UPLOAD_MESSAGES.truncated);
    });

    it('o teto é 10 MB', () => {
        expect(PUBLIC_PDF_MAX_BYTES).toBe(10 * 1024 * 1024);
    });
});

describe('categorias', () => {
    it('lista fixa, na ordem do site, com os rótulos', () => {
        expect([...DOCUMENT_CATEGORIES]).toEqual(['CONVENCOES', 'ESTATUTO', 'DEMARCACAO', 'INSTITUCIONAL']);
        expect(DOCUMENT_CATEGORIES.map(documentCategoryLabel))
            .toEqual(['Convenções trabalhistas', 'Estatuto', 'Demarcação de terras', 'Institucional']);
        expect(isDocumentCategory('EDITAIS')).toBe(false);
        expect(documentCategoryLabel('EDITAIS')).toBe('EDITAIS');
    });
});

describe('regras do documento', () => {
    it('vigente conta o primeiro e o último dia; precisa das duas datas', () => {
        expect(isCurrentDocument(doc(), '2026-05-01')).toBe(true);
        expect(isCurrentDocument(doc(), '2027-04-30')).toBe(true);
        expect(isCurrentDocument(doc(), '2026-04-30')).toBe(false);
        expect(isCurrentDocument(doc(), '2027-05-01')).toBe(false);
        expect(isCurrentDocument(doc({ validUntil: null }), '2026-06-01')).toBe(false);
        expect(isCurrentDocument(doc({ validFrom: null }), '2026-06-01')).toBe(false);
    });

    it('vigência encerrada só depois do último dia', () => {
        expect(validityEnded(doc(), '2027-04-30')).toBe(false);
        expect(validityEnded(doc(), '2027-05-01')).toBe(true);
        expect(validityEnded(doc({ validUntil: null }), '2099-01-01')).toBe(false);
    });

    it('status: no site, rascunho com PDF, sem PDF', () => {
        expect(documentStatus(doc())).toBe('PUBLISHED');
        expect(documentStatus(doc({ isPublished: false }))).toBe('DRAFT');
        expect(documentStatus(doc({ isPublished: false,
            file: null }))).toBe('NO_FILE');
    });

    it('nome do arquivo pelo título, sem acento, até 80 + .pdf', () => {
        expect(documentFileName('Convenção coletiva 2026/2027')).toBe('convencao-coletiva-2026-2027.pdf');
        expect(documentFileName('  Estatuto Social (2019)  ')).toBe('estatuto-social-2019.pdf');
        expect(documentFileName('***')).toBe('documento.pdf');
        expect(documentFileName('"; rm -rf /')).toBe('rm-rf.pdf');
        const long = documentFileName('a '.repeat(100));
        expect(long.length).toBeLessThanOrEqual(84);
        expect(long).toMatch(/^[a-z0-9-]+\.pdf$/);
        expect(long).not.toMatch(/-\.pdf$/);
    });

    it('ordem: categoria da lista, validFrom do mais novo (sem data no fim), título, cadastro', () => {
        const rows = [
            doc({ id: 'inst',
                category: 'INSTITUCIONAL' }),
            doc({ id: 'cct-sem-data',
                validFrom: null }),
            doc({ id: 'cct-2025',
                validFrom: d('2025-05-01') }),
            doc({ id: 'cct-2026-b',
                title: 'B' }),
            doc({ id: 'cct-2026-a2',
                title: 'A',
                createdAt: new Date('2026-12-02T00:00:00.000Z') }),
            doc({ id: 'cct-2026-a1',
                title: 'A' }),
            doc({ id: 'estatuto',
                category: 'ESTATUTO' }),
            doc({ id: 'fora-da-lista',
                category: 'ANTIGA' }),
        ];
        expect(sortDocuments(rows).map(r => r.id)).toEqual([
            'cct-2026-a1', 'cct-2026-a2', 'cct-2026-b', 'cct-2025', 'cct-sem-data', 'estatuto', 'inst', 'fora-da-lista',
        ]);
    });
});

describe('publicDocuments', () => {
    it('só publicados com PDF, por categoria, e só as chaves do contrato', () => {
        const r = publicDocuments([
            doc(),
            doc({ id: 'rascunho',
                isPublished: false }),
            doc({ id: 'sem-pdf',
                file: null }),
            doc({ id: 'est',
                category: 'ESTATUTO',
                title: 'Estatuto',
                validFrom: null,
                validUntil: null,
                registrationNumber: null,
                protocolDate: null }),
        ], '2026-12-17');
        expect(r.groups.map(g => [g.category, g.label, g.documents.map(x => x.id)])).toEqual([
            ['CONVENCOES', 'Convenções trabalhistas', ['id-1']],
            ['ESTATUTO', 'Estatuto', ['est']],
        ]);
        const first = r.groups[0].documents[0];
        expect(first).toEqual({
            id: 'id-1',
            title: 'Convenção coletiva 2026/2027',
            description: null,
            validFrom: '2026-05-01',
            validUntil: '2027-04-30',
            isCurrent: true,
            registrationNumber: 'MR002811/2025',
            protocolDate: '2025-06-10',
            file: { name: 'convencao-coletiva-2026-2027.pdf',
                size: 1234567,
                url: `/public-documents/id-1/file?v=${SHA.slice(0, 12)}` },
        });
        expect(JSON.stringify(r)).not.toContain('CCT assinada');
        expect(r.groups[1].documents[0].isCurrent).toBe(false);
    });

    it('nada publicado → groups vazio', () => {
        expect(publicDocuments([doc({ isPublished: false })], '2026-12-17')).toEqual({ groups: [] });
    });
});

describe('ETag e tamanho', () => {
    it('If-None-Match: sozinha, em lista, com W/ e *', () => {
        expect(etagMatches(`"${SHA}"`, SHA)).toBe(true);
        expect(etagMatches(`"x", W/"${SHA}"`, SHA)).toBe(true);
        expect(etagMatches('*', SHA)).toBe(true);
        expect(etagMatches(['"x"', `"${SHA}"`], SHA)).toBe(true);
        expect(etagMatches('"outro"', SHA)).toBe(false);
        expect(etagMatches(undefined, SHA)).toBe(false);
        expect(etagMatches('', SHA)).toBe(false);
    });

    it('tamanho como o painel mostra', () => {
        expect(fileSizeLabel(271_360)).toBe('265 KB');
        expect(fileSizeLabel(1_258_291)).toBe('1,2 MB');
        expect(fileSizeLabel(10)).toBe('1 KB');
        expect(fileAuditText({ originalName: 'CCT 2026.pdf',
            size: 1_258_291,
            sha256: '3f2a9c1b7e04aaaa' })).toBe('CCT 2026.pdf · 1,2 MB · 3f2a9c1b');
    });
});

describe('auditoria: documento do site', () => {
    const ID = '3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b';
    const sentence = (method: string, path: string, targetLabel: string | null, changes?: unknown) =>
        describeAuditAction({ method,
            path,
            entity: deriveAuditEntity(path),
            targetLabel,
            changes });

    it('entidade "Documento do site", masculino', () => {
        for (const p of ['/admin/public-documents', `/admin/public-documents/${ID}`, `/admin/public-documents/${ID}/file`]) {
            expect(deriveAuditEntity(p), p).toBe('Documento do site');
        }
        expect(AUDIT_ENTITY_NOUNS['Documento do site']).toEqual({ noun: 'documento do site',
            g: 'm' });
    });

    it('as frases', () => {
        expect(sentence('POST', '/admin/public-documents', 'CCT 2026')).toBe('Criou o documento do site "CCT 2026"');
        expect(sentence('PATCH', `/admin/public-documents/${ID}`, 'CCT 2026')).toBe('Editou o documento do site "CCT 2026"');
        expect(sentence('DELETE', `/admin/public-documents/${ID}`, 'CCT 2026')).toBe('Excluiu o documento do site "CCT 2026"');
        const path = `/admin/public-documents/${ID}/file`;
        expect(sentence('POST', path, 'CCT 2026', [{ field: 'file',
            before: null,
            after: 'a.pdf · 1 KB · 12345678' }])).toBe('Enviou o PDF do documento do site "CCT 2026"');
        expect(sentence('POST', path, 'CCT 2026', [{ field: 'file',
            before: 'a.pdf · 1 KB · 12345678',
            after: 'b.pdf · 2 KB · 87654321' }])).toBe('Trocou o PDF do documento do site "CCT 2026"');
        expect(sentence('POST', path, null)).toBe('Enviou o PDF de um documento do site');
    });

    it('rótulos dos campos', () => {
        expect(['validFrom', 'validUntil', 'registrationNumber', 'protocolDate', 'isPublished', 'file'].map(k => AUDIT_FIELD_LABELS[k]))
            .toEqual(['Início da vigência', 'Fim da vigência', 'Nº de registro', 'Data de protocolo', 'No site', 'Arquivo']);
    });

    it('snapshot no PATCH, no DELETE e no envio do PDF (POST), sem bytes', async () => {
        const path = `/admin/public-documents/${ID}`;
        expect(shouldSnapshot('PATCH', path)).toBe(true);
        expect(shouldSnapshot('DELETE', path)).toBe(true);
        expect(shouldSnapshot('POST', `${path}/file`)).toBe(true);
        expect(shouldSnapshot('POST', '/admin/public-documents')).toBe(false);
        expect(shouldSnapshot('GET', `${path}/file`)).toBe(false);

        const row = { ...doc(),
            file: null as DocumentForRules['file'] };
        const prisma = (r: unknown) => ({ publicDocument: { findUnique: async () => r } }) as unknown as PrismaClient;
        const before = await snapshotTarget(prisma(row), 'POST', `${path}/file`, null);
        expect(before).toEqual({
            category: 'Convenções trabalhistas',
            title: 'Convenção coletiva 2026/2027',
            description: null,
            validFrom: '2026-05-01',
            validUntil: '2027-04-30',
            registrationNumber: 'MR002811/2025',
            protocolDate: '2025-06-10',
            isPublished: true,
            file: null,
        });
        const after = await snapshotTarget(prisma({ ...row,
            file: { originalName: 'cct.pdf',
                size: 2048,
                sha256: '3f2a9c1b7e04' } }), 'POST', `${path}/file`, null);
        expect(diffSnapshots(before!, after)).toEqual([{ field: 'file',
            before: null,
            after: 'cct.pdf · 2 KB · 3f2a9c1b' }]);
        expect(documentAuditSnapshot(row)).toEqual(before);
    });
});
