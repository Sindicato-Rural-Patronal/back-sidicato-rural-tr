// Grupos da diretoria (decisão 009): lista fixa, como lib/member-types.ts e
// lib/room-names.ts. A ordem é a do site. Acrescentar um grupo é uma linha aqui,
// sem migration (a coluna `BoardMember.section` é texto). Depende do estatuto do
// Sindicato; os três foram confirmados pelo usuário em 17/12/2026.
//
// A eleição da diretoria (decisão 011) usa a mesma lista.

export const BOARD_SECTIONS = ['DIRETORIA', 'CONSELHO_FISCAL', 'DELEGADOS'] as const;

export type BoardSection = (typeof BOARD_SECTIONS)[number];

/** Rótulo de cada grupo, como aparece no site e na auditoria. */
export const BOARD_SECTION_LABELS: Record<BoardSection, string> = {
    DIRETORIA: 'Diretoria executiva',
    CONSELHO_FISCAL: 'Conselho fiscal',
    DELEGADOS: 'Delegados representantes',
};

export function isBoardSection(value: unknown): value is BoardSection {
    return typeof value === 'string' && (BOARD_SECTIONS as readonly string[]).includes(value);
}

/** Rótulo do grupo; um valor fora da lista (grupo que saiu do código) sai como gravado. */
export function boardSectionLabel(section: string): string {
    return isBoardSection(section) ? BOARD_SECTION_LABELS[section] : section;
}
