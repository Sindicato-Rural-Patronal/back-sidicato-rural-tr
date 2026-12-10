import { describe, it, expect, vi, beforeEach } from 'vitest';
import { COURSE_END_BEFORE_START, CreateCourseUseCase } from '../create-course.js';
import type { CourseRepository } from '../../ports/external/course-repository.js';
import type { RoomRepository } from '../../ports/external/room-repository.js';
import type { ExternalPlaceRepository } from '../../ports/external/external-place-repository.js';
import type { RoomOccupant } from '../../ports/external/room-booking-repository.js';
import '../../lib/zod-config.js';
import { CURSO_SEM_NOME } from '../../lib/course-name.js';

const ROOM = '123e4567-e89b-12d3-a456-426614174000';
const SALA = { id: ROOM,
    name: 'AUDITORIO',
    maxCapacity: 30,
    isDeleted: false };

// Reunião que já ocupa a sala (curso e reservas dividem a agenda).
const DIRETORIA: RoomOccupant = {
    kind: 'MEETING',
    id: 'booking-1',
    title: 'Diretoria',
    startTime: new Date('2026-07-01T09:00:00.000Z'),
    endTime: new Date('2026-07-01T10:00:00.000Z'),
};

const courses = {
    saveWithSchedule: vi.fn(),
    findById: vi.fn(),
} as unknown as CourseRepository & Record<'saveWithSchedule', ReturnType<typeof vi.fn>>;

const rooms = {
    findById: vi.fn(),
    findByIds: vi.fn(),
} as unknown as RoomRepository & Record<'findById' | 'findByIds', ReturnType<typeof vi.fn>>;

const places = {
    suggestions: vi.fn(),
    findOrCreate: vi.fn(),
} as unknown as ExternalPlaceRepository & Record<'findOrCreate', ReturnType<typeof vi.fn>>;

const uc = () => new CreateCourseUseCase(courses, rooms, places);

/** Corpo antigo: bloco numa sala. */
const validInput = {
    name: 'Curso de Segurança no Trabalho',
    description: 'Treinamento obrigatório',
    roomId: ROOM,
    startTime: '2026-07-01T08:00:00.000Z',
    endTime: '2026-07-01T12:00:00.000Z',
};

/** Simula a gravação: passa os ocupantes pela guarda, como o adapter. */
function saving(occupants: RoomOccupant[] = []) {
    courses.saveWithSchedule.mockImplementation(async (save: { guard: (m: Map<string, RoomOccupant[]>) => unknown[] }) => {
        const conflicts = save.guard(new Map([[ROOM, occupants]]));
        return conflicts.length ? { conflicts } : { result: { id: 'course-abc' } };
    });
}
const saved = () => courses.saveWithSchedule.mock.calls.at(-1)![0];

describe('CreateCourseUseCase', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        rooms.findById.mockResolvedValue(SALA);
        rooms.findByIds.mockResolvedValue([SALA]);
        places.findOrCreate.mockImplementation(async (name: string, description: string | null) => ({ id: `lugar-${name}`,
            name,
            description,
            created: true }));
        saving();
    });

    describe('validação de input', () => {
        it('nome vazio nao e erro: vira o nome generico', async () => {
            // O cadastro do curso costuma comecar pela sala e pelas datas, para
            // ja reservar a agenda; o titulo vem depois.
            const result = await uc().execute({ ...validInput,
                name: '   ' });
            expect(result.error).toBeUndefined();
            expect(saved().data).toEqual(expect.objectContaining({ name: CURSO_SEM_NOME }));
        });
    });

    describe('mensagens em português', () => {
        it.each([
            ['descrição vazia', { description: '' }, 'Informe a descrição do curso.'],
            ['sala que não é UUID', { roomId: 'nao-e-uuid' }, 'Escolha uma sala válida.'],
            ['sem programação nem bloco', { roomId: undefined }, 'Informe a programação do curso.'],
        ])('%s', async (_caso, over, message) => {
            const result = await uc().execute({ ...validInput,
                ...over });
            expect(result.error?.name).toBe('ValidationError');
            expect(result.error?.message).toBe(message);
        });

        it('campo que não veio sai em português, sem "undefined"', async () => {
            const { description: _omit, ...semDescricao } = validInput;
            const result = await uc().execute(semDescricao as never);
            expect(result.error?.message).toBe('Informe o campo description.');
        });
    });

    describe('corpo antigo (bloco, decisão 008, item 6.2)', () => {
        it.each([
            ['término antes do início', '2026-07-01T12:00:00.000Z', '2026-07-01T08:00:00.000Z'],
            ['término igual ao início', '2026-07-01T08:00:00.000Z', '2026-07-01T08:00:00.000Z'],
        ])('recusa %s, sem gravar', async (_caso, startTime, endTime) => {
            const result = await uc().execute({ ...validInput,
                startTime,
                endTime });
            expect(result.error?.message).toBe(COURSE_END_BEFORE_START);
            expect(courses.saveWithSchedule).not.toHaveBeenCalled();
        });

        it('sala que não existe → "Room not found"', async () => {
            rooms.findById.mockResolvedValue(null);
            const result = await uc().execute(validInput);
            expect(result.error?.message).toBe('Room not found');
        });

        it('vira um horário por dia, na sala; o bloco e a sala principal saem dos horários', async () => {
            const result = await uc().execute({ ...validInput,
                endTime: '2026-07-03T12:00:00.000Z' });
            expect(result.courseId).toBe('course-abc');
            const save = saved();
            expect(save.courseId).toBeNull();
            expect(save.schedule.sessions.map((s: { startTime: Date }) => s.startTime.toISOString())).toEqual([
                '2026-07-01T08:00:00.000Z', '2026-07-02T08:00:00.000Z', '2026-07-03T08:00:00.000Z',
            ]);
            expect(save.schedule.check).toHaveLength(3);
            expect(save.data).toEqual(expect.objectContaining({ roomId: ROOM,
                startTime: new Date('2026-07-01T08:00:00.000Z'),
                endTime: new Date('2026-07-03T12:00:00.000Z'),
                seats: null,
                // Corpo antigo sem carga horária: 0, como sempre.
                workloadHours: 0 }));
        });

        it('grava nº do evento e mínimo de alunos informados na criação', async () => {
            await uc().execute({ ...validInput,
                eventNumber: '261676',
                minStudents: 8 });
            expect(saved().data).toEqual(expect.objectContaining({ eventNumber: '261676',
                minStudents: 8 }));
        });
    });

    describe('programação (schedule)', () => {
        const dia = (d: string, a: string, b: string, where: Record<string, unknown> = { roomId: ROOM }) => ({
            startTime: `2026-07-${d}T${a}:00.000Z`,
            endTime: `2026-07-${d}T${b}:00.000Z`,
            ...where,
        });

        it('ignora o bloco do corpo e soma a carga horária quando ela não vem', async () => {
            const result = await uc().execute({
                name: 'Horta',
                description: 'x',
                roomId: 'ignorado',
                schedule: [dia('01', '08:00', '12:00'), dia('02', '13:30', '17:00')],
            });
            expect(result.error).toBeUndefined();
            expect(saved().data).toEqual(expect.objectContaining({ workloadHours: 8,
                roomId: ROOM,
                startTime: new Date('2026-07-01T08:00:00.000Z'),
                endTime: new Date('2026-07-02T17:00:00.000Z') }));
        });

        it('carga horária informada vale; 7,5 h somadas viram 8', async () => {
            await uc().execute({ name: 'a',
                description: 'x',
                workloadHours: 20,
                schedule: [dia('01', '08:00', '12:00')] });
            expect(saved().data.workloadHours).toBe(20);
            await uc().execute({ name: 'a',
                description: 'x',
                schedule: [dia('01', '08:00', '15:30')] });
            expect(saved().data.workloadHours).toBe(8);
        });

        it('validação da programação sai como 400, sem gravar', async () => {
            const result = await uc().execute({ name: 'a',
                description: 'x',
                schedule: [dia('05', '08:00', '12:00'), dia('05', '11:00', '13:00')] });
            expect(result.error?.message).toBe('Dois horários se sobrepõem no dia 05/07: 08:00–12:00 e 11:00–13:00.');
            expect(courses.saveWithSchedule).not.toHaveBeenCalled();
        });

        it('local externo: procurado ou criado pelo nome; sem sala, as vagas são obrigatórias', async () => {
            const sitio = { roomId: null,
                externalPlace: { name: ' Sítio  São João ',
                    description: 'Porteira azul' } };
            let result = await uc().execute({ name: 'a',
                description: 'x',
                schedule: [dia('01', '08:00', '12:00', sitio)] });
            expect(result.error?.message).toBe('Informe o número de vagas: o curso não usa sala do Sindicato.');
            expect(places.findOrCreate).not.toHaveBeenCalled();

            result = await uc().execute({ name: 'a',
                description: 'x',
                seats: 15,
                schedule: [dia('01', '08:00', '12:00', sitio)] });
            expect(result.error).toBeUndefined();
            expect(places.findOrCreate).toHaveBeenCalledWith('Sítio São João', 'Porteira azul');
            const save = saved();
            expect(save.data).toEqual(expect.objectContaining({ roomId: null,
                seats: 15 }));
            expect(save.schedule.sessions[0]).toEqual(expect.objectContaining({ roomId: null,
                externalPlaceId: 'lugar-Sítio São João' }));
            // Local externo não confere conflito.
            expect(save.schedule.check).toEqual([]);
        });

        it.each([
            [0, 'As vagas precisam ser um número inteiro maior que zero.'],
            [2.5, 'As vagas precisam ser um número inteiro maior que zero.'],
            [10_001, 'As vagas vão até 10.000.'],
        ])('vagas %s → 400', async (seats, message) => {
            const result = await uc().execute({ ...validInput,
                seats });
            expect(result.error?.message).toBe(message);
        });
    });

    describe('conflito de sala (decisão 008, item 5)', () => {
        it('400 com a mensagem e conflicts[] com o índice do horário', async () => {
            saving([DIRETORIA]);
            const result = await uc().execute(validInput);
            expect(result.error?.message).toBe(
                'No dia 01/07, das 08:00 às 12:00, a sala AUDITORIO está ocupada: Reunião "Diretoria" (01/07, 09:00–10:00).',
            );
            expect(result.conflicts).toEqual([{
                index: 0,
                startTime: '2026-07-01T08:00:00.000Z',
                endTime: '2026-07-01T12:00:00.000Z',
                roomId: ROOM,
                roomName: 'AUDITORIO',
                occupant: { kind: 'MEETING',
                    id: 'booking-1',
                    title: 'Diretoria',
                    startTime: '2026-07-01T09:00:00.000Z',
                    endTime: '2026-07-01T10:00:00.000Z' },
            }]);
        });

        it('encostado (termina quando o outro começa) não é conflito', async () => {
            saving([{ ...DIRETORIA,
                startTime: new Date('2026-07-01T12:00:00.000Z'),
                endTime: new Date('2026-07-01T13:00:00.000Z') }]);
            const result = await uc().execute(validInput);
            expect(result.error).toBeUndefined();
        });
    });
});
