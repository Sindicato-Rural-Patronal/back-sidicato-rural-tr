import type { FastifyRequest, FastifyReply } from 'fastify';
import type { CreateCourseUseCase } from '../../usecase/create-course.js';
import type { CopyCourseExtrasUseCase } from '../../usecase/copy-course-extras.js';
import { adminOf } from '../lib/route-auth.js';
import type { CourseSessionInput } from '../../lib/course-schedule.js';

type CreateCourseBody = {
    name: string;
    description: string;
    // Bloco antigo; com `schedule`, ignorado (decisão 008).
    roomId?: string;
    startTime?: string;
    endTime?: string;
    schedule?: CourseSessionInput[];
    seats?: number | null;
    status?: 'PUBLIC' | 'PRIVATE' | 'UNPUBLISHED';
    price?: number;
    workloadHours?: number;
    registrationDeadline?: string;
    observations?: string;
    eventNumber?: string;
    minStudents?: number;
    // "Duplicar curso": o que copiar de outro curso depois de criar.
    copyCoverFromCourseId?: string;
    copyInstructorsFromCourseId?: string;
    instructorAssignmentIds?: string[];
};

export class CreateCourseController {
    constructor(
        private readonly createCourseUseCase: CreateCourseUseCase,
        private readonly copyExtrasUseCase?: CopyCourseExtrasUseCase,
    ) {}

    async handle(request: FastifyRequest, reply: FastifyReply) {
        const {
            copyCoverFromCourseId,
            copyInstructorsFromCourseId,
            instructorAssignmentIds,
            ...body
        } = request.body as CreateCourseBody;
        const wantsCopy = !!(copyCoverFromCourseId || copyInstructorsFromCourseId);
        // Capa e instrutores de outro curso são alterações de curso (UPDATE_COURSE).
        // Depende do corpo: fica aqui, e não na declaração da rota (decisão 001).
        if (wantsCopy && !adminOf(request).has('UPDATE_COURSE')) {
            return reply.status(403).send({ error: 'Sem permissão para copiar capa e instrutores de outro curso.' });
        }
        const response = await this.createCourseUseCase.execute({
            ...body,
            status: body.status ?? 'UNPUBLISHED',
            price: body.price ?? 0,
            // Ausente: o use case soma os horários (com `schedule`) ou grava 0.
            workloadHours: body.workloadHours,
        });
        if (response.error) {
            // Conflito de sala: a lista inteira, para o editor marcar as linhas (decisão 008, item 5).
            return reply.status(400).send({ error: response.error.message,
                ...(response.conflicts && { conflicts: response.conflicts }) });
        }

        const courseId = response.courseId!;
        if (this.copyExtrasUseCase && wantsCopy) {
            // O curso já foi criado: se a cópia falhar, responde 201 dizendo o que
            // não veio (repetir o pedido criaria outro curso).
            const copied = await this.copyExtrasUseCase
                .execute({
                    courseId,
                    coverFromCourseId: copyCoverFromCourseId,
                    instructorsFromCourseId: copyInstructorsFromCourseId,
                    instructorAssignmentIds,
                })
                .catch(() => ({
                    ...(copyCoverFromCourseId ? { coverCopied: false } : {}),
                    ...(copyInstructorsFromCourseId ? { instructorsCopied: 0 } : {}),
                }));
            return reply.status(201).send({ id: courseId,
...copied });
        }
        return reply.status(201).send({ id: courseId });
    }
}
