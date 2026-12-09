import type {
    ExternalPlaceRepository,
    ExternalPlaceSuggestion,
} from '../ports/external/external-place-repository.js';
import { ValidationError } from '../errors/validation.js';

export const EXTERNAL_PLACES_DEFAULT_LIMIT = 10;
export const EXTERNAL_PLACES_MAX_LIMIT = 20;

/**
 * Sugestões de local externo para o formulário do curso (decisão 008,
 * item 6.5): os lugares em uso, do mais recente para o mais antigo.
 */
export class ListExternalPlacesUseCase {
    constructor(private readonly repo: ExternalPlaceRepository) {}

    async execute(query: {
        search?: unknown;
        limit?: unknown;
    }): Promise<{
        error?: Error;
        places?: ExternalPlaceSuggestion[];
    }> {
        const raw = query.limit;
        const limit = raw === undefined || raw === '' ? EXTERNAL_PLACES_DEFAULT_LIMIT : Number(raw);
        if (!Number.isInteger(limit) || limit < 1 || limit > EXTERNAL_PLACES_MAX_LIMIT) {
            return { error: new ValidationError('O limite vai de 1 a 20.') };
        }
        const search = typeof query.search === 'string' && query.search.trim() ? query.search.trim() : undefined;
        return { places: await this.repo.suggestions(search, limit) };
    }
}
