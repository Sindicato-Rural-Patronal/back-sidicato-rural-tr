import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
    BoardUseCase,
    BOARD_MESSAGES,
    checkMandate,
    normalizeBoardText,
    parsePureDate,
} from '../board-usecases.js';
import {
    DUPLICATE_MEMBER,
    type BoardMemberInput,
    type BoardMemberRow,
    type BoardRepository,
    type BoardTermInput,
    type BoardTermRow,
} from '../../ports/external/board-repository.js';
import { ValidationError } from '../../errors/validation.js';
import { BoardMemberNotFoundError, BoardTermNotFoundError, UserDataNotFoundError } from '../../errors/not-found.js';
import { BoardMemberAlreadyExistsError } from '../../errors/conflict.js';

// Diretoria no site (decisão 009, itens 2 e 4): as validações e as regras dos
// use cases, sobre um repositório em memória.

type StoredTerm = BoardTermRow & { isDeleted: boolean };
type StoredMember = Omit<BoardMemberRow, 'person'> & { isDeleted: boolean };

const PEOPLE: Record<string, {
    id: string;
    name: string;
    avatar: string | null;
}> = {
    joao: { id: 'joao',
        name: 'JOAO DA SILVA',
        avatar: 'https://x/joao.jpg' },
    maria: { id: 'maria',
        name: 'MARIA SOUZA',
        avatar: null },
};

class MemoryBoard implements BoardRepository {
    terms: StoredTerm[] = [];
    members: StoredMember[] = [];
    /** Simula o índice parcial: o próximo create/update esbarra nele. */
    raceOnNextWrite = false;
    private clock = 0;
    private now() {
        this.clock += 1;
        return new Date(Date.UTC(2026, 0, 1, 0, 0, this.clock));
    }
    private row(m: StoredMember): BoardMemberRow {
        const { isDeleted: _d, ...rest } = m;
        return { ...rest,
            person: PEOPLE[m.userDataId] };
    }
    private active(termId: string) {
        return this.members
            .filter(m => m.termId === termId && !m.isDeleted)
            .sort((a, b) => a.order - b.order || a.createdAt.getTime() - b.createdAt.getTime());
    }
    private termRow(t: StoredTerm): BoardTermRow {
        const { isDeleted: _d, ...rest } = t;
        return rest;
    }
    async listTerms() {
        return this.terms.filter(t => !t.isDeleted).map(t => this.termRow(t));
    }
    async listTermsWithMembers() {
        return (await this.listTerms()).map(t => ({ ...t,
            members: this.active(t.id).map(m => this.row(m)) }));
    }
    async findTerm(id: string) {
        const t = this.terms.find(x => x.id === id && !x.isDeleted);
        return t ? this.termRow(t) : null;
    }
    async listMembers(termId: string) {
        return this.active(termId).map(m => this.row(m));
    }
    async createTerm(data: BoardTermInput) {
        const at = this.now();
        const t: StoredTerm = { id: randomUUID(),
            ...data,
            createdAt: at,
            updatedAt: at,
            isDeleted: false };
        this.terms.push(t);
        return this.termRow(t);
    }
    async updateTerm(id: string, data: Partial<BoardTermInput>) {
        const t = this.terms.find(x => x.id === id && !x.isDeleted);
        if (!t) return null;
        Object.assign(t, data, { updatedAt: this.now() });
        return this.termRow(t);
    }
    async softDeleteTerm(id: string) {
        const t = this.terms.find(x => x.id === id && !x.isDeleted);
        if (!t) return false;
        t.isDeleted = true;
        for (const m of this.members) if (m.termId === id) m.isDeleted = true;
        return true;
    }
    async findMember(termId: string, memberId: string) {
        const m = this.members.find(x => x.id === memberId && x.termId === termId && !x.isDeleted);
        return m ? this.row(m) : null;
    }
    async hasMemberInSection(termId: string, section: string, userDataId: string, exceptMemberId?: string) {
        return this.members.some(m => m.termId === termId && m.section === section && m.userDataId === userDataId
            && !m.isDeleted && m.id !== exceptMemberId);
    }
    async countMembers(termId: string) {
        return this.active(termId).length;
    }
    async nextOrder(termId: string) {
        const orders = this.active(termId).map(m => m.order);
        return orders.length ? Math.max(...orders) + 1 : 0;
    }
    async createMember(data: BoardMemberInput) {
        if (this.raceOnNextWrite) {
            this.raceOnNextWrite = false;
            return DUPLICATE_MEMBER;
        }
        const m: StoredMember = { id: randomUUID(),
            ...data,
            createdAt: this.now(),
            isDeleted: false };
        this.members.push(m);
        return this.row(m);
    }
    async updateMember(id: string, data: Partial<BoardMemberInput>) {
        if (this.raceOnNextWrite) {
            this.raceOnNextWrite = false;
            return DUPLICATE_MEMBER;
        }
        const m = this.members.find(x => x.id === id && !x.isDeleted);
        if (!m) return null;
        Object.assign(m, data);
        return this.row(m);
    }
    async softDeleteMember(id: string) {
        const m = this.members.find(x => x.id === id && !x.isDeleted);
        if (!m) return false;
        m.isDeleted = true;
        return true;
    }
    async reorderMembers(termId: string, ids: string[]) {
        ids.forEach((id, order) => {
            const m = this.members.find(x => x.id === id && x.termId === termId);
            if (m) m.order = order;
        });
    }
}

let repo: MemoryBoard;
let today: string;
let board: BoardUseCase;
const people = { findById: async (id: string) => (PEOPLE[id] ? ({ id } as never) : null) };

beforeEach(() => {
    repo = new MemoryBoard();
    today = '2026-12-17';
    board = new BoardUseCase(repo, people, () => today);
});

const validTerm = { name: 'Gestão 2024–2027',
    startDate: '2024-01-01',
    endDate: '2027-12-31' };

async function newTerm(over: Record<string, unknown> = {}) {
    const r = await board.createTerm({ ...validTerm,
        ...over });
    expect(r.error).toBeUndefined();
    return r.term!;
}

async function addMember(termId: string, body: Record<string, unknown>) {
    const r = await board.addMember(termId, body);
    expect(r.error).toBeUndefined();
    return r.member!;
}

function expect400(r: { error?: Error }, message: string) {
    expect(r.error).toBeInstanceOf(ValidationError);
    expect(r.error?.message).toBe(message);
}

describe('textos e datas', () => {
    it('normalizeBoardText tira os espaços das pontas, junta os do meio e troca caractere de controle', () => {
        expect(normalizeBoardText('  Gestão \t 2024\n2027  ')).toBe('Gestão 2024 2027');
        expect(normalizeBoardText('a\u0000b')).toBe('a b');
    });

    it('parsePureDate: AAAA-MM-DD de um dia que existe, ano de 1900 a 2999', () => {
        expect(parsePureDate('2024-02-29')?.toISOString()).toBe('2024-02-29T00:00:00.000Z');
        expect(parsePureDate(' 2024-01-01 ')?.toISOString()).toBe('2024-01-01T00:00:00.000Z');
        for (const bad of ['2023-02-29', '2024-13-01', '1899-12-31', '3000-01-01', '01/01/2024', '2024-01-01T00:00:00.000Z', '', null, 20240101]) {
            expect(parsePureDate(bad), String(bad)).toBeNull();
        }
    });

    it('checkMandate: fim antes do início e mais de 10 anos', () => {
        const d = (s: string) => parsePureDate(s)!;
        expect(checkMandate(d('2024-01-01'), d('2024-01-01'))).toBeNull();
        expect(checkMandate(d('2024-01-02'), d('2024-01-01'))).toBe(BOARD_MESSAGES.endBeforeStart);
        expect(checkMandate(d('2024-01-01'), d('2034-01-01'))).toBeNull();
        expect(checkMandate(d('2024-01-01'), d('2034-01-02'))).toBe(BOARD_MESSAGES.tooLong);
    });
});

describe('gestões', () => {
    it('criar: nome normalizado, datas puras, rascunho por padrão, status e members []', async () => {
        const t = await newTerm({ name: '  Gestão   2024–2027 ' });
        expect(t).toMatchObject({ name: 'Gestão 2024–2027',
            startDate: '2024-01-01',
            endDate: '2027-12-31',
            isPublished: false,
            status: 'DRAFT',
            mandateEnded: false,
            members: [] });
        expect(repo.terms[0].startDate.toISOString()).toBe('2024-01-01T00:00:00.000Z');
    });

    it('criar publicada já começada → CURRENT', async () => {
        expect((await newTerm({ isPublished: true })).status).toBe('CURRENT');
    });

    it('nome de 2 a 80 letras', async () => {
        for (const name of ['A', '   ', '', 'x'.repeat(81), null, 12]) {
            expect400(await board.createTerm({ ...validTerm,
                name }), BOARD_MESSAGES.name);
        }
        expect((await board.createTerm({ ...validTerm,
            name: 'x'.repeat(80) })).error).toBeUndefined();
    });

    it('datas inválidas, fim antes do início e mais de 10 anos', async () => {
        expect400(await board.createTerm({ ...validTerm,
            startDate: '2024-02-30' }), BOARD_MESSAGES.date);
        expect400(await board.createTerm({ ...validTerm,
            endDate: '0024-01-01' }), BOARD_MESSAGES.date);
        expect400(await board.createTerm({ ...validTerm,
            startDate: undefined }), BOARD_MESSAGES.date);
        expect400(await board.createTerm({ ...validTerm,
            endDate: '2023-12-31' }), BOARD_MESSAGES.endBeforeStart);
        expect400(await board.createTerm({ ...validTerm,
            endDate: '2040-01-01' }), BOARD_MESSAGES.tooLong);
        expect(repo.terms).toHaveLength(0);
    });

    it('PATCH confere as datas juntas, mesmo mudando só uma', async () => {
        const t = await newTerm();
        expect400(await board.updateTerm(t.id, { endDate: '2023-06-30' }), BOARD_MESSAGES.endBeforeStart);
        expect400(await board.updateTerm(t.id, { startDate: '2028-01-01' }), BOARD_MESSAGES.endBeforeStart);
        expect400(await board.updateTerm(t.id, { startDate: '2010-01-01' }), BOARD_MESSAGES.tooLong);
        const r = await board.updateTerm(t.id, { endDate: '2028-12-31' });
        expect(r.term?.endDate).toBe('2028-12-31');
    });

    it('PATCH muda só o que vier; corpo vazio → a gestão sem mudança', async () => {
        const t = await newTerm();
        const empty = await board.updateTerm(t.id, {});
        expect(empty.term).toMatchObject({ name: t.name,
            isPublished: false });
        const pub = await board.updateTerm(t.id, { isPublished: true });
        expect(pub.term).toMatchObject({ name: t.name,
            isPublished: true,
            status: 'CURRENT' });
        expect(pub.auditLabel).toBe('Gestão 2024–2027');
        expect400(await board.updateTerm(t.id, { name: null }), BOARD_MESSAGES.name);
    });

    it('PATCH, DELETE e membros em gestão inexistente ou excluída → 404 "Gestão não encontrada."', async () => {
        const t = await newTerm();
        expect((await board.deleteTerm(t.id)).auditLabel).toBe('Gestão 2024–2027');
        for (const r of [
            await board.updateTerm(t.id, { name: 'Outra' }),
            await board.deleteTerm(t.id),
            await board.addMember(t.id, { userDataId: 'joao',
                section: 'DIRETORIA' }),
            await board.reorderMembers(t.id, { order: [] }),
            await board.updateMember(t.id, 'x', {}),
            await board.removeMember(t.id, 'x'),
        ]) {
            expect(r.error).toBeInstanceOf(BoardTermNotFoundError);
            expect(r.error?.message).toBe('Gestão não encontrada.');
        }
    });

    it('excluir a gestão leva os membros', async () => {
        const t = await newTerm();
        await addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA' });
        await board.deleteTerm(t.id);
        expect(repo.members.every(m => m.isDeleted)).toBe(true);
        expect(await board.listTerms()).toEqual([]);
    });

    it('a lista traz status e mandateEnded de cada gestão', async () => {
        const old = await newTerm({ name: 'Antiga',
            startDate: '2018-01-01',
            endDate: '2020-12-31',
            isPublished: true });
        const now = await newTerm({ name: 'Atual',
            startDate: '2021-01-01',
            endDate: '2025-12-31',
            isPublished: true });
        const next = await newTerm({ name: 'Próxima',
            startDate: '2026-12-18',
            endDate: '2030-12-31',
            isPublished: true });
        const draft = await newTerm({ name: 'Rascunho' });
        const byId = new Map((await board.listTerms()).map(t => [t.id, t]));
        expect(byId.get(old.id)).toMatchObject({ status: 'PAST',
            mandateEnded: true });
        expect(byId.get(now.id)).toMatchObject({ status: 'CURRENT',
            mandateEnded: true });
        expect(byId.get(next.id)).toMatchObject({ status: 'UPCOMING',
            mandateEnded: false });
        expect(byId.get(draft.id)?.status).toBe('DRAFT');

        // No dia da posse, a próxima entra sozinha.
        today = '2026-12-18';
        const after = new Map((await board.listTerms()).map(t => [t.id, t.status]));
        expect(after.get(next.id)).toBe('CURRENT');
        expect(after.get(now.id)).toBe('PAST');
    });
});

describe('membros', () => {
    it('pôr: entra no fim, cargo normalizado, "" vira null, rótulo da auditoria', async () => {
        const t = await newTerm();
        const a = await board.addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA',
            position: '  Presidente ',
            showPhoto: true });
        expect(a.member).toMatchObject({ userDataId: 'joao',
            section: 'DIRETORIA',
            position: 'Presidente',
            isSubstitute: false,
            showPhoto: true,
            order: 0,
            person: { id: 'joao',
                name: 'JOAO DA SILVA',
                avatar: 'https://x/joao.jpg' } });
        expect(a.auditLabel).toBe('JOAO DA SILVA — Presidente (Gestão 2024–2027)');
        const b = await board.addMember(t.id, { userDataId: 'maria',
            section: 'DIRETORIA',
            position: '   ',
            isSubstitute: true });
        expect(b.member).toMatchObject({ position: null,
            isSubstitute: true,
            order: 1 });
        expect(b.auditLabel).toBe('MARIA SOUZA — Suplente (Gestão 2024–2027)');
    });

    it('cargo de até 80 letras', async () => {
        const t = await newTerm();
        expect400(await board.addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA',
            position: 'x'.repeat(81) }), BOARD_MESSAGES.position);
        expect((await board.addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA',
            position: 'x'.repeat(80) })).error).toBeUndefined();
    });

    it('grupo fora da lista → 400', async () => {
        const t = await newTerm();
        expect400(await board.addMember(t.id, { userDataId: 'joao',
            section: 'SUPLENTES' }), 'Valor não aceito em "section".');
    });

    it('pessoa inexistente → 404 do cadastro', async () => {
        const t = await newTerm();
        const r = await board.addMember(t.id, { userDataId: 'ninguem',
            section: 'DIRETORIA' });
        expect(r.error).toBeInstanceOf(UserDataNotFoundError);
    });

    it('mesma pessoa no mesmo grupo → 409; em outro grupo → ok', async () => {
        const t = await newTerm();
        await addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA' });
        const dup = await board.addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA' });
        expect(dup.error).toBeInstanceOf(BoardMemberAlreadyExistsError);
        expect(dup.error?.message).toBe('Esta pessoa já está neste grupo da gestão.');
        expect((await board.addMember(t.id, { userDataId: 'joao',
            section: 'DELEGADOS' })).error).toBeUndefined();
    });

    it('o índice parcial pegou (dois pedidos ao mesmo tempo) → o mesmo 409', async () => {
        const t = await newTerm();
        repo.raceOnNextWrite = true;
        const r = await board.addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA' });
        expect(r.error).toBeInstanceOf(BoardMemberAlreadyExistsError);
    });

    it('até 80 membros ativos', async () => {
        const t = await newTerm();
        for (let i = 0; i < 80; i++) {
            repo.members.push({ id: `m${i}`,
                termId: t.id,
                userDataId: 'maria',
                section: 'DELEGADOS',
                position: null,
                isSubstitute: false,
                showPhoto: false,
                order: i,
                createdAt: new Date(),
                isDeleted: false });
        }
        expect400(await board.addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA' }), BOARD_MESSAGES.tooMany);
    });

    it('editar: muda só o que vier, troca de grupo vai para o fim, 409 no grupo ocupado', async () => {
        const t = await newTerm();
        const joaoDir = await addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA',
            position: 'Presidente' });
        await addMember(t.id, { userDataId: 'joao',
            section: 'DELEGADOS' });
        await addMember(t.id, { userDataId: 'maria',
            section: 'CONSELHO_FISCAL' });

        const same = await board.updateMember(t.id, joaoDir.id, {});
        expect(same.member).toMatchObject({ position: 'Presidente',
            order: 0 });

        const busy = await board.updateMember(t.id, joaoDir.id, { section: 'DELEGADOS' });
        expect(busy.error).toBeInstanceOf(BoardMemberAlreadyExistsError);

        const moved = await board.updateMember(t.id, joaoDir.id, { section: 'CONSELHO_FISCAL',
            position: '' });
        expect(moved.member).toMatchObject({ section: 'CONSELHO_FISCAL',
            position: null,
            order: 3 });
        expect(moved.auditLabel).toBe('JOAO DA SILVA — Sem cargo (Gestão 2024–2027)');

        const kept = await board.updateMember(t.id, joaoDir.id, { section: 'CONSELHO_FISCAL',
            showPhoto: true });
        expect(kept.member).toMatchObject({ order: 3,
            showPhoto: true });
    });

    it('membro de outra gestão, excluído ou inexistente → 404 "Membro não encontrado."', async () => {
        const a = await newTerm({ name: 'Gestão A' });
        const b = await newTerm({ name: 'Gestão B' });
        const m = await addMember(a.id, { userDataId: 'joao',
            section: 'DIRETORIA' });
        for (const r of [
            await board.updateMember(b.id, m.id, { position: 'X' }),
            await board.removeMember(b.id, m.id),
            await board.updateMember(a.id, randomUUID(), {}),
        ]) {
            expect(r.error).toBeInstanceOf(BoardMemberNotFoundError);
            expect(r.error?.message).toBe('Membro não encontrado.');
        }
        expect((await board.removeMember(a.id, m.id)).auditLabel).toBe('JOAO DA SILVA — Sem cargo (Gestão A)');
        expect((await board.removeMember(a.id, m.id)).error).toBeInstanceOf(BoardMemberNotFoundError);
    });

    it('reorder: todos os ativos, uma vez cada', async () => {
        const t = await newTerm();
        const a = await addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA' });
        const b = await addMember(t.id, { userDataId: 'maria',
            section: 'DIRETORIA' });
        expect400(await board.reorderMembers(t.id, { order: [a.id] }), BOARD_MESSAGES.order);
        expect400(await board.reorderMembers(t.id, { order: [a.id, a.id] }), BOARD_MESSAGES.order);
        expect400(await board.reorderMembers(t.id, { order: [a.id, randomUUID()] }), BOARD_MESSAGES.order);
        expect400(await board.reorderMembers(t.id, { order: [a.id, b.id, randomUUID()] }), BOARD_MESSAGES.order);
        const ok = await board.reorderMembers(t.id, { order: [b.id, a.id] });
        expect(ok.auditLabel).toBe('Gestão 2024–2027');
        expect((await board.listTerms())[0].members.map(m => m.person.name)).toEqual(['MARIA SOUZA', 'JOAO DA SILVA']);
    });
});

describe('GET /board pelo use case', () => {
    it('rascunho não aparece; publicar aparece; gestão futura entra no dia', async () => {
        const t = await newTerm();
        await addMember(t.id, { userDataId: 'joao',
            section: 'DIRETORIA',
            position: 'Presidente',
            showPhoto: true });
        expect(await board.publicBoard()).toEqual({ term: null,
            groups: [] });

        await board.updateTerm(t.id, { isPublished: true });
        expect(await board.publicBoard()).toEqual({
            term: { name: 'Gestão 2024–2027',
                startDate: '2024-01-01',
                endDate: '2027-12-31' },
            groups: [{ section: 'DIRETORIA',
                label: 'Diretoria executiva',
                members: [{ name: 'JOAO DA SILVA',
                    position: 'Presidente',
                    isSubstitute: false,
                    photo: 'https://x/joao.jpg' }] }],
        });

        const next = await newTerm({ name: 'Gestão 2027–2030',
            startDate: '2026-12-18',
            endDate: '2030-12-31',
            isPublished: true });
        expect((await board.publicBoard()).term?.name).toBe('Gestão 2024–2027');
        today = '2026-12-18';
        const onTheDay = await board.publicBoard();
        expect(onTheDay.term?.name).toBe(next.name);
        expect(onTheDay.groups).toEqual([]);
    });
});
