import { describe, it, expect, vi } from 'vitest';
import {
    normalizeRegistrationNotes,
    REGISTRATION_NOTES_MESSAGES,
    SetRegistrationNotesUseCase,
} from '../registration-notes.js';
import { ValidationError } from '../../errors/validation.js';
import { RegistrationNotFoundError } from '../../errors/not-found.js';
import type { RegistrationRepository } from '../../ports/external/registration-repository.js';

// Observação da equipe na inscrição (SR-197).

type FakeRepo = Pick<RegistrationRepository, 'setNotes'> & { setNotes: ReturnType<typeof vi.fn> };

function repo(found = true): FakeRepo {
    return {
        setNotes: vi.fn(async (id: string, notes: string | null) => (found ? { id,
            notes } : null)),
    } as unknown as FakeRepo;
}

describe('normalizeRegistrationNotes', () => {
    it('apara as pontas, mantém o meio e as quebras de linha; vazio vira null', () => {
        expect(normalizeRegistrationNotes('  Chega às 9h\n  traz o almoço  ')).toBe('Chega às 9h\n  traz o almoço');
        expect(normalizeRegistrationNotes('')).toBeNull();
        expect(normalizeRegistrationNotes(' \n\t ')).toBeNull();
        expect(normalizeRegistrationNotes(null)).toBeNull();
        expect(normalizeRegistrationNotes(12)).toBeUndefined();
        expect(normalizeRegistrationNotes(undefined)).toBeUndefined();
    });
});

describe('SetRegistrationNotesUseCase', () => {
    it('grava o texto aparado e devolve { id, notes }', async () => {
        const r = repo();
        const result = await new SetRegistrationNotesUseCase(r).execute('reg-1', '  Precisa de rampa  ');
        expect(result).toEqual({ registration: { id: 'reg-1',
            notes: 'Precisa de rampa' } });
        expect(r.setNotes).toHaveBeenCalledWith('reg-1', 'Precisa de rampa');
    });

    it('"" e null apagam (gravam null)', async () => {
        for (const value of ['', '   ', null]) {
            const r = repo();
            const result = await new SetRegistrationNotesUseCase(r).execute('reg-1', value);
            expect(result.registration?.notes).toBeNull();
            expect(r.setNotes).toHaveBeenCalledWith('reg-1', null);
        }
    });

    it('até 500 letras, contadas depois de aparar', async () => {
        const ok = await new SetRegistrationNotesUseCase(repo()).execute('reg-1', `  ${'x'.repeat(500)}  `);
        expect(ok.error).toBeUndefined();
        const r = repo();
        const long = await new SetRegistrationNotesUseCase(r).execute('reg-1', 'x'.repeat(501));
        expect(long.error).toBeInstanceOf(ValidationError);
        expect(long.error?.message).toBe('A observação pode ter até 500 letras.');
        expect(r.setNotes).not.toHaveBeenCalled();
    });

    it('valor que não é texto nem null → 400, sem gravar', async () => {
        const r = repo();
        const result = await new SetRegistrationNotesUseCase(r).execute('reg-1', 42);
        expect(result.error?.message).toBe(REGISTRATION_NOTES_MESSAGES.invalid);
        expect(r.setNotes).not.toHaveBeenCalled();
    });

    it('inscrição inexistente ou cancelada → 404', async () => {
        const result = await new SetRegistrationNotesUseCase(repo(false)).execute('reg-x', 'oi');
        expect(result.error).toBeInstanceOf(RegistrationNotFoundError);
    });
});
