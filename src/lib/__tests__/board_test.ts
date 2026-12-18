import { describe, it, expect } from 'vitest';
import {
    currentTerm,
    mandateEnded,
    memberAuditLabel,
    membersAuditText,
    publicBoard,
    termStatus,
    type BoardMemberView,
} from '../board.js';
import { BOARD_SECTIONS, BOARD_SECTION_LABELS, boardSectionLabel, isBoardSection } from '../board-sections.js';

// Diretoria no site (decisão 009, item 2 e item 4): a regra da gestão atual, a
// situação de cada gestão e a resposta pública de GET /board.

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
let seq = 0;
function term(id: string, start: string, opts: {
    published?: boolean;
    end?: string;
    createdAt?: string;
} = {}) {
    seq += 1;
    return {
        id,
        name: `Gestão ${id}`,
        startDate: day(start),
        endDate: day(opts.end ?? '2099-12-31'),
        isPublished: opts.published ?? true,
        createdAt: new Date(opts.createdAt ?? `2026-01-01T00:00:${String(seq % 60).padStart(2, '0')}.000Z`),
    };
}

function member(over: Partial<BoardMemberView> & { name?: string } = {}): BoardMemberView {
    const { name, ...rest } = over;
    return {
        section: 'DIRETORIA',
        position: null,
        isSubstitute: false,
        showPhoto: false,
        order: 0,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        person: { name: name ?? 'FULANO',
            avatar: null },
        ...rest,
    };
}

describe('grupos da diretoria (lista fixa)', () => {
    it('os três grupos, na ordem do site, com os rótulos', () => {
        expect(BOARD_SECTIONS).toEqual(['DIRETORIA', 'CONSELHO_FISCAL', 'DELEGADOS']);
        expect(BOARD_SECTION_LABELS).toEqual({
            DIRETORIA: 'Diretoria executiva',
            CONSELHO_FISCAL: 'Conselho fiscal',
            DELEGADOS: 'Delegados representantes',
        });
        expect(isBoardSection('DELEGADOS')).toBe(true);
        expect(isBoardSection('SUPLENTES')).toBe(false);
        expect(boardSectionLabel('ANTIGO')).toBe('ANTIGO');
    });
});

describe('currentTerm e termStatus', () => {
    const today = '2026-12-17';

    it('rascunho nunca é a atual, mesmo já começado', () => {
        const draft = term('r', '2024-01-01', { published: false });
        expect(currentTerm([draft], today)).toBeNull();
        expect(termStatus(draft, null, today)).toBe('DRAFT');
    });

    it('publicada com início amanhã é UPCOMING e vira CURRENT no dia', () => {
        const next = term('n', '2026-12-18');
        expect(currentTerm([next], today)).toBeNull();
        expect(termStatus(next, null, today)).toBe('UPCOMING');
        const onTheDay = currentTerm([next], '2026-12-18');
        expect(onTheDay?.id).toBe('n');
        expect(termStatus(next, onTheDay, '2026-12-18')).toBe('CURRENT');
    });

    it('duas publicadas já começadas: vale a de início mais recente, e a outra é PAST', () => {
        const old = term('a', '2021-01-01');
        const recent = term('b', '2024-01-01');
        const current = currentTerm([recent, old], today);
        expect(current?.id).toBe('b');
        expect(termStatus(recent, current, today)).toBe('CURRENT');
        expect(termStatus(old, current, today)).toBe('PAST');
    });

    it('no empate do início, vale a criada por último', () => {
        const first = term('x', '2024-01-01', { createdAt: '2026-01-01T10:00:00.000Z' });
        const second = term('y', '2024-01-01', { createdAt: '2026-01-02T10:00:00.000Z' });
        expect(currentTerm([second, first], today)?.id).toBe('y');
        expect(currentTerm([first, second], today)?.id).toBe('y');
    });

    it('gestão publicada mais nova ainda não começada não tira a atual: a atual segue, a nova é UPCOMING', () => {
        const now = term('a', '2024-01-01');
        const next = term('b', '2027-01-01');
        const current = currentTerm([now, next], today);
        expect(current?.id).toBe('a');
        expect(termStatus(next, current, today)).toBe('UPCOMING');
    });

    it('mandato terminado continua CURRENT, com mandateEnded', () => {
        const ended = term('e', '2022-01-01', { end: '2025-12-31' });
        const current = currentTerm([ended], today);
        expect(current?.id).toBe('e');
        expect(termStatus(ended, current, today)).toBe('CURRENT');
        expect(mandateEnded(ended, today)).toBe(true);
        expect(mandateEnded(term('f', '2022-01-01', { end: today }), today)).toBe(false);
    });

    it('o início no próprio dia já conta', () => {
        expect(currentTerm([term('h', today)], today)?.id).toBe('h');
    });
});

describe('publicBoard (GET /board)', () => {
    const current = { name: 'Gestão 2024–2027',
        startDate: day('2024-01-01'),
        endDate: day('2027-12-31') };

    it('sem gestão atual → { term: null, groups: [] }', () => {
        expect(publicBoard(null, [member()])).toEqual({ term: null,
            groups: [] });
    });

    it('gestão sem membros → a gestão, com os grupos vazios', () => {
        expect(publicBoard(current, [])).toEqual({
            term: { name: 'Gestão 2024–2027',
                startDate: '2024-01-01',
                endDate: '2027-12-31' },
            groups: [],
        });
    });

    it('grupos na ordem da lista fixa, titulares antes dos suplentes, cada parte pela ordem; grupo vazio some', () => {
        const r = publicBoard(current, [
            member({ name: 'DELEGADO',
                section: 'DELEGADOS',
                order: 0 }),
            member({ name: 'SUPLENTE A',
                isSubstitute: true,
                order: 1 }),
            member({ name: 'VICE',
                position: 'Vice-presidente',
                order: 5 }),
            member({ name: 'PRESIDENTE',
                position: 'Presidente',
                order: 2 }),
            member({ name: 'SUPLENTE B',
                isSubstitute: true,
                order: 0 }),
            member({ name: 'FORA DA LISTA',
                section: 'ANTIGO' }),
        ]);
        expect(r.groups.map(g => [g.section, g.label])).toEqual([
            ['DIRETORIA', 'Diretoria executiva'],
            ['DELEGADOS', 'Delegados representantes'],
        ]);
        expect(r.groups[0].members.map(m => m.name)).toEqual(['PRESIDENTE', 'VICE', 'SUPLENTE B', 'SUPLENTE A']);
    });

    it('photo só com showPhoto e foto no cadastro', () => {
        const r = publicBoard(current, [
            member({ name: 'COM FOTO LIGADA',
                showPhoto: true,
                order: 0,
                person: { name: 'COM FOTO LIGADA',
                    avatar: 'https://x/a.jpg' } }),
            member({ name: 'FOTO DESLIGADA',
                showPhoto: false,
                order: 1,
                person: { name: 'FOTO DESLIGADA',
                    avatar: 'https://x/b.jpg' } }),
            member({ name: 'SEM FOTO',
                showPhoto: true,
                order: 2 }),
        ]);
        expect(r.groups[0].members.map(m => m.photo)).toEqual(['https://x/a.jpg', null, null]);
    });

    it('as chaves de cada membro são exatamente name, position, isSubstitute e photo', () => {
        const withExtras = {
            ...member({ position: 'Presidente' }),
            id: 'm1',
            userDataId: 'u1',
            person: { name: 'JOAO',
                avatar: null,
                cpf: '12345678901',
                email: 'a@b.c',
                phone: '44999999999' },
        } as unknown as BoardMemberView;
        const r = publicBoard(current, [withExtras]);
        expect(Object.keys(r.groups[0].members[0]).sort()).toEqual(['isSubstitute', 'name', 'photo', 'position']);
        expect(Object.keys(r).sort()).toEqual(['groups', 'term']);
        expect(Object.keys(r.term!).sort()).toEqual(['endDate', 'name', 'startDate']);
        expect(Object.keys(r.groups[0]).sort()).toEqual(['label', 'members', 'section']);
    });
});

describe('textos da auditoria', () => {
    it('alvo do membro: o cargo, ou "Suplente", ou "Sem cargo"', () => {
        expect(memberAuditLabel('JOAO', { position: 'Presidente',
            isSubstitute: false }, 'Gestão 2024–2027'))
            .toBe('JOAO — Presidente (Gestão 2024–2027)');
        expect(memberAuditLabel('ANA', { position: null,
            isSubstitute: true }, 'G')).toBe('ANA — Suplente (G)');
        expect(memberAuditLabel('ZE', { position: null,
            isSubstitute: false }, 'G')).toBe('ZE — Sem cargo (G)');
    });

    it('membros numa linha, na ordem do site', () => {
        expect(membersAuditText([])).toBeNull();
        expect(membersAuditText([
            member({ name: 'MARIA',
                section: 'CONSELHO_FISCAL',
                isSubstitute: true }),
            member({ name: 'JOAO',
                position: 'Presidente' }),
            member({ name: 'ZE',
                position: 'Tesoureiro',
                isSubstitute: true,
                order: 3 }),
        ])).toBe('Diretoria executiva: Presidente JOAO, Diretoria executiva: Tesoureiro (suplente) ZE, Conselho fiscal: Suplente MARIA');
    });
});
