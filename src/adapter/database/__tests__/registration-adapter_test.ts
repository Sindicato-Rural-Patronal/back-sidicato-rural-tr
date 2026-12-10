import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRegistrationAdapter } from '../registration-adapter.js';

const prisma = {
    courseUserRegistration: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
    },
};

const adapter = createRegistrationAdapter(prisma as never);

// SR-157: a lista de inscritos do painel filtra por confirmação. Sem filtro, a
// consulta tem de ser exatamente a de antes (a resposta não pode mudar).
describe('RegistrationAdapter — inscritos do curso', () => {
    beforeEach(() => vi.clearAllMocks());

    const whereOfFind = () => prisma.courseUserRegistration.findMany.mock.calls[0][0].where;
    const whereOfCount = () => prisma.courseUserRegistration.count.mock.calls[0][0].where;

    it('sem filtro: só as ativas do curso, com a ordem e a página de sempre', async () => {
        await adapter.findByCourseId('c1', 20, 10);
        await adapter.countByCourseId('c1');
        const args = prisma.courseUserRegistration.findMany.mock.calls[0][0];
        expect(args.where).toStrictEqual({ courseId: 'c1',
isDeleted: false });
        expect(args.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
        expect(args).toMatchObject({ skip: 20,
take: 10 });
        expect(whereOfCount()).toStrictEqual({ courseId: 'c1',
isDeleted: false });
    });

    it('filtro vazio vale como sem filtro', async () => {
        await adapter.findByCourseId('c1', 0, 20, {});
        await adapter.countByCourseId('c1', {});
        expect(whereOfFind()).toStrictEqual({ courseId: 'c1',
isDeleted: false });
        expect(whereOfCount()).toStrictEqual({ courseId: 'c1',
isDeleted: false });
    });

    it.each([true, false])('confirmed=%s: o mesmo filtro na página e na contagem, sem trazer as canceladas', async confirmed => {
        await adapter.findByCourseId('c1', 0, 20, { confirmed });
        await adapter.countByCourseId('c1', { confirmed });
        const expected = { courseId: 'c1',
isDeleted: false,
confirmed };
        expect(whereOfFind()).toStrictEqual(expected);
        expect(whereOfCount()).toStrictEqual(expected);
    });
});
