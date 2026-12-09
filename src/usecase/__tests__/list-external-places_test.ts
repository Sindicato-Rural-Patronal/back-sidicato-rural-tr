import { describe, expect, it, vi } from 'vitest';
import { ListExternalPlacesUseCase } from '../list-external-places.js';
import type { ExternalPlaceRepository } from '../../ports/external/external-place-repository.js';

const repo = () => ({
    suggestions: vi.fn().mockResolvedValue([]),
    findOrCreate: vi.fn(),
}) as unknown as ExternalPlaceRepository & { suggestions: ReturnType<typeof vi.fn> };

describe('ListExternalPlacesUseCase (decisão 008, item 6.5)', () => {
    it('sem limite: os 10 mais recentes; busca sem espaços nas pontas', async () => {
        const r = repo();
        await new ListExternalPlacesUseCase(r).execute({ search: '  sitio ' });
        expect(r.suggestions).toHaveBeenCalledWith('sitio', 10);
    });

    it('busca vazia vale como sem busca', async () => {
        const r = repo();
        await new ListExternalPlacesUseCase(r).execute({ search: '   ',
            limit: 20 });
        expect(r.suggestions).toHaveBeenCalledWith(undefined, 20);
    });

    it('limite fora de 1 a 20 → 400', async () => {
        for (const limit of [0, 21, 2.5, 'abc']) {
            const r = repo();
            const res = await new ListExternalPlacesUseCase(r).execute({ limit });
            expect(res.error?.message).toBe('O limite vai de 1 a 20.');
            expect(r.suggestions).not.toHaveBeenCalled();
        }
    });
});
