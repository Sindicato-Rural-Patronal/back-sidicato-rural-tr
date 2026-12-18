// Diretoria no site (decisão 009): regras puras, sem banco. A regra da gestão
// atual, a situação de cada gestão, a resposta pública de GET /board e os
// textos da auditoria.

import { BOARD_SECTIONS, boardSectionLabel, type BoardSection } from './board-sections.js';
import { wallDay } from './brasilia-time.js';

export const BOARD_TERM_STATUSES = ['CURRENT', 'UPCOMING', 'PAST', 'DRAFT'] as const;
export type BoardTermStatus = (typeof BOARD_TERM_STATUSES)[number];

/** O que a regra da gestão atual lê de cada gestão (as excluídas já ficaram de fora). */
export type TermForRule = {
    id: string;
    startDate: Date;
    isPublished: boolean;
    createdAt: Date;
};

/** "AAAA-MM-DD" de uma data pura (gravada como T00:00:00.000Z, decisão 004). */
export function pureDay(d: Date): string {
    return wallDay(d);
}

function started(term: { startDate: Date }, today: string): boolean {
    return pureDay(term.startDate) <= today;
}

/** Mais nova primeiro: início mais recente; no empate, a criada por último (e o id, para não depender da ordem). */
function newer(a: TermForRule, b: TermForRule): boolean {
    const byStart = a.startDate.getTime() - b.startDate.getTime();
    if (byStart !== 0) return byStart > 0;
    const byCreated = a.createdAt.getTime() - b.createdAt.getTime();
    if (byCreated !== 0) return byCreated > 0;
    return a.id > b.id;
}

/**
 * A gestão que o site mostra: entre as publicadas cujo início já chegou
 * (`today` = o dia de Brasília, "AAAA-MM-DD"), a de início mais recente; no
 * empate, a criada por último. O fim do mandato não conta (mandato prorrogado
 * continua no site). Nenhuma → null.
 */
export function currentTerm<T extends TermForRule>(terms: readonly T[], today: string): T | null {
    let best: T | null = null;
    for (const term of terms) {
        if (!term.isPublished || !started(term, today)) continue;
        if (!best || newer(term, best)) best = term;
    }
    return best;
}

/** Situação da gestão no painel. `current` = o resultado de `currentTerm` sobre as mesmas gestões. */
export function termStatus(term: TermForRule, current: { id: string } | null, today: string): BoardTermStatus {
    if (!term.isPublished) return 'DRAFT';
    if (current && current.id === term.id) return 'CURRENT';
    if (!started(term, today)) return 'UPCOMING';
    return 'PAST';
}

/** O fim do mandato é antes de hoje (só para o aviso do painel). */
export function mandateEnded(term: { endDate: Date }, today: string): boolean {
    return pureDay(term.endDate) < today;
}

/** Membro como o site e a auditoria leem. */
export type BoardMemberView = {
    section: string;
    position: string | null;
    isSubstitute: boolean;
    showPhoto: boolean;
    order: number;
    createdAt: Date;
    person: {
        name: string;
        avatar: string | null;
    };
};

function sectionIndex(section: string): number {
    const i = (BOARD_SECTIONS as readonly string[]).indexOf(section);
    return i === -1 ? BOARD_SECTIONS.length : i;
}

/** Ordem do site: o grupo (na ordem da lista fixa), titulares antes dos suplentes, a `order` e, no empate, o mais antigo. */
export function sortForSite<T extends BoardMemberView>(members: readonly T[]): T[] {
    return [...members].sort((a, b) =>
        sectionIndex(a.section) - sectionIndex(b.section)
        || Number(a.isSubstitute) - Number(b.isSubstitute)
        || a.order - b.order
        || a.createdAt.getTime() - b.createdAt.getTime());
}

export type PublicBoardMember = {
    name: string;
    position: string | null;
    isSubstitute: boolean;
    photo: string | null;
};

export type PublicBoardGroup = {
    section: BoardSection;
    label: string;
    members: PublicBoardMember[];
};

export type PublicBoard = {
    term: {
        name: string;
        startDate: string;
        endDate: string;
    } | null;
    groups: PublicBoardGroup[];
};

/**
 * A pessoa no site: só nome, cargo, suplente e a foto. A foto do cadastro sai
 * só com `showPhoto` (autorização de uso de imagem, decisão 009, opção A) e
 * quando a pessoa tem foto; senão null (o site mostra as iniciais). Nada de
 * id, CPF, e-mail ou telefone.
 */
export function publicMember(m: BoardMemberView): PublicBoardMember {
    return {
        name: m.person.name,
        position: m.position,
        isSubstitute: m.isSubstitute,
        photo: m.showPhoto && m.person.avatar ? m.person.avatar : null,
    };
}

/**
 * Resposta de GET /board. Sem gestão atual → `{ term: null, groups: [] }`.
 * Grupos na ordem da lista fixa; grupo sem membro não vem; grupo que saiu da
 * lista não aparece.
 */
export function publicBoard(
    term: {
        name: string;
        startDate: Date;
        endDate: Date;
    } | null,
    members: readonly BoardMemberView[],
): PublicBoard {
    if (!term) return { term: null,
        groups: [] };
    const sorted = sortForSite(members);
    const groups: PublicBoardGroup[] = [];
    for (const section of BOARD_SECTIONS) {
        const inGroup = sorted.filter(m => m.section === section);
        if (inGroup.length === 0) continue;
        groups.push({ section,
            label: boardSectionLabel(section),
            members: inGroup.map(publicMember) });
    }
    return {
        term: { name: term.name,
            startDate: pureDay(term.startDate),
            endDate: pureDay(term.endDate) },
        groups,
    };
}

/** O papel do membro em palavras: o cargo, ou "Suplente", ou "Sem cargo". */
export function memberRole(m: {
    position: string | null;
    isSubstitute: boolean;
}): string {
    return m.position ?? (m.isSubstitute ? 'Suplente' : 'Sem cargo');
}

/** Alvo do membro na auditoria: "JOAO DA SILVA — Presidente (Gestão 2024–2027)". */
export function memberAuditLabel(
    personName: string,
    m: {
        position: string | null;
        isSubstitute: boolean;
    },
    termName: string,
): string {
    return `${personName} — ${memberRole(m)} (${termName})`;
}

/**
 * Os membros da gestão numa linha só, na ordem do site, para o "antes e depois"
 * da auditoria: "Diretoria executiva: Presidente JOAO DA SILVA, Conselho fiscal:
 * Suplente MARIA SOUZA". Sem membro → null.
 */
export function membersAuditText(members: readonly BoardMemberView[]): string | null {
    if (members.length === 0) return null;
    return sortForSite(members)
        .map(m => {
            const role = m.position
                ? `${m.position}${m.isSubstitute ? ' (suplente)' : ''} `
                : m.isSubstitute ? 'Suplente ' : '';
            return `${boardSectionLabel(m.section)}: ${role}${m.person.name}`;
        })
        .join(', ');
}
