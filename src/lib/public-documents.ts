import { wallDay } from './brasilia-time.js';
import { stripAccents } from './text.js';
import { DOCUMENT_CATEGORIES, documentCategoryLabel } from './document-categories.js';

// Documentos do site (decisão 012, parte A): as regras puras da lista pública,
// do documento no painel e da auditoria.

export const PUBLIC_DOCUMENT_STATUSES = ['PUBLISHED', 'DRAFT', 'NO_FILE'] as const;
export type PublicDocumentStatus = (typeof PUBLIC_DOCUMENT_STATUSES)[number];

/** O que as regras leem do documento (o PDF só pelos metadados). */
export type DocumentForRules = {
    id: string;
    category: string;
    title: string;
    description: string | null;
    validFrom: Date | null;
    validUntil: Date | null;
    registrationNumber: string | null;
    protocolDate: Date | null;
    isPublished: boolean;
    createdAt: Date;
    file: {
        originalName: string;
        size: number;
        sha256: string;
    } | null;
};

const day = (d: Date | null): string | null => (d ? wallDay(d) : null);

/** Tem as duas datas e hoje (AAAA-MM-DD) está entre elas, contando o primeiro e o último dia. */
export function isCurrentDocument(d: Pick<DocumentForRules, 'validFrom' | 'validUntil'>, today: string): boolean {
    const from = day(d.validFrom);
    const until = day(d.validUntil);
    return from !== null && until !== null && from <= today && today <= until;
}

/** O fim da vigência é antes de hoje (só informa). */
export function validityEnded(d: Pick<DocumentForRules, 'validUntil'>, today: string): boolean {
    const until = day(d.validUntil);
    return until !== null && until < today;
}

export function documentStatus(d: Pick<DocumentForRules, 'isPublished' | 'file'>): PublicDocumentStatus {
    if (d.isPublished) return 'PUBLISHED';
    return d.file ? 'DRAFT' : 'NO_FILE';
}

const FILE_NAME_MAX = 80;

/**
 * Nome do arquivo no site, a partir do título: sem acento, em minúsculas, o que
 * não é letra nem número vira hífen, até 80 caracteres, mais ".pdf". O nome
 * original do arquivo pode trazer dado pessoal e nunca sai.
 */
export function documentFileName(title: string): string {
    const slug = stripAccents(title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, FILE_NAME_MAX)
        .replace(/-+$/g, '');
    return `${slug || 'documento'}.pdf`;
}

/** Versão do link (`?v=`): os 12 primeiros caracteres do SHA-256. */
export const fileVersion = (sha256: string) => sha256.slice(0, 12);

/**
 * Ordem do site e do painel: categoria na ordem da lista fixa (as que saíram da
 * lista no fim); dentro dela, `validFrom` do mais novo para o mais antigo (sem
 * data por último), depois o título, depois o mais antigo cadastrado.
 */
export function sortDocuments<T extends Pick<DocumentForRules, 'category' | 'validFrom' | 'title' | 'createdAt'>>(docs: T[]): T[] {
    const rank = (c: string) => {
        const i = (DOCUMENT_CATEGORIES as readonly string[]).indexOf(c);
        return i === -1 ? DOCUMENT_CATEGORIES.length : i;
    };
    return [...docs].sort((a, b) =>
        rank(a.category) - rank(b.category)
        || (b.validFrom?.getTime() ?? -Infinity) - (a.validFrom?.getTime() ?? -Infinity)
        || a.title.localeCompare(b.title, 'pt-BR')
        || a.createdAt.getTime() - b.createdAt.getTime());
}

export type PublicDocumentView = {
    id: string;
    title: string;
    description: string | null;
    validFrom: string | null;
    validUntil: string | null;
    isCurrent: boolean;
    registrationNumber: string | null;
    protocolDate: string | null;
    file: {
        name: string;
        size: number;
        url: string;
    };
};

export type PublicDocumentsResponse = {
    groups: {
        category: string;
        label: string;
        documents: PublicDocumentView[];
    }[];
};

/**
 * A resposta de GET /public-documents: só os publicados com PDF, por categoria,
 * na ordem do site; categoria sem documento não vem; nada de quem enviou nem do
 * nome original do arquivo.
 */
export function publicDocuments(docs: DocumentForRules[], today: string): PublicDocumentsResponse {
    const groups: PublicDocumentsResponse['groups'] = [];
    for (const d of sortDocuments(docs.filter(x => x.isPublished && x.file))) {
        const file = d.file!;
        const view: PublicDocumentView = {
            id: d.id,
            title: d.title,
            description: d.description,
            validFrom: day(d.validFrom),
            validUntil: day(d.validUntil),
            isCurrent: isCurrentDocument(d, today),
            registrationNumber: d.registrationNumber,
            protocolDate: day(d.protocolDate),
            file: {
                name: documentFileName(d.title),
                size: file.size,
                url: `/public-documents/${d.id}/file?v=${fileVersion(file.sha256)}`,
            },
        };
        const last = groups[groups.length - 1];
        if (last && last.category === d.category) last.documents.push(view);
        else groups.push({ category: d.category,
            label: documentCategoryLabel(d.category),
            documents: [view] });
    }
    return { groups };
}

/** "1,2 MB" ou "265 KB" (como o painel mostra). */
export function fileSizeLabel(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(1).replace('.', ',')} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** O PDF na auditoria: "cct.pdf · 1,2 MB · 3f2a9c1b" (nunca os bytes). */
export function fileAuditText(file: Pick<NonNullable<DocumentForRules['file']>, 'originalName' | 'size' | 'sha256'>): string {
    return `${file.originalName} · ${fileSizeLabel(file.size)} · ${file.sha256.slice(0, 8)}`;
}

/** O documento na auditoria (antes e depois). */
export function documentAuditSnapshot(d: Omit<DocumentForRules, 'id' | 'createdAt'>): Record<string, unknown> {
    return {
        category: documentCategoryLabel(d.category),
        title: d.title,
        description: d.description,
        validFrom: day(d.validFrom),
        validUntil: day(d.validUntil),
        registrationNumber: d.registrationNumber,
        protocolDate: day(d.protocolDate),
        isPublished: d.isPublished,
        file: d.file ? fileAuditText(d.file) : null,
    };
}

/**
 * `If-None-Match` bate com a ETag (o SHA-256)? Aceita a lista separada por
 * vírgula, o `W/` e o `*`.
 */
export function etagMatches(ifNoneMatch: string | string[] | undefined, sha256: string): boolean {
    if (!ifNoneMatch) return false;
    const header = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(',') : ifNoneMatch;
    return header.split(',').some(raw => {
        const tag = raw.trim().replace(/^W\//, '');
        return tag === '*' || tag.replace(/^"|"$/g, '') === sha256;
    });
}

