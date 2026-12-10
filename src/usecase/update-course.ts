import { z } from 'zod';
import type { CourseRepository, CourseStatus, CourseUpdateData } from '../ports/external/course-repository.js';
import type { RoomRepository } from '../ports/external/room-repository.js';
import type { ExternalPlaceRepository } from '../ports/external/external-place-repository.js';
import { ValidationError } from '../errors/validation.js';
import { ConflictError } from '../errors/conflict.js';
import { CourseNotFoundError, RoomNotFoundError } from '../errors/not-found.js';
import { RoomAlreadyBookedError } from '../errors/business-rule.js';
import { nomeDoCurso } from '../lib/course-name.js';
import { courseSeats } from '../lib/course-registration-rules.js';
import { scheduleKind, type CourseSessionInput, type ExistingSession } from '../lib/course-schedule.js';
import { COURSE_END_BEFORE_START, sessionInputSchema } from './create-course.js';
import {
    blockAsSchedule,
    BY_DAY_OLD_FORM,
    conflictGuard,
    prepareSchedule,
    resolvePlaces,
    saveCourseSchedule,
    SCHEDULE_REQUIRED,
    SCHEDULE_STALE,
    scheduleWrite,
    SEATS_REQUIRED,
    seatsError,
    type CourseConflict,
    type PreparedSchedule,
} from './course-schedule-save.js';

// Campos de texto opcionais: vazio ou só espaços limpa (grava null).
const clearableText = z.preprocess(
    v => (v === null || (typeof v === 'string' && v.trim() === '') ? null : v),
    z.string().nullable().optional(),
);

// Colunas numéricas NOT NULL (default 0): limpar é gravar 0, então null vale 0.
const zeroIfNull = (v: unknown) => (v === null ? 0 : v);

const updateCourseBodySchema = z.object({
    // Apagar o titulo na edicao devolve o nome generico, em vez de recusar.
    name: z.preprocess(
        v => (v === undefined ? undefined : nomeDoCurso(typeof v === 'string' ? v : null)),
        z.string().min(1).optional(),
    ),
    description: z.string().min(1).optional(),
    // A programação inteira (decisão 008). Sem ela, a programação não muda, salvo o bloco antigo.
    schedule: z.array(sessionInputSchema).optional(),
    // Bloco antigo (front de antes da ida 2): só lido sem `schedule` (item 6.2).
    roomId: z.unknown().optional(),
    startTime: z.unknown().optional(),
    endTime: z.unknown().optional(),
    // null = volta para a capacidade da sala principal; ausente não muda.
    seats: z.unknown().optional(),
    // COMPLETED também: pela edição dá para concluir ou desfazer a conclusão.
    status: z.enum(['PUBLIC', 'PRIVATE', 'UNPUBLISHED', 'IN_PROGRESS', 'COMPLETED'] as const).optional(),
    price: z.preprocess(zeroIfNull, z.number().min(0).optional()),
    workloadHours: z.preprocess(zeroIfNull, z.number().int().min(0).optional()),
    // null ou vazio: sem prazo.
    registrationDeadline: z.preprocess(v => (v === '' ? null : v), z.iso.datetime().nullable().optional()),
    observations: clearableText,
    eventNumber: clearableText,
    minStudents: z.preprocess(zeroIfNull, z.number().int().min(0).optional()),
    preEnrolled: z.preprocess(zeroIfNull, z.number().int().min(0).optional()),
    waitlist: z.preprocess(zeroIfNull, z.number().int().min(0).optional()),
});

const oldBlockSchema = z.object({
    roomId: z.uuid('Escolha uma sala válida.').optional(),
    startTime: z.iso.datetime().optional(),
    endTime: z.iso.datetime().optional(),
});

export type UpdateCourseRequest = z.input<typeof updateCourseBodySchema> & { courseId: string };

type UpdateCourseResponse = {
    error?: Error;
    /** Só no conflito de sala (decisão 008, item 5). */
    conflicts?: CourseConflict[];
};

const issues = (e: z.ZodError) => new ValidationError(e.issues.map(i => i.message).join(' '));

export class UpdateCourseUseCase {
    constructor(
        private readonly courseRepository: CourseRepository,
        private readonly roomRepository: RoomRepository,
        private readonly externalPlaces: ExternalPlaceRepository,
    ) {}

    async execute(request: UpdateCourseRequest): Promise<UpdateCourseResponse> {
        const { courseId, ...body } = request;
        const validation = updateCourseBodySchema.safeParse(body);
        if (!validation.success) return { error: issues(validation.error) };

        const existing = await this.courseRepository.findById(courseId);
        if (!existing) return { error: new CourseNotFoundError() };

        const { schedule, roomId, startTime, endTime, seats, registrationDeadline, status, ...fields } = validation.data;

        // "Concluído" só vem de um curso em andamento (ou já concluído); o painel
        // conclui pelo botão próprio e a edição só permite desfazer.
        if (status === 'COMPLETED' && existing.status !== 'IN_PROGRESS' && existing.status !== 'COMPLETED') {
            return { error: new ValidationError('Só é possível concluir um curso que está em andamento.') };
        }

        const existingSessions: ExistingSession[] = (existing.sessions ?? []).map(s => ({
            id: s.id,
            startTime: s.startTime,
            endTime: s.endTime,
            roomId: s.roomId,
            externalPlace: s.externalPlace ? { id: s.externalPlace.id,
                name: s.externalPlace.name } : null,
        }));

        // A programação nova: a lista enviada, o bloco antigo que mudou, ou nada (não muda).
        let input: CourseSessionInput[] | null = null;
        let matchIdentical = false;
        if (schedule !== undefined) {
            input = schedule;
        } else {
            const block = oldBlockSchema.safeParse({ roomId,
                startTime,
                endTime });
            if (!block.success) return { error: issues(block.error) };
            const b = block.data;
            const newStart = b.startTime ? new Date(b.startTime) : existing.startTime;
            const newEnd = b.endTime ? new Date(b.endTime) : existing.endTime;
            // Comparando o instante; `roomId` ausente = não mudou (item 6.2).
            const changed = (b.roomId !== undefined && b.roomId !== existing.roomId)
                || newStart.getTime() !== existing.startTime.getTime()
                || newEnd.getTime() !== existing.endTime.getTime();
            if (changed) {
                const newRoom = b.roomId ?? existing.roomId;
                // O formulário antigo só sabe editar o bloco numa sala: programação
                // por dia (ou sem sala) não é refeita por ele.
                if (newRoom === null || scheduleKind(existingSessions, existing.roomId) === 'BY_DAY') {
                    return { error: new ConflictError(BY_DAY_OLD_FORM) };
                }
                if (b.roomId !== undefined && b.roomId !== existing.roomId) {
                    const room = await this.roomRepository.findById(b.roomId);
                    if (!room) return { error: new RoomNotFoundError() };
                }
                if (newEnd <= newStart) return { error: new ValidationError(COURSE_END_BEFORE_START) };
                input = blockAsSchedule(newStart, newEnd, newRoom);
                matchIdentical = true;
            }
        }

        let prepared: PreparedSchedule | null = null;
        if (input) {
            const checked = await prepareSchedule(this.roomRepository, input, existingSessions, matchIdentical);
            if (checked.error || !checked.prepared) return { error: new ValidationError(checked.error ?? SCHEDULE_REQUIRED) };
            prepared = checked.prepared;
        }

        // Vagas (item 6.8).
        const badSeats = seatsError(seats);
        if (badSeats) return { error: new ValidationError(badSeats) };
        const newOwnSeats = seats === undefined ? existing.seats : (seats as number | null);
        const newMainRoomId = prepared ? prepared.plan.mainRoomId : existing.roomId;
        if (newOwnSeats === null && newMainRoomId === null) return { error: new ValidationError(SEATS_REQUIRED) };
        const capacity = newMainRoomId === null
            ? 0
            : prepared?.rooms.get(newMainRoomId)?.maxCapacity
                ?? (newMainRoomId === existing.roomId ? existing.room?.maxCapacity : undefined)
                ?? 0;
        const newEffective = newOwnSeats ?? capacity;
        const lockSeats = (seats !== undefined && newOwnSeats !== existing.seats)
            || (newOwnSeats === null && newMainRoomId !== existing.roomId);

        const data: CourseUpdateData = {
            ...fields,
            status: status as CourseStatus | undefined,
            registrationDeadline:
                registrationDeadline !== undefined
                    ? registrationDeadline
                        ? new Date(registrationDeadline)
                        : null
                    : undefined,
            ...(seats !== undefined && { seats: newOwnSeats }),
            // O bloco e a sala principal saem da programação (item 2).
            ...(prepared && {
                startTime: prepared.plan.startTime,
                endTime: prepared.plan.endTime,
                roomId: prepared.plan.mainRoomId,
            }),
        };

        let write = null;
        if (prepared) {
            const places = await resolvePlaces(this.externalPlaces, prepared.plan);
            write = scheduleWrite(prepared, places.ids, places.descriptions);
        }
        const outcome = await saveCourseSchedule(this.courseRepository, {
            courseId,
            data,
            schedule: write,
            guard: prepared && write ? conflictGuard(prepared, write) : () => [],
            lockSeats,
            seatsFloor: newEffective !== courseSeats(existing) ? newEffective : undefined,
            // O plano saiu destes horários: se outra tela gravou a programação no
            // meio, o adapter recusa em vez de somar os horários das duas.
            expectedSessions: write
                ? existingSessions.map(s => ({ id: s.id,
                    startTime: s.startTime,
                    endTime: s.endTime,
                    roomId: s.roomId,
                    externalPlaceId: s.externalPlace?.id ?? null }))
                : undefined,
        });
        if ('conflicts' in outcome) {
            return { error: new RoomAlreadyBookedError(outcome.message),
                conflicts: outcome.conflicts };
        }
        if ('seatsShort' in outcome) return { error: new ValidationError(outcome.seatsShort) };
        if ('notFound' in outcome) return { error: new CourseNotFoundError() };
        if ('stale' in outcome) return { error: new ConflictError(SCHEDULE_STALE) };
        return {};
    }
}
