import { z } from 'zod';
import type {
    CourseRegistrationFilters,
    RegistrationRepository,
    RegistrationWithUserData,
} from '../ports/external/registration-repository.js';
import { paginate } from '../lib/pagination.js';
import { parseQuery } from '../errors/validation.js';

type Response = {
    error?: Error;
    data?: RegistrationWithUserData[];
    total?: number;
    page?: number;
    limit?: number;
    totalPages?: number;
};

/** Os filtros da query, como chegam da URL (SR-157). */
export type CourseRegistrationsQuery = { confirmed?: unknown };

const filtersSchema = z.object({
    // "true" = só as confirmadas; "false" = só as a confirmar; ausente ou vazio
    // = todas, como antes. Outro valor → 400 "Parâmetro inválido: confirmed",
    // como o `excludeTransfers` dos lançamentos.
    confirmed: z.preprocess(
        v => (v === '' || v == null ? undefined : v === 'true' ? true : v === 'false' ? false : v),
        z.boolean().optional(),
    ),
});

export class ListCourseRegistrationsUseCase {
    constructor(private readonly registrationRepository: RegistrationRepository) {}

    /**
     * A página de inscritos do curso. O filtro vale para a lista e para o
     * `total`/`totalPages`. Filtro inválido é lançado como `ValidationError` (400).
     */
    async execute(courseId: string, page = 1, limit = 20, query: CourseRegistrationsQuery = {}): Promise<Response> {
        const { confirmed } = parseQuery(filtersSchema, query);
        const filters: CourseRegistrationFilters = confirmed === undefined ? {} : { confirmed };
        return paginate(
            page,
            limit,
            (skip, take) => this.registrationRepository.findByCourseId(courseId, skip, take, filters),
            () => this.registrationRepository.countByCourseId(courseId, filters),
        );
    }
}
