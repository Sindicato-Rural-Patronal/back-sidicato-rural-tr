import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ListCourseRegistrationsUseCase } from '../list-course-registrations.js';
import { ValidationError } from '../../errors/validation.js';
import type { RegistrationRepository } from '../../ports/external/registration-repository.js';

const mockRegistrationRepo = {
    create: vi.fn(),
    findById: vi.fn(),
    findByCourseId: vi.fn(),
    countByCourseId: vi.fn().mockResolvedValue(0),
    findByUserDataAndCourse: vi.fn(),
    delete: vi.fn(),
} as unknown as RegistrationRepository;

describe('ListCourseRegistrationsUseCase', () => {
    beforeEach(() => vi.clearAllMocks());

    describe('listagem de inscrições', () => {
        it('retorna inscrições do curso', async () => {
            const fakeRegs = [{ id: 'reg-001',
userData: { name: 'João' } }];
            vi.mocked(mockRegistrationRepo.findByCourseId).mockResolvedValue(fakeRegs as any);
            const uc = new ListCourseRegistrationsUseCase(mockRegistrationRepo);
            const result = await uc.execute('course-001');
            expect(result.error).toBeUndefined();
            expect(result.data).toHaveLength(1);
        });

        it('retorna lista vazia se não há inscrições', async () => {
            vi.mocked(mockRegistrationRepo.findByCourseId).mockResolvedValue([]);
            const uc = new ListCourseRegistrationsUseCase(mockRegistrationRepo);
            const result = await uc.execute('course-001');
            expect(result.data).toHaveLength(0);
        });
    });

    // SR-157: só as confirmadas ou só as a confirmar.
    describe('filtro confirmed', () => {
        const uc = new ListCourseRegistrationsUseCase(mockRegistrationRepo);

        it('sem filtro: pede ao repositório as inscrições todas, como antes', async () => {
            vi.mocked(mockRegistrationRepo.findByCourseId).mockResolvedValue([]);
            vi.mocked(mockRegistrationRepo.countByCourseId).mockResolvedValue(3);

            for (const query of [undefined, {}, { confirmed: undefined }, { confirmed: '' }]) {
                vi.clearAllMocks();
                const result = await uc.execute('course-001', 1, 20, query);
                expect(mockRegistrationRepo.findByCourseId).toHaveBeenCalledWith('course-001', 0, 20, {});
                expect(mockRegistrationRepo.countByCourseId).toHaveBeenCalledWith('course-001', {});
                const [, , , filters] = vi.mocked(mockRegistrationRepo.findByCourseId).mock.calls[0];
                expect(filters).not.toHaveProperty('confirmed');
                expect(result.error).toBeUndefined();
            }
        });

        it('confirmed=true: só as confirmadas, na lista e na contagem', async () => {
            const fakeRegs = [{ id: 'reg-001',
confirmed: true }];
            vi.mocked(mockRegistrationRepo.findByCourseId).mockResolvedValue(fakeRegs as any);
            vi.mocked(mockRegistrationRepo.countByCourseId).mockResolvedValue(1);

            const result = await uc.execute('course-001', 1, 20, { confirmed: 'true' });

            expect(mockRegistrationRepo.findByCourseId).toHaveBeenCalledWith('course-001', 0, 20, { confirmed: true });
            expect(mockRegistrationRepo.countByCourseId).toHaveBeenCalledWith('course-001', { confirmed: true });
            expect(result.data).toEqual(fakeRegs);
            expect(result.total).toBe(1);
        });

        it('confirmed=false: só as a confirmar, na lista e na contagem', async () => {
            const fakeRegs = [{ id: 'reg-002',
confirmed: false }];
            vi.mocked(mockRegistrationRepo.findByCourseId).mockResolvedValue(fakeRegs as any);
            vi.mocked(mockRegistrationRepo.countByCourseId).mockResolvedValue(1);

            const result = await uc.execute('course-001', 1, 20, { confirmed: 'false' });

            expect(mockRegistrationRepo.findByCourseId).toHaveBeenCalledWith('course-001', 0, 20, { confirmed: false });
            expect(mockRegistrationRepo.countByCourseId).toHaveBeenCalledWith('course-001', { confirmed: false });
            expect(result.data).toEqual(fakeRegs);
        });

        it('total e páginas saem da contagem filtrada, e o skip da página pedida', async () => {
            vi.mocked(mockRegistrationRepo.findByCourseId).mockResolvedValue([]);
            vi.mocked(mockRegistrationRepo.countByCourseId).mockResolvedValue(45);

            const result = await uc.execute('course-001', 2, 20, { confirmed: 'false' });

            expect(mockRegistrationRepo.findByCourseId).toHaveBeenCalledWith('course-001', 20, 20, { confirmed: false });
            expect(result).toMatchObject({ total: 45,
page: 2,
limit: 20,
totalPages: 3 });
        });

        it('valor inválido: ValidationError "Parâmetro inválido: confirmed", sem consultar o banco', async () => {
            for (const confirmed of ['talvez', 'TRUE', '1', 'sim']) {
                const err = await uc.execute('course-001', 1, 20, { confirmed }).catch(e => e);
                expect(err).toBeInstanceOf(ValidationError);
                expect(err.message).toBe('Parâmetro inválido: confirmed');
            }
            expect(mockRegistrationRepo.findByCourseId).not.toHaveBeenCalled();
            expect(mockRegistrationRepo.countByCourseId).not.toHaveBeenCalled();
        });
    });
});
