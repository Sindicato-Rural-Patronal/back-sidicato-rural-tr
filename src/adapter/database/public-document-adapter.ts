import type { PrismaClient } from '../../generated/prisma/client.js';
import { semRegistro } from './prisma-errors.js';
import {
    DOCUMENT_NO_SPACE,
    DOCUMENT_NOT_FOUND,
    DOCUMENT_REPLACE_FORBIDDEN,
    type PublicDocumentFileInput,
    type PublicDocumentInput,
    type PublicDocumentRepository,
    type PublicDocumentRow,
} from '../../ports/external/public-document-repository.js';

// Documentos do site (decisão 012, parte A). O PDF fica em PublicDocumentFile;
// as listas e a leitura de um documento nunca carregam os bytes (`data`).

type Tx = Pick<PrismaClient, 'publicDocument'>;

const fileMeta = { select: { originalName: true,
    size: true,
    sha256: true,
    updatedAt: true } } as const;

const docSelect = {
    id: true,
    category: true,
    title: true,
    description: true,
    validFrom: true,
    validUntil: true,
    registrationNumber: true,
    protocolDate: true,
    isPublished: true,
    createdById: true,
    updatedById: true,
    createdAt: true,
    updatedAt: true,
    file: fileMeta,
} as const;

type SelectedDoc = {
    id: string;
    category: string;
    title: string;
    description: string | null;
    validFrom: Date | null;
    validUntil: Date | null;
    registrationNumber: string | null;
    protocolDate: Date | null;
    isPublished: boolean;
    createdById: string | null;
    updatedById: string | null;
    createdAt: Date;
    updatedAt: Date;
    file: {
        originalName: string;
        size: number;
        sha256: string;
        updatedAt: Date;
    } | null;
};

function toRow(d: SelectedDoc): PublicDocumentRow {
    const { file, ...rest } = d;
    return { ...rest,
        file: file ? { originalName: file.originalName,
            size: file.size,
            sha256: file.sha256,
            uploadedAt: file.updatedAt } : null };
}

/** Documento não excluído. */
const ACTIVE = { isDeleted: false } as const;

async function findActive(db: Tx, id: string): Promise<PublicDocumentRow | null> {
    const d = await db.publicDocument.findFirst({ where: { id,
        ...ACTIVE },
    select: docSelect });
    return d ? toRow(d) : null;
}

export function createPublicDocumentAdapter(prisma: PrismaClient): PublicDocumentRepository {
    return {
        async listActive() {
            const rows = await prisma.publicDocument.findMany({ where: ACTIVE,
                select: docSelect });
            return rows.map(toRow);
        },

        async listPublished() {
            const rows = await prisma.publicDocument.findMany({
                where: { ...ACTIVE,
                    isPublished: true,
                    file: { isNot: null } },
                select: docSelect,
            });
            return rows.map(toRow);
        },

        find: id => findActive(prisma, id),

        countActive: () => prisma.publicDocument.count({ where: ACTIVE }),

        async create(data: PublicDocumentInput, actorId: string | null) {
            const d = await prisma.publicDocument.create({ data: { ...data,
                createdById: actorId },
            select: docSelect });
            return toRow(d);
        },

        async update(id: string, data: Partial<PublicDocumentInput>, actorId: string | null) {
            try {
                const d = await prisma.publicDocument.update({
                    where: { id,
                        ...ACTIVE },
                    data: { ...data,
                        updatedById: actorId },
                    select: docSelect,
                });
                return toRow(d);
            } catch (e) {
                return semRegistro(e, null);
            }
        },

        async softDelete(id: string, actorId: string | null) {
            const { count } = await prisma.publicDocument.updateMany({
                where: { id,
                    ...ACTIVE },
                data: { isDeleted: true,
                    deletedAt: new Date(),
                    updatedById: actorId },
            });
            return count > 0;
        },

        saveFile(id: string, file: PublicDocumentFileInput, actorId: string | null, maxTotalBytes: number, canReplace: boolean) {
            return prisma.$transaction(async tx => {
                // Um envio de cada vez: a conta do espaço e a conferência de "já tem
                // PDF" valem até o fim da transação.
                await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext('public-documents-space'))`;
                const doc = await tx.publicDocument.findFirst({ where: { id,
                    ...ACTIVE },
                select: { id: true,
                    file: { select: { id: true } } } });
                if (!doc) return DOCUMENT_NOT_FOUND;
                if (doc.file && !canReplace) return DOCUMENT_REPLACE_FORBIDDEN;
                const used = await tx.publicDocumentFile.aggregate({
                    _sum: { size: true },
                    where: { documentId: { not: id },
                        document: ACTIVE },
                });
                if ((used._sum.size ?? 0) + file.size > maxTotalBytes) return DOCUMENT_NO_SPACE;
                // Buffer é um Uint8Array no runtime; só o genérico do ArrayBuffer
                // difere (como na ficha de inscrição).
                const data = file.data as Uint8Array<ArrayBuffer>;
                const values = { originalName: file.originalName,
                    size: file.size,
                    sha256: file.sha256,
                    data,
                    uploadedById: actorId };
                await tx.publicDocumentFile.upsert({
                    where: { documentId: id },
                    create: { documentId: id,
                        ...values },
                    update: values,
                });
                await tx.publicDocument.update({ where: { id },
                    data: { updatedById: actorId } });
                return (await findActive(tx, id))!;
            }, { maxWait: 10_000,
                timeout: 30_000 });
        },

        async publishedFileMeta(id: string) {
            const d = await prisma.publicDocument.findFirst({
                where: { id,
                    ...ACTIVE,
                    isPublished: true },
                select: { title: true,
                    file: { select: { sha256: true,
                        size: true } } },
            });
            if (!d?.file) return null;
            return { title: d.title,
                sha256: d.file.sha256,
                size: d.file.size };
        },

        async fileData(id: string) {
            const f = await prisma.publicDocumentFile.findFirst({
                where: { documentId: id,
                    document: ACTIVE },
                select: { data: true },
            });
            // Sem cópia: o Buffer olha a mesma memória que o Prisma devolveu.
            return f ? Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength) : null;
        },
    };
}
