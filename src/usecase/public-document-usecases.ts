import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
    DOCUMENT_NO_SPACE,
    DOCUMENT_NOT_FOUND,
    DOCUMENT_REPLACE_FORBIDDEN,
    type PublicDocumentInput,
    type PublicDocumentRepository,
    type PublicDocumentRow,
} from '../ports/external/public-document-repository.js';
import { DOCUMENT_CATEGORIES } from '../lib/document-categories.js';
import {
    documentFileName,
    documentStatus,
    isCurrentDocument,
    publicDocuments,
    sortDocuments,
    validityEnded,
    type PublicDocumentsResponse,
    type PublicDocumentStatus,
} from '../lib/public-documents.js';
import { validatePdfUpload } from '../lib/pdf-upload.js';
import { todayWallDay, wallDay } from '../lib/brasilia-time.js';
import { normalizeBoardText, parsePureDate } from './board-usecases.js';
import { PublicDocumentNotFoundError } from '../errors/not-found.js';
import { ConflictError } from '../errors/conflict.js';
import { ForbiddenError } from '../errors/auth.js';
import { ValidationError } from '../errors/validation.js';

// Documentos do site (decisão 012, parte A): as validações e as regras das
// rotas, sobre o repositório. O contrato está no CLAUDE.md, "Documentos do site".

export const PUBLIC_DOCUMENT_LIMITS = {
    titleMin: 3,
    titleMax: 150,
    descriptionMax: 300,
    registrationNumberMax: 40,
    documents: 200,
    totalBytes: 200 * 1024 * 1024,
} as const;

export const PUBLIC_DOCUMENT_MESSAGES = {
    title: 'Dê um título ao documento (de 3 a 150 letras).',
    description: 'A descrição pode ter até 300 letras.',
    registrationNumber: 'O nº de registro pode ter até 40 letras.',
    date: 'Data inválida: use AAAA-MM-DD, com ano entre 1900 e 2999.',
    validity: 'O fim da vigência precisa ser no mesmo dia do início ou depois.',
    publishWithoutFile: 'Envie o PDF antes de publicar o documento.',
    tooMany: 'O site aceita até 200 documentos.',
    noSpace: 'O espaço dos documentos do site acabou (200 MB). Exclua um documento antigo ou reduza o PDF.',
    noFile: 'O documento ainda não tem PDF.',
    category: 'Valor não aceito em "category".',
    replaceForbidden: 'Trocar o PDF exige a permissão de editar banners.',
} as const;

/** Título: pontas aparadas, espaços do meio juntados, caractere de controle vira espaço. */
const titleField = z.preprocess(
    v => (typeof v === 'string' ? normalizeBoardText(v) : v),
    z.string({ error: PUBLIC_DOCUMENT_MESSAGES.title })
        .min(PUBLIC_DOCUMENT_LIMITS.titleMin, PUBLIC_DOCUMENT_MESSAGES.title)
        .max(PUBLIC_DOCUMENT_LIMITS.titleMax, PUBLIC_DOCUMENT_MESSAGES.title),
);

/** Texto opcional: pontas aparadas; "" e só espaços viram null; null limpa. */
const optionalText = (max: number, message: string) => z.preprocess(
    v => (typeof v === 'string' ? v.trim() || null : v),
    z.string({ error: message }).max(max, message).nullable(),
);

/** Data pura opcional; null limpa. */
const optionalDate = z.unknown().transform((v, ctx) => {
    if (v === null) return null;
    const date = parsePureDate(v);
    if (!date) {
        ctx.addIssue({ code: 'custom',
            message: PUBLIC_DOCUMENT_MESSAGES.date });
        return z.NEVER;
    }
    return date;
});

const fields = {
    category: z.enum(DOCUMENT_CATEGORIES, { error: PUBLIC_DOCUMENT_MESSAGES.category }),
    title: titleField,
    description: optionalText(PUBLIC_DOCUMENT_LIMITS.descriptionMax, PUBLIC_DOCUMENT_MESSAGES.description).optional(),
    validFrom: optionalDate.optional(),
    validUntil: optionalDate.optional(),
    registrationNumber: optionalText(PUBLIC_DOCUMENT_LIMITS.registrationNumberMax, PUBLIC_DOCUMENT_MESSAGES.registrationNumber).optional(),
    protocolDate: optionalDate.optional(),
    isPublished: z.boolean().optional(),
};

const createSchema = z.object(fields);
const updateSchema = z.object({
    category: fields.category.optional(),
    title: titleField.optional(),
    description: fields.description,
    validFrom: fields.validFrom,
    validUntil: fields.validUntil,
    registrationNumber: fields.registrationNumber,
    protocolDate: fields.protocolDate,
    isPublished: fields.isPublished,
});

function firstMessage(error: z.ZodError): string {
    return error.issues[0]?.message ?? 'Dados inválidos.';
}

function definedOnly<T extends object>(data: T): Partial<T> {
    return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function validityOk(from: Date | null, until: Date | null): boolean {
    return !from || !until || until.getTime() >= from.getTime();
}

/** O documento como o painel recebe (lista, POST, PATCH e envio do PDF). */
export type AdminPublicDocument = {
    id: string;
    category: string;
    title: string;
    description: string | null;
    validFrom: string | null;
    validUntil: string | null;
    registrationNumber: string | null;
    protocolDate: string | null;
    isPublished: boolean;
    status: PublicDocumentStatus;
    isCurrent: boolean;
    validityEnded: boolean;
    file: {
        originalName: string;
        size: number;
        uploadedAt: Date;
    } | null;
    createdById: string | null;
    updatedById: string | null;
    createdAt: Date;
    updatedAt: Date;
};

const day = (d: Date | null) => (d ? wallDay(d) : null);

export type PublishedFile = {
    sha256: string;
    fileName: string;
};

type Result<T> = { error?: Error } & T;

export class PublicDocumentUseCase {
    constructor(
        private readonly repo: PublicDocumentRepository,
        private readonly today: () => string = () => todayWallDay(),
    ) {}

    private admin(d: PublicDocumentRow): AdminPublicDocument {
        const today = this.today();
        return {
            id: d.id,
            category: d.category,
            title: d.title,
            description: d.description,
            validFrom: day(d.validFrom),
            validUntil: day(d.validUntil),
            registrationNumber: d.registrationNumber,
            protocolDate: day(d.protocolDate),
            isPublished: d.isPublished,
            status: documentStatus(d),
            isCurrent: isCurrentDocument(d, today),
            validityEnded: validityEnded(d, today),
            file: d.file ? { originalName: d.file.originalName,
                size: d.file.size,
                uploadedAt: d.file.uploadedAt } : null,
            createdById: d.createdById,
            updatedById: d.updatedById,
            createdAt: d.createdAt,
            updatedAt: d.updatedAt,
        };
    }

    async publicList(): Promise<PublicDocumentsResponse> {
        return publicDocuments(await this.repo.listPublished(), this.today());
    }

    async adminList(): Promise<AdminPublicDocument[]> {
        return sortDocuments(await this.repo.listActive()).map(d => this.admin(d));
    }

    async create(body: unknown, actorId: string | null): Promise<Result<{
        document?: AdminPublicDocument;
        auditLabel?: string;
    }>> {
        const parsed = createSchema.safeParse(body ?? {});
        if (!parsed.success) return { error: new ValidationError(firstMessage(parsed.error)) };
        const v = parsed.data;
        const input: PublicDocumentInput = {
            category: v.category,
            title: v.title,
            description: v.description ?? null,
            validFrom: v.validFrom ?? null,
            validUntil: v.validUntil ?? null,
            registrationNumber: v.registrationNumber ?? null,
            protocolDate: v.protocolDate ?? null,
            isPublished: v.isPublished ?? false,
        };
        if (!validityOk(input.validFrom, input.validUntil)) {
            return { error: new ValidationError(PUBLIC_DOCUMENT_MESSAGES.validity) };
        }
        // Acabou de nascer: ainda não tem PDF.
        if (input.isPublished) return { error: new ValidationError(PUBLIC_DOCUMENT_MESSAGES.publishWithoutFile) };
        if (await this.repo.countActive() >= PUBLIC_DOCUMENT_LIMITS.documents) {
            return { error: new ValidationError(PUBLIC_DOCUMENT_MESSAGES.tooMany) };
        }
        const created = await this.repo.create(input, actorId);
        return { document: this.admin(created),
            auditLabel: created.title };
    }

    async update(id: string, body: unknown, actorId: string | null): Promise<Result<{
        document?: AdminPublicDocument;
        auditLabel?: string;
    }>> {
        const current = await this.repo.find(id);
        if (!current) return { error: new PublicDocumentNotFoundError() };
        const parsed = updateSchema.safeParse(body ?? {});
        if (!parsed.success) return { error: new ValidationError(firstMessage(parsed.error)) };
        const changes = definedOnly(parsed.data) as Partial<PublicDocumentInput>;

        const from = changes.validFrom !== undefined ? changes.validFrom : current.validFrom;
        const until = changes.validUntil !== undefined ? changes.validUntil : current.validUntil;
        if (!validityOk(from, until)) return { error: new ValidationError(PUBLIC_DOCUMENT_MESSAGES.validity) };
        if (changes.isPublished === true && !current.file) {
            return { error: new ValidationError(PUBLIC_DOCUMENT_MESSAGES.publishWithoutFile) };
        }
        if (Object.keys(changes).length === 0) {
            return { document: this.admin(current),
                auditLabel: current.title };
        }
        const updated = await this.repo.update(id, changes, actorId);
        if (!updated) return { error: new PublicDocumentNotFoundError() };
        return { document: this.admin(updated),
            auditLabel: updated.title };
    }

    async remove(id: string, actorId: string | null): Promise<Result<{ auditLabel?: string }>> {
        const current = await this.repo.find(id);
        if (!current) return { error: new PublicDocumentNotFoundError() };
        if (!(await this.repo.softDelete(id, actorId))) return { error: new PublicDocumentNotFoundError() };
        return { auditLabel: current.title };
    }

    /**
     * O envio pode seguir? Roda antes de ler o arquivo: documento inexistente
     * → 404; documento que já tem PDF, sem poder trocar (só CREATE_BANNER,
     * SR-200) → 403. A palavra final é do `saveFile`, dentro da trava.
     */
    async checkUpload(id: string, canReplace: boolean): Promise<Error | null> {
        const current = await this.repo.find(id);
        if (!current) return new PublicDocumentNotFoundError();
        if (current.file && !canReplace) return new ForbiddenError(PUBLIC_DOCUMENT_MESSAGES.replaceForbidden);
        return null;
    }

    /**
     * Envia ou troca o PDF. A conferência do arquivo vem antes de qualquer
     * gravação. `canReplace` = quem envia pode trocar um PDF que já existe
     * (UPDATE_BANNER).
     */
    async uploadFile(id: string, data: Buffer, originalName: string, actorId: string | null, canReplace: boolean): Promise<Result<{
        document?: AdminPublicDocument;
        auditLabel?: string;
    }>> {
        const denied = await this.checkUpload(id, canReplace);
        if (denied) return { error: denied };
        const invalid = validatePdfUpload(data);
        if (invalid) return { error: new ValidationError(invalid) };
        const sha256 = createHash('sha256').update(data).digest('hex');
        const name = normalizeBoardText(originalName || '').slice(0, 200) || 'documento.pdf';
        const saved = await this.repo.saveFile(id, { originalName: name,
            size: data.length,
            sha256,
            data }, actorId, PUBLIC_DOCUMENT_LIMITS.totalBytes, canReplace);
        if (saved === DOCUMENT_NOT_FOUND) return { error: new PublicDocumentNotFoundError() };
        if (saved === DOCUMENT_NO_SPACE) return { error: new ConflictError(PUBLIC_DOCUMENT_MESSAGES.noSpace) };
        if (saved === DOCUMENT_REPLACE_FORBIDDEN) return { error: new ForbiddenError(PUBLIC_DOCUMENT_MESSAGES.replaceForbidden) };
        return { document: this.admin(saved),
            auditLabel: saved.title };
    }

    /** Metadados do PDF publicado (para a ETag); null = 404. */
    async publishedFile(id: string): Promise<PublishedFile | null> {
        const meta = await this.repo.publishedFileMeta(id);
        return meta ? { sha256: meta.sha256,
            fileName: documentFileName(meta.title) } : null;
    }

    /** O documento e o PDF para o "Ver PDF" do painel, mesmo em rascunho. */
    async adminFile(id: string): Promise<Result<{
        data?: Buffer;
        fileName?: string;
    }>> {
        const current = await this.repo.find(id);
        if (!current) return { error: new PublicDocumentNotFoundError() };
        if (!current.file) return { error: new PublicDocumentNotFoundError(PUBLIC_DOCUMENT_MESSAGES.noFile) };
        const data = await this.repo.fileData(id);
        if (!data) return { error: new PublicDocumentNotFoundError(PUBLIC_DOCUMENT_MESSAGES.noFile) };
        return { data,
            fileName: documentFileName(current.title) };
    }

    fileData(id: string): Promise<Buffer | null> {
        return this.repo.fileData(id);
    }
}
