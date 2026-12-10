import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UpdateCourseUseCase } from '../update-course.js';
import { COURSE_END_BEFORE_START } from '../create-course.js';
import type { CourseRepository } from '../../ports/external/course-repository.js';
import type { RoomRepository } from '../../ports/external/room-repository.js';
import type { ExternalPlaceRepository } from '../../ports/external/external-place-repository.js';
import type { RoomOccupant } from '../../ports/external/room-booking-repository.js';
import '../../lib/zod-config.js';
import { ConflictError } from '../../errors/conflict.js';

const ROOM = '123e4567-e89b-12d3-a456-426614174000';
const ROOM2 = '223e4567-e89b-12d3-a456-426614174000';
const SALAS = [
    { id: ROOM,
        name: 'AUDITORIO',
        maxCapacity: 30,
        isDeleted: false },
    { id: ROOM2,
        name: 'SALA 1',
        maxCapacity: 20,
        isDeleted: false },
];

const DIRETORIA: RoomOccupant = {
    kind: 'MEETING',
    id: 'booking-1',
    title: 'Diretoria',
    startTime: new Date('2026-07-02T09:00:00.000Z'),
    endTime: new Date('2026-07-02T10:00:00.000Z'),
};

const courses = {
    saveWithSchedule: vi.fn(),
    findById: vi.fn(),
} as unknown as CourseRepository & Record<'saveWithSchedule' | 'findById', ReturnType<typeof vi.fn>>;

const rooms = {
    findById: vi.fn(),
    findByIds: vi.fn(),
} as unknown as RoomRepository & Record<'findById' | 'findByIds', ReturnType<typeof vi.fn>>;

const places = {
    suggestions: vi.fn(),
    findOrCreate: vi.fn(),
} as unknown as ExternalPlaceRepository & Record<'findOrCreate', ReturnType<typeof vi.fn>>;

const uc = () => new UpdateCourseUseCase(courses, rooms, places);

const session = (id: string, day: string, a = '08:00', b = '12:00', roomId: string | null = ROOM) => ({
    id,
    startTime: new Date(`2026-07-${day}T${a}:00.000Z`),
    endTime: new Date(`2026-07-${day}T${b}:00.000Z`),
    roomId,
    room: roomId ? { id: roomId,
        name: 'AUDITORIO' } : null,
    externalPlace: roomId ? null : { id: 'lugar-1',
        name: 'Sítio São João',
        description: null },
});

/** Curso convertido: 01 a 03/07, 08:00–12:00, no Auditório, vagas da sala. */
const existingCourse = {
    id: 'course-001',
    status: 'PUBLIC',
    roomId: ROOM,
    seats: null,
    room: { name: 'AUDITORIO',
        maxCapacity: 30 },
    startTime: new Date('2026-07-01T08:00:00.000Z'),
    endTime: new Date('2026-07-03T12:00:00.000Z'),
    sessions: [session('s1', '01'), session('s2', '02'), session('s3', '03')],
};

function saving(result: unknown = null, occupants: RoomOccupant[] = []) {
    courses.saveWithSchedule.mockImplementation(async (save: { guard: (m: Map<string, RoomOccupant[]>) => unknown[] }) => {
        if (result) return result;
        const conflicts = save.guard(new Map([[ROOM, occupants], [ROOM2, occupants]]));
        return conflicts.length ? { conflicts } : { result: { id: 'course-001' } };
    });
}
const saved = () => courses.saveWithSchedule.mock.calls.at(-1)![0];

describe('UpdateCourseUseCase', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        courses.findById.mockResolvedValue(existingCourse);
        rooms.findById.mockImplementation(async (id: string) => SALAS.find(r => r.id === id) ?? null);
        rooms.findByIds.mockImplementation(async (ids: string[]) => SALAS.filter(r => ids.includes(r.id)));
        // O lugar já existe, ainda sem descrição.
        places.findOrCreate.mockImplementation(async (name: string) => ({ id: 'lugar-1',
            name,
            description: null,
            created: false }));
        saving();
    });

    it('falha se curso não existir', async () => {
        courses.findById.mockResolvedValue(null);
        const result = await uc().execute({ courseId: 'course-inexistente' });
        expect(result.error?.message).toBe('Course not found');
    });

    it('curso que some no meio da gravação → 404', async () => {
        saving({ notFound: true });
        const result = await uc().execute({ courseId: 'course-001',
            name: 'Novo Nome' });
        expect(result.error?.message).toBe('Course not found');
    });

    describe('sem programação no corpo', () => {
        it('editar o nome não mexe na programação nem nas vagas', async () => {
            const result = await uc().execute({ courseId: 'course-001',
                name: 'Novo Nome' });
            expect(result.error).toBeUndefined();
            const save = saved();
            expect(save.schedule).toBeNull();
            expect(save.data).toEqual(expect.objectContaining({ name: 'Novo Nome' }));
            expect(save.data).not.toHaveProperty('startTime');
            expect(save.data).not.toHaveProperty('seats');
            expect(save.lockSeats).toBe(false);
            expect(save.seatsFloor).toBeUndefined();
            // Sem programação a gravar, nada a conferir.
            expect(save.expectedSessions).toBeUndefined();
        });

        it('curso antigo com datas trocadas continua editável no que não é data', async () => {
            courses.findById.mockResolvedValue({ ...existingCourse,
                endTime: new Date('2026-06-30T12:00:00Z'),
                sessions: [] });
            const result = await uc().execute({ courseId: 'course-001',
                status: 'PRIVATE' });
            expect(result.error).toBeUndefined();
        });

        it('não conclui pela edição um curso que não está em andamento', async () => {
            const result = await uc().execute({ courseId: 'course-001',
                status: 'COMPLETED' });
            expect(result.error?.message).toBe('Só é possível concluir um curso que está em andamento.');
            expect(courses.saveWithSchedule).not.toHaveBeenCalled();
        });

        it('aceita concluir e desfazer a conclusão pela edição', async () => {
            courses.findById.mockResolvedValue({ ...existingCourse,
                status: 'IN_PROGRESS' });
            for (const status of ['COMPLETED', 'IN_PROGRESS'] as const) {
                const result = await uc().execute({ courseId: 'course-001',
                    status });
                expect(result.error).toBeUndefined();
                expect(saved().data).toEqual(expect.objectContaining({ status }));
            }
        });
    });

    describe('corpo antigo (bloco, decisão 008, item 6.2)', () => {
        it('bloco igual ao do curso (o front antigo manda sempre): a programação não muda', async () => {
            const result = await uc().execute({ courseId: 'course-001',
                name: 'Outro',
                roomId: ROOM,
                startTime: '2026-07-01T08:00:00.000Z',
                endTime: '2026-07-03T12:00:00.000Z' });
            expect(result.error).toBeUndefined();
            expect(saved().schedule).toBeNull();
        });

        it('mudou o término num curso DAILY: refaz pelo bloco, mantendo os horários idênticos', async () => {
            const result = await uc().execute({ courseId: 'course-001',
                startTime: '2026-07-01T08:00:00.000Z',
                endTime: '2026-07-04T12:00:00.000Z' });
            expect(result.error).toBeUndefined();
            const { schedule, data } = saved();
            expect(schedule.sessions.map((s: {
 id: string | null;
                changed: boolean; 
}) => [s.id, s.changed])).toEqual([
                ['s1', false], ['s2', false], ['s3', false], [null, true],
            ]);
            expect(schedule.removeIds).toEqual([]);
            // Só o horário novo é conferido.
            expect(schedule.check).toEqual([expect.objectContaining({ index: 3 })]);
            expect(data.endTime).toEqual(new Date('2026-07-04T12:00:00.000Z'));
        });

        it('mudou a hora: os horários antigos saem e os novos entram', async () => {
            await uc().execute({ courseId: 'course-001',
                startTime: '2026-07-01T13:00:00.000Z',
                endTime: '2026-07-02T17:00:00.000Z' });
            const { schedule } = saved();
            expect(schedule.removeIds).toEqual(['s1', 's2', 's3']);
            expect(schedule.sessions).toHaveLength(2);
        });

        it('curso BY_DAY: 409, sem gravar', async () => {
            courses.findById.mockResolvedValue({ ...existingCourse,
                sessions: [session('s1', '01'), session('s2', '02', '13:00', '17:00')] });
            const result = await uc().execute({ courseId: 'course-001',
                endTime: '2026-07-04T17:00:00.000Z' });
            expect(result.error).toBeInstanceOf(ConflictError);
            expect(result.error?.message).toBe('Este curso tem programação por dia. Recarregue a página (Ctrl+F5) para editar a programação.');
            expect(courses.saveWithSchedule).not.toHaveBeenCalled();
        });

        it('nova sala que não existe → "Room not found"', async () => {
            const result = await uc().execute({ courseId: 'course-001',
                roomId: '323e4567-e89b-12d3-a456-426614174000' });
            expect(result.error?.message).toBe('Room not found');
        });

        it.each([
            ['término antes do início', { endTime: '2026-07-01T07:00:00.000Z' }],
            ['início depois do término', { startTime: '2026-07-04T13:00:00.000Z' }],
            ['término igual ao início', { startTime: '2026-07-01T09:00:00.000Z',
                endTime: '2026-07-01T09:00:00.000Z' }],
        ])('recusa %s, contando o valor que já estava gravado', async (_caso, body) => {
            const result = await uc().execute({ courseId: 'course-001',
                ...body });
            expect(result.error?.message).toBe(COURSE_END_BEFORE_START);
            expect(courses.saveWithSchedule).not.toHaveBeenCalled();
        });

        it('conflito na sala nova → 409 com conflicts', async () => {
            saving(null, [DIRETORIA]);
            const result = await uc().execute({ courseId: 'course-001',
                roomId: ROOM2 });
            expect(result.error?.name).toBe('RoomAlreadyBookedError');
            expect(result.error?.message).toBe(
                'No dia 02/07, das 08:00 às 12:00, a sala SALA 1 está ocupada: Reunião "Diretoria" (02/07, 09:00–10:00).',
            );
            expect(result.conflicts).toEqual([expect.objectContaining({ index: 1,
                roomId: ROOM2,
                roomName: 'SALA 1' })]);
        });
    });

    describe('programação (schedule)', () => {
        it('manda ao adapter os horários que o plano leu, para conferir dentro da transação', async () => {
            await uc().execute({ courseId: 'course-001',
                schedule: [{ id: 's1',
                    startTime: '2026-07-01T08:00:00.000Z',
                    endTime: '2026-07-01T12:00:00.000Z',
                    roomId: ROOM }] });
            expect(saved().expectedSessions).toEqual(['01', '02', '03'].map((day, i) => ({ id: `s${i + 1}`,
                startTime: new Date(`2026-07-${day}T08:00:00.000Z`),
                endTime: new Date(`2026-07-${day}T12:00:00.000Z`),
                roomId: ROOM,
                externalPlaceId: null })));
        });

        it('programação mudada em outra tela no meio (duas abas) → 409 para recarregar', async () => {
            saving({ stale: true });
            const result = await uc().execute({ courseId: 'course-001',
                schedule: [{ id: 's1',
                    startTime: '2026-07-01T08:00:00.000Z',
                    endTime: '2026-07-01T12:00:00.000Z',
                    roomId: ROOM }] });
            expect(result.error).toBeInstanceOf(ConflictError);
            expect(result.error?.message).toBe('A programação deste curso foi alterada em outra tela enquanto você editava. '
                + 'Recarregue a página (F5) e confira os horários antes de salvar de novo.');
        });

        it('horário sem mudança não é conferido; o que saiu é excluído', async () => {
            saving(null, [DIRETORIA]);
            const result = await uc().execute({ courseId: 'course-001',
                schedule: [
                    { id: 's1',
                        startTime: '2026-07-01T08:00:00.000Z',
                        endTime: '2026-07-01T12:00:00.000Z',
                        roomId: ROOM },
                    // s2 (com a Diretoria no meio, conflito antigo) não mudou.
                    { id: 's2',
                        startTime: '2026-07-02T08:00:00.000Z',
                        endTime: '2026-07-02T12:00:00.000Z',
                        roomId: ROOM },
                ] });
            expect(result.error).toBeUndefined();
            const { schedule, data } = saved();
            expect(schedule.check).toEqual([]);
            expect(schedule.removeIds).toEqual(['s3']);
            expect(data.endTime).toEqual(new Date('2026-07-02T12:00:00.000Z'));
        });

        it('descrição nova de um lugar que já existe vai para a gravação; vazia não apaga', async () => {
            const sitio = (description: string | null) => ({ roomId: null,
                externalPlace: { name: 'Sítio São João',
                    description } });
            await uc().execute({ courseId: 'course-001',
                schedule: [{ startTime: '2026-07-05T08:00:00.000Z',
                    endTime: '2026-07-05T12:00:00.000Z',
                    ...sitio('Porteira azul') }],
                seats: 10 });
            expect(saved().schedule.placeDescriptions).toEqual([{ id: 'lugar-1',
                description: 'Porteira azul' }]);
            await uc().execute({ courseId: 'course-001',
                schedule: [{ startTime: '2026-07-05T08:00:00.000Z',
                    endTime: '2026-07-05T12:00:00.000Z',
                    ...sitio(null) }],
                seats: 10 });
            expect(saved().schedule.placeDescriptions).toEqual([]);
        });
    });

    describe('vagas (decisão 008, item 6.8)', () => {
        it('tirar o último horário em sala sem vagas → 400', async () => {
            const result = await uc().execute({ courseId: 'course-001',
                schedule: [{ startTime: '2026-07-05T08:00:00.000Z',
                    endTime: '2026-07-05T12:00:00.000Z',
                    externalPlace: { name: 'Sítio' } }] });
            expect(result.error?.message).toBe('Informe o número de vagas: o curso não usa sala do Sindicato.');
        });

        it('seats: null num curso sem sala → 400', async () => {
            courses.findById.mockResolvedValue({ ...existingCourse,
                roomId: null,
                room: null,
                seats: 12,
                sessions: [session('s1', '01', '08:00', '12:00', null)] });
            const result = await uc().execute({ courseId: 'course-001',
                seats: null });
            expect(result.error?.message).toBe('Informe o número de vagas: o curso não usa sala do Sindicato.');
        });

        it('mudar as vagas trava e confere as inscrições com as vagas novas', async () => {
            await uc().execute({ courseId: 'course-001',
                seats: 20 });
            expect(saved()).toEqual(expect.objectContaining({ lockSeats: true,
                seatsFloor: 20 }));
            expect(saved().data.seats).toBe(20);
        });

        it('vagas iguais às de antes (30 = a sala): trava, mas não confere', async () => {
            await uc().execute({ courseId: 'course-001',
                seats: 30 });
            expect(saved()).toEqual(expect.objectContaining({ lockSeats: true,
                seatsFloor: undefined }));
        });

        it('trocar a sala principal com vagas nulas: as vagas viram a capacidade da sala nova', async () => {
            await uc().execute({ courseId: 'course-001',
                roomId: ROOM2 });
            expect(saved()).toEqual(expect.objectContaining({ lockSeats: true,
                seatsFloor: 20 }));
        });

        it('inscritos acima das vagas novas → 400 com a mensagem da decisão', async () => {
            saving({ seatsShort: { enrolled: 25,
                seats: 20 } });
            const result = await uc().execute({ courseId: 'course-001',
                seats: 20 });
            expect(result.error?.name).toBe('ValidationError');
            expect(result.error?.message).toBe('O curso já tem 25 inscritos e ficaria com 20 vagas. Aumente as vagas ou escolha outra sala.');
        });
    });
});
