import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GetCourseDetailUseCase } from '../get-course-detail.js';
import type { CourseRepository } from '../../ports/external/course-repository.js';

const mockCourseRepo = {
    create: vi.fn(),
    findById: vi.fn(),
    findAll: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    findRoomConflict: vi.fn(),
    addPhoto: vi.fn(),
    deletePhoto: vi.fn(),
} as unknown as CourseRepository;

const fakeCourse = {
    id: 'course-001',
    name: 'Curso de NR-10',
    description: 'Segurança elétrica',
    status: 'PUBLIC',
    price: 100,
    workloadHours: 40,
    bannerUrl: null,
    minStudents: 5,
    preEnrolled: 0,
    waitlist: 0,
    startTime: new Date('2026-07-01T08:00:00Z'),
    endTime: new Date('2026-07-01T12:00:00Z'),
    registrationDeadline: null,
    observations: null,
    eventNumber: null,
    room: { name: 'Sala A',
maxCapacity: 30 },
    photos: [],
    _count: { courseUserRegistration: 10 },
    instructors: [{ userData: { name: 'Prof. João' } }],
};

describe('GetCourseDetailUseCase', () => {
    beforeEach(() => vi.clearAllMocks());

    describe('busca de curso', () => {
        it('falha se curso não existir', async () => {
            vi.mocked(mockCourseRepo.findById).mockResolvedValue(null);
            const uc = new GetCourseDetailUseCase(mockCourseRepo);
            const result = await uc.execute('course-inexistente');
            expect(result.error).toBeDefined();
            expect(result.error?.message).toBe('Course not found');
        });
    });

    describe('mapeamento para frontend', () => {
        it('mapeia campos corretamente ao encontrar curso', async () => {
            vi.mocked(mockCourseRepo.findById).mockResolvedValue(fakeCourse as any);
            const uc = new GetCourseDetailUseCase(mockCourseRepo);
            const result = await uc.execute('course-001');
            expect(result.error).toBeUndefined();
            expect(result.course?.title).toBe('Curso de NR-10');
            expect(result.course?.location).toBe('Sala A');
            expect(result.course?.maxStudents).toBe(30);
            expect(result.course?.enrolled).toBe(10);
            expect(result.course?.registrationDeadline).toBeNull();
            expect(result.course?.registrationDeadlineTime).toBeNull();
        });

        it('separa dia e hora do prazo (00:00 = sem hora)', async () => {
            const uc = new GetCourseDetailUseCase(mockCourseRepo);
            vi.mocked(mockCourseRepo.findById).mockResolvedValue({
                ...fakeCourse,
                registrationDeadline: new Date('2026-06-30T18:00:00.000Z'),
            } as any);
            let result = await uc.execute('course-001');
            expect(result.course?.registrationDeadline).toBe('2026-06-30');
            expect(result.course?.registrationDeadlineTime).toBe('18:00');

            vi.mocked(mockCourseRepo.findById).mockResolvedValue({
                ...fakeCourse,
                registrationDeadline: new Date('2026-06-30T00:00:00.000Z'),
            } as any);
            result = await uc.execute('course-001');
            expect(result.course?.registrationDeadline).toBe('2026-06-30');
            expect(result.course?.registrationDeadlineTime).toBeNull();
        });

        it('retorna instructor vazio se curso não tiver instrutor', async () => {
            const noInstructor = { ...fakeCourse,
instructors: [] };
            vi.mocked(mockCourseRepo.findById).mockResolvedValue(noInstructor as any);
            const uc = new GetCourseDetailUseCase(mockCourseRepo);
            const result = await uc.execute('course-001');
            expect(result.course?.instructorName).toBe('');
        });

        it('mapeia galeria de fotos corretamente', async () => {
            const withPhoto = {
                ...fakeCourse,
                photos: [{ id: 'p1',
url: 'http://img.com/1.jpg',
caption: 'Foto 1' }],
            };
            vi.mocked(mockCourseRepo.findById).mockResolvedValue(withPhoto as any);
            const uc = new GetCourseDetailUseCase(mockCourseRepo);
            const result = await uc.execute('course-001');
            expect(result.course?.photoGallery).toHaveLength(1);
            expect(result.course?.photoGallery[0].caption).toBe('Foto 1');
        });

        it('usa string vazia como caption quando foto não tem legenda', async () => {
            const withPhoto = {
                ...fakeCourse,
                photos: [{ id: 'p2',
url: 'http://img.com/2.jpg',
caption: null }],
            };
            vi.mocked(mockCourseRepo.findById).mockResolvedValue(withPhoto as any);
            const uc = new GetCourseDetailUseCase(mockCourseRepo);
            const result = await uc.execute('course-001');
            expect(result.course?.photoGallery[0].caption).toBe('');
        });
    });
});

describe('programação no detalhe (decisão 008, item 6.3)', () => {
    const room = { id: 'sala-a',
        name: 'Sala A' };
    const sitio = { id: 'lugar-1',
        name: 'Sítio São João',
        description: 'Estrada da Lagoa, km 4' };
    const session = (id: string, a: string, b: string, where: 'sala' | 'sitio' = 'sala') => ({
        id,
        startTime: new Date(`${a}:00.000Z`),
        endTime: new Date(`${b}:00.000Z`),
        roomId: where === 'sala' ? room.id : null,
        room: where === 'sala' ? room : null,
        externalPlace: where === 'sitio' ? sitio : null,
    });
    const detail = async (over: Record<string, unknown>) => {
        vi.mocked(mockCourseRepo.findById).mockResolvedValue({ ...fakeCourse,
            roomId: room.id,
            seats: null,
            ...over } as any);
        return (await new GetCourseDetailUseCase(mockCourseRepo).execute('course-001')).course!;
    };

    it('curso convertido: DAILY, a sala de sempre, as vagas da sala e seats null', async () => {
        const c = await detail({ sessions: [
            session('s1', '2026-07-01T08:00', '2026-07-01T12:00'),
            session('s2', '2026-07-02T08:00', '2026-07-02T12:00'),
        ] });
        expect(c.scheduleKind).toBe('DAILY');
        expect(c.scheduleHours).toBe(8);
        expect(c.location).toBe('Sala A');
        expect(c.roomId).toBe('sala-a');
        expect(c.seats).toBeNull();
        expect(c.maxStudents).toBe(30);
        expect(c.schedule[0]).toEqual({ id: 's1',
            startTime: '2026-07-01T08:00:00.000Z',
            endTime: '2026-07-01T12:00:00.000Z',
            place: { kind: 'ROOM',
                id: 'sala-a',
                name: 'Sala A',
                description: null } });
    });

    it('sala e sítio: BY_DAY e "Vários locais"; a descrição do sítio vem no horário', async () => {
        const c = await detail({ seats: 12,
            sessions: [
                session('s1', '2026-07-01T08:00', '2026-07-01T12:00'),
                session('s2', '2026-07-02T08:00', '2026-07-02T17:30', 'sitio'),
            ] });
        expect(c.scheduleKind).toBe('BY_DAY');
        expect(c.scheduleHours).toBe(13.5);
        expect(c.location).toBe('Vários locais');
        expect(c.maxStudents).toBe(12);
        expect(c.seats).toBe(12);
        expect(c.schedule[1].place).toEqual({ kind: 'EXTERNAL',
            ...sitio });
    });

    it('todo no sítio: o nome do lugar, sem sala principal', async () => {
        const c = await detail({ roomId: null,
            room: null,
            seats: 15,
            sessions: [session('s1', '2026-07-01T08:00', '2026-07-01T12:00', 'sitio')] });
        expect(c.location).toBe('Sítio São João');
        expect(c.roomId).toBeNull();
        expect(c.maxStudents).toBe(15);
    });

    it('sem horário (dado antigo inválido): a sala principal e DAILY', async () => {
        const c = await detail({ sessions: [] });
        expect(c.location).toBe('Sala A');
        expect(c.scheduleKind).toBe('DAILY');
        expect(c.schedule).toEqual([]);
    });
});
