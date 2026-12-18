import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import {
    DUPLICATE_MEMBER,
    type BoardMemberRow,
    type BoardRepository,
    type BoardTermRow,
} from '../../ports/external/board-repository.js';
import { uniqueViolationTarget } from '../../lib/prisma-errors.js';
import { semRegistro } from './prisma-errors.js';

// Diretoria no site (decisão 009). Exclusão é lógica nas duas tabelas, como no
// resto do sistema. A pessoa entra uma vez só em cada grupo da gestão: o índice
// parcial abaixo (da migration 20261217120000_board_terms) segura dois pedidos
// ao mesmo tempo, e aqui ele vira DUPLICATE_MEMBER (o use case responde o 409).

export const BOARD_MEMBER_UNIQUE_INDEX = 'BoardMember_term_section_person_active_key';

/** Membro que conta: não excluído e com a pessoa não excluída. */
const ACTIVE_MEMBER = { isDeleted: false,
    userData: { isDeleted: false } } satisfies Prisma.BoardMemberWhereInput;

const TERM_SELECT = {
    id: true,
    name: true,
    startDate: true,
    endDate: true,
    isPublished: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.BoardTermSelect;

const MEMBER_SELECT = {
    id: true,
    termId: true,
    userDataId: true,
    section: true,
    position: true,
    isSubstitute: true,
    showPhoto: true,
    order: true,
    createdAt: true,
    userData: { select: { id: true,
        name: true,
        avatar: true } },
} satisfies Prisma.BoardMemberSelect;

const MEMBER_ORDER = [{ order: 'asc' }, { createdAt: 'asc' }] satisfies Prisma.BoardMemberOrderByWithRelationInput[];
const TERM_ORDER = [{ startDate: 'desc' }, { createdAt: 'desc' }] satisfies Prisma.BoardTermOrderByWithRelationInput[];

type MemberRecord = Prisma.BoardMemberGetPayload<{ select: typeof MEMBER_SELECT }>;

function toMember({ userData, ...m }: MemberRecord): BoardMemberRow {
    return { ...m,
        person: userData };
}

/** O P2002 é o do índice "mesma pessoa no mesmo grupo da gestão"? */
export function isDuplicateMember(error: unknown): boolean {
    return uniqueViolationTarget(error).includes(BOARD_MEMBER_UNIQUE_INDEX);
}

export function createBoardAdapter(prisma: PrismaClient): BoardRepository {
    const deleted = () => ({ isDeleted: true,
        deletedAt: new Date() });

    return {
        listTerms(): Promise<BoardTermRow[]> {
            return prisma.boardTerm.findMany({ where: { isDeleted: false },
                select: TERM_SELECT,
                orderBy: TERM_ORDER });
        },

        async listTermsWithMembers() {
            const terms = await prisma.boardTerm.findMany({
                where: { isDeleted: false },
                select: { ...TERM_SELECT,
                    members: { where: ACTIVE_MEMBER,
                        select: MEMBER_SELECT,
                        orderBy: MEMBER_ORDER } },
                orderBy: TERM_ORDER,
            });
            return terms.map(({ members, ...term }) => ({ ...term,
                members: members.map(toMember) }));
        },

        findTerm(id) {
            return prisma.boardTerm.findFirst({ where: { id,
                isDeleted: false },
            select: TERM_SELECT });
        },

        async listMembers(termId) {
            const members = await prisma.boardMember.findMany({
                where: { termId,
                    ...ACTIVE_MEMBER },
                select: MEMBER_SELECT,
                orderBy: MEMBER_ORDER,
            });
            return members.map(toMember);
        },

        createTerm(data) {
            return prisma.boardTerm.create({ data,
                select: TERM_SELECT });
        },

        async updateTerm(id, data) {
            try {
                return await prisma.boardTerm.update({ where: { id,
                    isDeleted: false },
                data,
                select: TERM_SELECT });
            } catch (e) {
                return semRegistro(e, null);
            }
        },

        // A gestão e os membros dela saem juntos (regra 2 do soft-delete).
        softDeleteTerm(id) {
            return prisma.$transaction(async tx => {
                const mark = deleted();
                const r = await tx.boardTerm.updateMany({ where: { id,
                    isDeleted: false },
                data: mark });
                if (r.count === 0) return false;
                await tx.boardMember.updateMany({ where: { termId: id,
                    isDeleted: false },
                data: mark });
                return true;
            });
        },

        async findMember(termId, memberId) {
            const m = await prisma.boardMember.findFirst({
                where: { id: memberId,
                    termId,
                    ...ACTIVE_MEMBER },
                select: MEMBER_SELECT,
            });
            return m ? toMember(m) : null;
        },

        async hasMemberInSection(termId, section, userDataId, exceptMemberId) {
            const found = await prisma.boardMember.findFirst({
                where: {
                    termId,
                    section,
                    userDataId,
                    isDeleted: false,
                    ...(exceptMemberId && { id: { not: exceptMemberId } }),
                },
                select: { id: true },
            });
            return !!found;
        },

        countMembers(termId) {
            return prisma.boardMember.count({ where: { termId,
                ...ACTIVE_MEMBER } });
        },

        async nextOrder(termId) {
            const r = await prisma.boardMember.aggregate({ where: { termId,
                ...ACTIVE_MEMBER },
            _max: { order: true } });
            return r._max.order === null ? 0 : r._max.order + 1;
        },

        async createMember(data) {
            try {
                return toMember(await prisma.boardMember.create({ data,
                    select: MEMBER_SELECT }));
            } catch (e) {
                if (isDuplicateMember(e)) return DUPLICATE_MEMBER;
                throw e;
            }
        },

        async updateMember(id, data) {
            try {
                return toMember(await prisma.boardMember.update({ where: { id,
                    isDeleted: false },
                data,
                select: MEMBER_SELECT }));
            } catch (e) {
                if (isDuplicateMember(e)) return DUPLICATE_MEMBER;
                return semRegistro(e, null);
            }
        },

        async softDeleteMember(id) {
            const r = await prisma.boardMember.updateMany({ where: { id,
                isDeleted: false },
            data: deleted() });
            return r.count > 0;
        },

        async reorderMembers(termId, ids) {
            await prisma.$transaction(ids.map((id, order) =>
                prisma.boardMember.updateMany({ where: { id,
                    termId,
                    isDeleted: false },
                data: { order } })));
        },
    };
}
