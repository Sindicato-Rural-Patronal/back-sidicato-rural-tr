import { z } from 'zod';
import type { CourseRepository, CourseStatus } from '../ports/external/course-repository.js';
import type { RoomRepository } from '../ports/external/room-repository.js';
import type { ExternalPlaceRepository } from '../ports/external/external-place-repository.js';
import { ValidationError } from '../errors/validation.js';
import { RoomNotFoundError } from '../errors/not-found.js';
import { RoomAlreadyBookedError } from '../errors/business-rule.js';
import { nomeDoCurso } from '../lib/course-name.js';
import { scheduleHours, type CourseSessionInput } from '../lib/course-schedule.js';
import {
    blockAsSchedule,
    conflictGuard,
    prepareSchedule,
    resolvePlaces,
    saveCourseSchedule,
    SCHEDULE_REQUIRED,
    scheduleWrite,
    SEATS_REQUIRED,
    seatsError,
    type CourseConflict,
} from './course-schedule-save.js';

/** O curso ocupa a sala de `startTime` a `endTime`: término antes do início não bloquearia nada. */
export const COURSE_END_BEFORE_START = 'O término do curso precisa ser depois do início.';

/** Um horário como chega no corpo; o resto da validação é do `planSchedule`. */
export const sessionInputSchema = z.object({
    id: z.string().nullish(),
    startTime: z.string(),
    endTime: z.string(),
    roomId: z.string().nullish(),
    externalPlace: z.object({
        name: z.string(),
        description: z.string().nullish(),
    }).nullish(),
});

const createCourseRequestSchema = z.object({
    // Titulo em branco e permitido: vira o nome generico. Cadastro de curso
    // costuma comecar pela sala e pelas datas, para reservar a agenda.
    name: z.preprocess(v => nomeDoCurso(typeof v === 'string' ? v : null), z.string().min(1)),
    description: z.string().min(1, 'Informe a descrição do curso.'),
    // Programação (decisão 008). Sem ela, vale o bloco antigo, abaixo.
    schedule: z.array(sessionInputSchema).optional(),
    // Bloco antigo (front de antes da ida 2): só lido sem `schedule`.
    roomId: z.unknown().optional(),
    startTime: z.unknown().optional(),
    endTime: z.unknown().optional(),
    seats: z.unknown().optional(),
    status: z.enum(['PUBLIC', 'PRIVATE', 'UNPUBLISHED'] as const).default('UNPUBLISHED'),
    price: z.number().min(0).default(0),
    // Ausente: a soma dos horários, arredondada (com `schedule`), ou 0 (bloco antigo).
    workloadHours: z.number().int().min(0).optional(),
    registrationDeadline: z.iso.datetime().optional(),
    observations: z.string().optional(),
    eventNumber: z.string().optional(),
    minStudents: z.number().int().min(0).optional(),
});

const blockSchema = z.object({
    roomId: z.uuid('Escolha uma sala válida.'),
    startTime: z.iso.datetime(),
    endTime: z.iso.datetime(),
}).refine(d => new Date(d.endTime) > new Date(d.startTime), {
    message: COURSE_END_BEFORE_START,
    path: ['endTime'],
});

type CreateCourseRequest = z.input<typeof createCourseRequestSchema>;

type CreateCourseResponse = {
    error?: Error;
    /** Só no conflito de sala: todos, com o `index` do horário (decisão 008, item 5). */
    conflicts?: CourseConflict[];
    courseId?: string;
};

const issues = (e: z.ZodError) => new ValidationError(e.issues.map(i => i.message).join(' '));

export class CreateCourseUseCase {
    constructor(
        private readonly courseRepository: CourseRepository,
        private readonly roomRepository: RoomRepository,
        private readonly externalPlaces: ExternalPlaceRepository,
    ) {}

    async execute(request: CreateCourseRequest): Promise<CreateCourseResponse> {
        const validation = createCourseRequestSchema.safeParse(request);
        if (!validation.success) return { error: issues(validation.error) };
        const { schedule, roomId, startTime, endTime, seats, workloadHours, registrationDeadline, ...rest } = validation.data;

        // A programação, ou o bloco antigo convertido pela regra da migration (item 6.2).
        let input: CourseSessionInput[];
        const fromBlock = schedule === undefined;
        if (schedule !== undefined) {
            input = schedule;
        } else {
            if (roomId === undefined || startTime === undefined || endTime === undefined) {
                return { error: new ValidationError(SCHEDULE_REQUIRED) };
            }
            const block = blockSchema.safeParse({ roomId,
                startTime,
                endTime });
            if (!block.success) return { error: issues(block.error) };
            const room = await this.roomRepository.findById(block.data.roomId);
            if (!room) return { error: new RoomNotFoundError() };
            input = blockAsSchedule(new Date(block.data.startTime), new Date(block.data.endTime), block.data.roomId);
        }

        const checked = await prepareSchedule(this.roomRepository, input, []);
        if (checked.error || !checked.prepared) return { error: new ValidationError(checked.error ?? SCHEDULE_REQUIRED) };
        const { plan } = checked.prepared;

        const badSeats = seatsError(seats);
        if (badSeats) return { error: new ValidationError(badSeats) };
        const ownSeats = (seats as number | null | undefined) ?? null;
        if (ownSeats === null && plan.mainRoomId === null) return { error: new ValidationError(SEATS_REQUIRED) };

        const places = await resolvePlaces(this.externalPlaces, plan);
        const write = scheduleWrite(checked.prepared, places.ids, places.descriptions);
        const outcome = await saveCourseSchedule(this.courseRepository, {
            courseId: null,
            data: {
                ...rest,
                status: rest.status as CourseStatus,
                registrationDeadline: registrationDeadline ? new Date(registrationDeadline) : undefined,
                workloadHours: workloadHours ?? (fromBlock ? 0 : Math.round(scheduleHours(plan.sessions))),
                seats: ownSeats,
                // O bloco e a sala principal saem da programação (item 2).
                startTime: plan.startTime,
                endTime: plan.endTime,
                roomId: plan.mainRoomId,
            },
            schedule: write,
            guard: conflictGuard(checked.prepared, write),
        });
        if ('conflicts' in outcome) {
            return { error: new RoomAlreadyBookedError(outcome.message),
                conflicts: outcome.conflicts };
        }
        if ('courseId' in outcome) return { courseId: outcome.courseId };
        // Sem curso antes da gravação: nem vagas a conferir nem curso a sumir.
        return { error: new ValidationError('Não foi possível criar o curso.') };
    }
}
