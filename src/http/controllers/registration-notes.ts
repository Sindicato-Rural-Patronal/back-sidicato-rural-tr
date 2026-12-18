import type { FastifyRequest, FastifyReply } from 'fastify';
import type { SetRegistrationNotesUseCase } from '../../usecase/registration-notes.js';
import { errorToStatus } from '../lib/require-permission.js';

/** Observação da equipe na inscrição (SR-197). */
export class SetRegistrationNotesController {
    constructor(private readonly useCase: SetRegistrationNotesUseCase) {}

    async handle(
        request: FastifyRequest<{
            Params: { registrationId: string };
            Body: { notes: string | null };
        }>,
        reply: FastifyReply,
    ) {
        const response = await this.useCase.execute(request.params.registrationId, request.body?.notes);
        if (response.error) {
            return reply.status(errorToStatus(response.error)).send({ error: response.error.message });
        }
        return reply.status(200).send(response.registration);
    }
}
