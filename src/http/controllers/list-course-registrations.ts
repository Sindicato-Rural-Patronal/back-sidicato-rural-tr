import type { FastifyRequest, FastifyReply } from 'fastify';
import type { ListCourseRegistrationsUseCase } from '../../usecase/list-course-registrations.js';

type Params = { courseId: string };
type Query = {
 page?: number;
limit?: number;
confirmed?: string;
};

export class ListCourseRegistrationsController {
    constructor(
        private readonly useCase: ListCourseRegistrationsUseCase,
    ) {}

    async handle(request: FastifyRequest<{
 Params: Params;
Querystring: Query
}>, reply: FastifyReply) {
        const { page = 1, limit = 20, confirmed } = request.query;
        // `confirmed` inválido é lançado pelo use case (ValidationError → 400).
        const response = await this.useCase.execute(request.params.courseId, page, limit, { confirmed });
        if (response.error) return reply.status(400).send({ error: response.error?.message });
        return reply.status(200).send({
            data: response.data,
            total: response.total,
            page: response.page,
            limit: response.limit,
            totalPages: response.totalPages,
        });
    }
}
