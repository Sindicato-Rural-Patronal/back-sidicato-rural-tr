import type { RegistrationRepository } from '../ports/external/registration-repository.js';
import { RegistrationNotFoundError } from '../errors/not-found.js';
import { ValidationError } from '../errors/validation.js';

// Observação da equipe na inscrição (SR-197): texto livre, só no painel.

export const REGISTRATION_NOTES_MAX = 500;

export const REGISTRATION_NOTES_MESSAGES = {
    tooLong: `A observação pode ter até ${REGISTRATION_NOTES_MAX} letras.`,
    invalid: 'Informe a observação como texto, ou null para apagar.',
} as const;

/**
 * Pontas aparadas; vazio (ou só espaços) vira null. As quebras de linha e os
 * espaços do meio ficam como digitados. `undefined` quando o valor não é texto
 * nem null.
 */
export function normalizeRegistrationNotes(value: unknown): string | null | undefined {
    if (value === null) return null;
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
}

/** Grava (ou apaga, com null ou "") a observação de uma inscrição ativa. */
export class SetRegistrationNotesUseCase {
    constructor(private readonly registrationRepository: Pick<RegistrationRepository, 'setNotes'>) {}

    async execute(id: string, notes: unknown): Promise<{
        error?: Error;
        registration?: {
            id: string;
            notes: string | null;
        };
    }> {
        const value = normalizeRegistrationNotes(notes);
        if (value === undefined) return { error: new ValidationError(REGISTRATION_NOTES_MESSAGES.invalid) };
        if (value !== null && value.length > REGISTRATION_NOTES_MAX) {
            return { error: new ValidationError(REGISTRATION_NOTES_MESSAGES.tooLong) };
        }
        const updated = await this.registrationRepository.setNotes(id, value);
        if (!updated) return { error: new RegistrationNotFoundError() };
        return { registration: { id: updated.id,
            notes: updated.notes } };
    }
}
