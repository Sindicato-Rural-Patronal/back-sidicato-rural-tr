// Categorias dos documentos do site (decisão 012, parte A): lista fixa, como
// lib/board-sections.ts e lib/room-names.ts. A ordem é a do site. Acrescentar
// uma categoria é uma linha aqui, sem migration (a coluna
// `PublicDocument.category` é texto). A eleição (decisão 011) acrescenta
// `EDITAIS` ("Editais e atas") quando precisar.

export const DOCUMENT_CATEGORIES = ['CONVENCOES', 'ESTATUTO', 'DEMARCACAO', 'INSTITUCIONAL'] as const;

export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/** Rótulo de cada categoria, como aparece no site e na auditoria. */
export const DOCUMENT_CATEGORY_LABELS: Record<DocumentCategory, string> = {
    CONVENCOES: 'Convenções trabalhistas',
    ESTATUTO: 'Estatuto',
    DEMARCACAO: 'Demarcação de terras',
    INSTITUCIONAL: 'Institucional',
};

export function isDocumentCategory(value: unknown): value is DocumentCategory {
    return typeof value === 'string' && (DOCUMENT_CATEGORIES as readonly string[]).includes(value);
}

/** Rótulo da categoria; um valor fora da lista (categoria que saiu do código) sai como gravado. */
export function documentCategoryLabel(category: string): string {
    return isDocumentCategory(category) ? DOCUMENT_CATEGORY_LABELS[category] : category;
}
