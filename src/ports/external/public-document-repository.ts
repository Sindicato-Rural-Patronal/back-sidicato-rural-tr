import type { DocumentForRules } from '../../lib/public-documents.js';

// Documentos do site (decisão 012, parte A). As listas e a leitura de um
// documento trazem só os metadados do PDF: o conteúdo sai por `fileData`.

export type PublicDocumentRow = DocumentForRules & {
    createdById: string | null;
    updatedById: string | null;
    updatedAt: Date;
    file: (NonNullable<DocumentForRules['file']> & { uploadedAt: Date }) | null;
};

export type PublicDocumentInput = {
    category: string;
    title: string;
    description: string | null;
    validFrom: Date | null;
    validUntil: Date | null;
    registrationNumber: string | null;
    protocolDate: Date | null;
    isPublished: boolean;
};

export type PublicDocumentFileInput = {
    originalName: string;
    size: number;
    sha256: string;
    data: Buffer;
};

export const DOCUMENT_NOT_FOUND = 'NOT_FOUND';
export const DOCUMENT_NO_SPACE = 'NO_SPACE';
/** O documento já tem PDF e quem envia não pode trocar (só CREATE_BANNER, SR-200). */
export const DOCUMENT_REPLACE_FORBIDDEN = 'REPLACE_FORBIDDEN';

export interface PublicDocumentRepository {
    /** Todos os não excluídos (com os rascunhos), sem o conteúdo do PDF. */
    listActive(): Promise<PublicDocumentRow[]>;
    /** Os publicados e não excluídos que têm PDF. */
    listPublished(): Promise<PublicDocumentRow[]>;
    /** Um documento não excluído, ou null. */
    find(id: string): Promise<PublicDocumentRow | null>;
    countActive(): Promise<number>;
    create(data: PublicDocumentInput, actorId: string | null): Promise<PublicDocumentRow>;
    /** null = inexistente ou excluído. */
    update(id: string, data: Partial<PublicDocumentInput>, actorId: string | null): Promise<PublicDocumentRow | null>;
    /** false = inexistente ou já excluído. O PDF fica no banco. */
    softDelete(id: string, actorId: string | null): Promise<boolean>;
    /**
     * Grava ou troca o PDF, numa transação com a trava do espaço: a soma dos PDFs
     * dos documentos não excluídos (sem o que está sendo trocado) mais este não
     * pode passar de `maxTotalBytes`. Com `canReplace` false, um documento que
     * já tem PDF não é tocado (DOCUMENT_REPLACE_FORBIDDEN): a conferência fica
     * dentro da trava, então dois primeiros envios ao mesmo tempo não passam os dois.
     */
    saveFile(
        id: string,
        file: PublicDocumentFileInput,
        actorId: string | null,
        maxTotalBytes: number,
        canReplace: boolean,
    ): Promise<PublicDocumentRow | typeof DOCUMENT_NOT_FOUND | typeof DOCUMENT_NO_SPACE | typeof DOCUMENT_REPLACE_FORBIDDEN>;
    /** Metadados do PDF de um documento publicado e não excluído (para a ETag), ou null. */
    publishedFileMeta(id: string): Promise<{
        title: string;
        sha256: string;
        size: number;
    } | null>;
    /** O conteúdo do PDF de um documento não excluído (publicado ou não), ou null. */
    fileData(id: string): Promise<Buffer | null>;
}
