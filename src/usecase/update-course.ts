import { z } from 'zod';
import type { CourseRepository, CourseStatus } from '../ports/external/course-repository.js';
import type { RoomRepository } from '../ports/external/room-repository.js';
import { ValidationError } from '../errors/validation.js';
import { CourseNotFoundError, RoomNotFoundError } from '../errors/not-found.js';
import { RoomAlreadyBookedError } from '../errors/business-rule.js';
import { conflictMessage } from './room-availability.js';
import { nomeDoCurso } from '../lib/course-name.js';
import { COURSE_END_BEFORE_START } from './create-course.js';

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
    roomId: z.uuid().optional(),
    startTime: z.iso.datetime().optional(),
    endTime: z.iso.datetime().optional(),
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

export type UpdateCourseRequest = z.infer<typeof updateCourseBodySchema> & { courseId: string };

type UpdateCourseResponse = { error?: Error };

export class UpdateCourseUseCase {
    constructor(
        private readonly courseRepository: CourseRepository,
        private readonly roomRepository: RoomRepository,
    ) {}

    async execute(request: UpdateCourseRequest): Promise<UpdateCourseResponse> {
        const { courseId, ...body } = request;
        const validation = updateCourseBodySchema.safeParse(body);
        if (!validation.success) {
            return {
                error: new ValidationError(validation.error.issues.map(e => e.message).join(' ')),
            };
        }

        const existing = await this.courseRepository.findById(courseId);
        if (!existing) return { error: new CourseNotFoundError() };

        const data = validation.data;

        // "Concluído" só vem de um curso em andamento (ou já concluído); o painel
        // conclui pelo botão próprio e a edição só permite desfazer.
        if (data.status === 'COMPLETED' && existing.status !== 'IN_PROGRESS' && existing.status !== 'COMPLETED') {
            return { error: new ValidationError('Só é possível concluir um curso que está em andamento.') };
        }

        if (data.roomId) {
            const room = await this.roomRepository.findById(data.roomId);
            if (!room) return { error: new RoomNotFoundError() };
        }

        const newRoomId = data.roomId ?? existing.roomId;
        const newStart = data.startTime ? new Date(data.startTime) : existing.startTime;
        const newEnd = data.endTime ? new Date(data.endTime) : existing.endTime;

        // Só quando a edição mexe nas datas: um curso antigo com datas trocadas
        // continua editável no resto (status, capa...) até alguém corrigi-las.
        if ((data.startTime || data.endTime) && newEnd <= newStart) {
            return { error: new ValidationError(COURSE_END_BEFORE_START) };
        }

        const updatePayload: Parameters<CourseRepository['update']>[1] = {
            ...data,
            startTime: data.startTime ? new Date(data.startTime) : undefined,
            endTime: data.endTime ? new Date(data.endTime) : undefined,
            registrationDeadline:
                data.registrationDeadline !== undefined
                    ? data.registrationDeadline
                        ? new Date(data.registrationDeadline)
                        : null
                    : undefined,
            status: data.status as CourseStatus | undefined,
        };

        // Mudou sala ou horário: sala ocupada por outro curso ou por uma reserva
        // (evento/reunião) é conferida e gravada na mesma transação, com a sala travada.
        if ((data.roomId || data.startTime || data.endTime) && newRoomId) {
            const written = await this.courseRepository.updateInRoom(courseId, updatePayload, {
                roomId: newRoomId,
                startTime: newStart,
                endTime: newEnd,
            });
            if (written.conflict) return { error: new RoomAlreadyBookedError(conflictMessage(written.conflict)) };
            if (!written.result) return { error: new CourseNotFoundError() };
            return {};
        }

        const updated = await this.courseRepository.update(courseId, updatePayload);
        if (!updated) return { error: new CourseNotFoundError() };

        return {};
    }
}
