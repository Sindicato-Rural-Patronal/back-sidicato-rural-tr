import { z } from 'zod';
import {
    DUPLICATE_MEMBER,
    type BoardMemberChanges,
    type BoardMemberRow,
    type BoardRepository,
    type BoardTermRow,
} from '../ports/external/board-repository.js';
import type { UserDataRepository } from '../ports/external/user-data-repository.js';
import { BOARD_SECTIONS } from '../lib/board-sections.js';
import {
    currentTerm,
    mandateEnded,
    memberAuditLabel,
    publicBoard,
    pureDay,
    termStatus,
    type BoardTermStatus,
    type PublicBoard,
} from '../lib/board.js';
import { todayWallDay } from '../lib/brasilia-time.js';
import { ValidationError } from '../errors/validation.js';
import { BoardMemberNotFoundError, BoardTermNotFoundError, UserDataNotFoundError } from '../errors/not-found.js';
import { BoardMemberAlreadyExistsError } from '../errors/conflict.js';

// Diretoria no site (decisão 009): as gestões (mandatos) e os membros de cada
// uma, configurados no painel; o site mostra a gestão atual (`currentTerm`).

type Result<T> = { error?: Error } & T;

export const BOARD_LIMITS = {
    nameMin: 2,
    nameMax: 80,
    positionMax: 80,
    members: 80,
    years: 10,
    minYear: 1900,
    maxYear: 2999,
} as const;

export const BOARD_MESSAGES = {
    name: `Dê um nome à gestão (de ${BOARD_LIMITS.nameMin} a ${BOARD_LIMITS.nameMax} letras).`,
    date: `Data inválida: use AAAA-MM-DD, com ano entre ${BOARD_LIMITS.minYear} e ${BOARD_LIMITS.maxYear}.`,
    endBeforeStart: 'O fim do mandato precisa ser no mesmo dia do início ou depois.',
    tooLong: `O mandato passa de ${BOARD_LIMITS.years} anos. Confira as datas.`,
    position: `O cargo pode ter até ${BOARD_LIMITS.positionMax} letras.`,
    tooMany: `A gestão aceita até ${BOARD_LIMITS.members} membros.`,
    order: 'A ordem precisa conter todos os membros da gestão, uma vez cada.',
    person: 'Escolha a pessoa.',
    section: 'Valor não aceito em "section".',
} as const;

// Caractere de controle (quebra de linha, tab, \u0000) vira espaço.
 
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** Espaços das pontas tirados e os do meio juntados (o nome da gestão e o cargo). */
export function normalizeBoardText(value: string): string {
    return value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
}

const PURE_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "AAAA-MM-DD" de um dia que existe, ano de 1900 a 2999 → a data pura (T00:00:00.000Z); senão null. */
export function parsePureDate(value: unknown): Date | null {
    if (typeof value !== 'string') return null;
    const m = PURE_DATE.exec(value.trim());
    if (!m) return null;
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (year < BOARD_LIMITS.minYear || year > BOARD_LIMITS.maxYear) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date;
}

/** O mesmo dia, `years` anos depois (29/02 vira 01/03 no ano que não é bissexto). */
function addYears(d: Date, years: number): Date {
    return new Date(Date.UTC(d.getUTCFullYear() + years, d.getUTCMonth(), d.getUTCDate()));
}

/** A conferência das duas datas juntas; null = ok. */
export function checkMandate(start: Date, end: Date): string | null {
    if (end.getTime() < start.getTime()) return BOARD_MESSAGES.endBeforeStart;
    if (end.getTime() > addYears(start, BOARD_LIMITS.years).getTime()) return BOARD_MESSAGES.tooLong;
    return null;
}

const nameField = z.preprocess(
    v => (typeof v === 'string' ? normalizeBoardText(v) : v),
    z.string({ error: BOARD_MESSAGES.name })
        .min(BOARD_LIMITS.nameMin, BOARD_MESSAGES.name)
        .max(BOARD_LIMITS.nameMax, BOARD_MESSAGES.name),
);

const dateField = z.unknown().transform((v, ctx) => {
    const date = parsePureDate(v);
    if (!date) {
        ctx.addIssue({ code: 'custom',
            message: BOARD_MESSAGES.date });
        return z.NEVER;
    }
    return date;
});

// "" e só espaços viram null; null limpa o cargo.
const positionField = z.preprocess(
    v => (typeof v === 'string' ? normalizeBoardText(v) || null : v),
    z.string({ error: BOARD_MESSAGES.position }).max(BOARD_LIMITS.positionMax, BOARD_MESSAGES.position).nullable(),
);

const sectionField = z.enum(BOARD_SECTIONS, { error: BOARD_MESSAGES.section });
const flag = z.boolean().optional();

const termCreateSchema = z.object({
    name: nameField,
    startDate: dateField,
    endDate: dateField,
    isPublished: flag,
});

const termUpdateSchema = z.object({
    name: nameField.optional(),
    startDate: dateField.optional(),
    endDate: dateField.optional(),
    isPublished: flag,
});

const memberCreateSchema = z.object({
    userDataId: z.string({ error: BOARD_MESSAGES.person }).trim().min(1, BOARD_MESSAGES.person),
    section: sectionField,
    position: positionField.optional(),
    isSubstitute: flag,
    showPhoto: flag,
});

const memberUpdateSchema = z.object({
    section: sectionField.optional(),
    position: positionField.optional(),
    isSubstitute: flag,
    showPhoto: flag,
});

const reorderSchema = z.object({ order: z.array(z.string(), { error: BOARD_MESSAGES.order }) });

const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? 'Dados inválidos.';

/** Só os campos que vieram no corpo (o PATCH muda só o que vier). */
function definedOnly<T extends object>(data: T): Partial<T> {
    return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** Membro como o painel recebe (um item de `members`, e a resposta das rotas de membro). */
export type AdminBoardMember = {
    id: string;
    userDataId: string;
    section: string;
    position: string | null;
    isSubstitute: boolean;
    showPhoto: boolean;
    order: number;
    person: {
        id: string;
        name: string;
        avatar: string | null;
    };
};

/** Gestão como o painel recebe. */
export type AdminBoardTerm = {
    id: string;
    name: string;
    startDate: string;
    endDate: string;
    isPublished: boolean;
    status: BoardTermStatus;
    mandateEnded: boolean;
    members: AdminBoardMember[];
    createdAt: Date;
    updatedAt: Date;
};

export function adminMember(m: BoardMemberRow): AdminBoardMember {
    return {
        id: m.id,
        userDataId: m.userDataId,
        section: m.section,
        position: m.position,
        isSubstitute: m.isSubstitute,
        showPhoto: m.showPhoto,
        order: m.order,
        person: { id: m.person.id,
            name: m.person.name,
            avatar: m.person.avatar },
    };
}

export class BoardUseCase {
    constructor(
        private readonly repo: BoardRepository,
        private readonly people: Pick<UserDataRepository, 'findById'>,
        /** O dia de hoje em Brasília, "AAAA-MM-DD" (trocado nos testes). */
        private readonly today: () => string = () => todayWallDay(),
    ) {}

    /** GET /board: a gestão atual com os membros, no formato do site. */
    async publicBoard(): Promise<PublicBoard> {
        const term = currentTerm(await this.repo.listTerms(), this.today());
        if (!term) return publicBoard(null, []);
        return publicBoard(term, await this.repo.listMembers(term.id));
    }

    /** GET /admin/board-terms: todas, do início mais recente para o mais antigo, com os membros. */
    async listTerms(): Promise<AdminBoardTerm[]> {
        const terms = await this.repo.listTermsWithMembers();
        const today = this.today();
        const current = currentTerm(terms, today);
        return terms.map(t => this.adminTerm(t, t.members, current, today));
    }

    async createTerm(input: unknown): Promise<Result<{
        term?: AdminBoardTerm;
        auditLabel?: string;
    }>> {
        const parsed = termCreateSchema.safeParse(input ?? {});
        if (!parsed.success) return { error: new ValidationError(firstIssue(parsed.error)) };
        const { name, startDate, endDate } = parsed.data;
        const mandate = checkMandate(startDate, endDate);
        if (mandate) return { error: new ValidationError(mandate) };
        const created = await this.repo.createTerm({ name,
            startDate,
            endDate,
            isPublished: parsed.data.isPublished ?? false });
        return { term: await this.withStatus(created, []),
            auditLabel: created.name };
    }

    async updateTerm(id: string, input: unknown): Promise<Result<{
        term?: AdminBoardTerm;
        auditLabel?: string;
    }>> {
        const parsed = termUpdateSchema.safeParse(input ?? {});
        if (!parsed.success) return { error: new ValidationError(firstIssue(parsed.error)) };
        const existing = await this.repo.findTerm(id);
        if (!existing) return { error: new BoardTermNotFoundError() };

        const changes = definedOnly(parsed.data);
        if (parsed.data.startDate || parsed.data.endDate) {
            const mandate = checkMandate(parsed.data.startDate ?? existing.startDate, parsed.data.endDate ?? existing.endDate);
            if (mandate) return { error: new ValidationError(mandate) };
        }

        let term = existing;
        if (Object.keys(changes).length > 0) {
            const updated = await this.repo.updateTerm(id, changes);
            if (!updated) return { error: new BoardTermNotFoundError() };
            term = updated;
        }
        return { term: await this.withStatus(term, await this.repo.listMembers(id)),
            auditLabel: term.name };
    }

    async deleteTerm(id: string): Promise<Result<{ auditLabel?: string }>> {
        const existing = await this.repo.findTerm(id);
        if (!existing || !(await this.repo.softDeleteTerm(id))) return { error: new BoardTermNotFoundError() };
        return { auditLabel: existing.name };
    }

    async addMember(termId: string, input: unknown): Promise<Result<{
        member?: AdminBoardMember;
        auditLabel?: string;
    }>> {
        const parsed = memberCreateSchema.safeParse(input ?? {});
        if (!parsed.success) return { error: new ValidationError(firstIssue(parsed.error)) };
        const term = await this.repo.findTerm(termId);
        if (!term) return { error: new BoardTermNotFoundError() };
        const { userDataId, section } = parsed.data;
        if (!(await this.people.findById(userDataId))) return { error: new UserDataNotFoundError() };
        if (await this.repo.hasMemberInSection(termId, section, userDataId)) {
            return { error: new BoardMemberAlreadyExistsError() };
        }
        if ((await this.repo.countMembers(termId)) >= BOARD_LIMITS.members) {
            return { error: new ValidationError(BOARD_MESSAGES.tooMany) };
        }
        // Entra no fim da ordem.
        const created = await this.repo.createMember({
            termId,
            userDataId,
            section,
            position: parsed.data.position ?? null,
            isSubstitute: parsed.data.isSubstitute ?? false,
            showPhoto: parsed.data.showPhoto ?? false,
            order: await this.repo.nextOrder(termId),
        });
        if (created === DUPLICATE_MEMBER) return { error: new BoardMemberAlreadyExistsError() };
        return { member: adminMember(created),
            auditLabel: memberAuditLabel(created.person.name, created, term.name) };
    }

    async updateMember(termId: string, memberId: string, input: unknown): Promise<Result<{
        member?: AdminBoardMember;
        auditLabel?: string;
    }>> {
        const parsed = memberUpdateSchema.safeParse(input ?? {});
        if (!parsed.success) return { error: new ValidationError(firstIssue(parsed.error)) };
        const term = await this.repo.findTerm(termId);
        if (!term) return { error: new BoardTermNotFoundError() };
        const existing = await this.repo.findMember(termId, memberId);
        if (!existing) return { error: new BoardMemberNotFoundError() };

        const changes: BoardMemberChanges = definedOnly(parsed.data);
        if (changes.section !== undefined && changes.section !== existing.section) {
            if (await this.repo.hasMemberInSection(termId, changes.section, existing.userDataId, memberId)) {
                return { error: new BoardMemberAlreadyExistsError() };
            }
            // Trocar o grupo leva o membro para o fim da ordem (o fim do grupo novo).
            changes.order = await this.repo.nextOrder(termId);
        } else {
            delete changes.section;
        }

        let member = existing;
        if (Object.keys(changes).length > 0) {
            const updated = await this.repo.updateMember(memberId, changes);
            if (updated === DUPLICATE_MEMBER) return { error: new BoardMemberAlreadyExistsError() };
            if (!updated) return { error: new BoardMemberNotFoundError() };
            member = updated;
        }
        return { member: adminMember(member),
            auditLabel: memberAuditLabel(member.person.name, member, term.name) };
    }

    async removeMember(termId: string, memberId: string): Promise<Result<{ auditLabel?: string }>> {
        const term = await this.repo.findTerm(termId);
        if (!term) return { error: new BoardTermNotFoundError() };
        const existing = await this.repo.findMember(termId, memberId);
        if (!existing || !(await this.repo.softDeleteMember(memberId))) return { error: new BoardMemberNotFoundError() };
        return { auditLabel: memberAuditLabel(existing.person.name, existing, term.name) };
    }

    /** `order`: todos os membros ativos da gestão, uma vez cada; a posição na lista vira a `order`. */
    async reorderMembers(termId: string, input: unknown): Promise<Result<{ auditLabel?: string }>> {
        const parsed = reorderSchema.safeParse(input ?? {});
        if (!parsed.success) return { error: new ValidationError(firstIssue(parsed.error)) };
        const term = await this.repo.findTerm(termId);
        if (!term) return { error: new BoardTermNotFoundError() };
        const ids = new Set((await this.repo.listMembers(termId)).map(m => m.id));
        const order = parsed.data.order;
        if (order.length !== ids.size || new Set(order).size !== order.length || !order.every(id => ids.has(id))) {
            return { error: new ValidationError(BOARD_MESSAGES.order) };
        }
        await this.repo.reorderMembers(termId, order);
        return { auditLabel: term.name };
    }

    /** A gestão com a situação, calculada contra todas as gestões não excluídas. */
    private async withStatus(term: BoardTermRow, members: BoardMemberRow[]): Promise<AdminBoardTerm> {
        const today = this.today();
        return this.adminTerm(term, members, currentTerm(await this.repo.listTerms(), today), today);
    }

    private adminTerm(term: BoardTermRow, members: BoardMemberRow[], current: { id: string } | null, today: string): AdminBoardTerm {
        return {
            id: term.id,
            name: term.name,
            startDate: pureDay(term.startDate),
            endDate: pureDay(term.endDate),
            isPublished: term.isPublished,
            status: termStatus(term, current, today),
            mandateEnded: mandateEnded(term, today),
            members: members.map(adminMember),
            createdAt: term.createdAt,
            updatedAt: term.updatedAt,
        };
    }
}
