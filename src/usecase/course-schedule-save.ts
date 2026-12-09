// Gravação da programação do curso (decisão 008, itens 5, 6.1, 6.2 e 6.8),
// comum à criação e à edição: valida, resolve os locais externos, confere as
// vagas e monta o pedido do `saveWithSchedule`.
import type {
    CourseRepository,
    CourseScheduleSave,
    CourseScheduleSaved,
    ScheduleWrite,
} from '../ports/external/course-repository.js';
import type { ExternalPlaceRepository } from '../ports/external/external-place-repository.js';
import type { RoomRepository } from '../ports/external/room-repository.js';
import type { RoomOccupantKind } from '../ports/external/room-booking-repository.js';
import {
    entriesFromBlock,
    placeKey,
    planSchedule,
    type CourseSessionInput,
    type ExistingSession,
    type SchedulePlan,
    type ScheduleRoom,
} from '../lib/course-schedule.js';
import { findScheduleConflicts, scheduleConflictMessage, type ScheduleConflict } from './room-availability.js';

export const SCHEDULE_REQUIRED = 'Informe a programação do curso.';
export const SEATS_INVALID = 'As vagas precisam ser um número inteiro maior que zero.';
export const SEATS_MAX = 'As vagas vão até 10.000.';
export const SEATS_LIMIT = 10_000;
export const SEATS_REQUIRED = 'Informe o número de vagas: o curso não usa sala do Sindicato.';
export const BY_DAY_OLD_FORM = 'Este curso tem programação por dia. Recarregue a página (Ctrl+F5) para editar a programação.';
/** 409: outra tela gravou a programação do curso depois que esta a leu. */
export const SCHEDULE_STALE = 'A programação deste curso foi alterada em outra tela enquanto você editava. '
    + 'Recarregue a página (F5) e confira os horários antes de salvar de novo.';

export const seatsShortMessage = (enrolled: number, seats: number) =>
    `O curso já tem ${enrolled} inscritos e ficaria com ${seats} vagas. Aumente as vagas ou escolha outra sala.`;

/** Mensagem do `seats` inválido; null = ausente, nulo ou válido. */
export function seatsError(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return SEATS_INVALID;
    if (value > SEATS_LIMIT) return SEATS_MAX;
    return null;
}

/** Um item de `conflicts[]` na resposta (decisão 008, item 5). Hora de parede em ISO. */
export type CourseConflict = {
    index: number;
    startTime: string;
    endTime: string;
    roomId: string;
    roomName: string;
    occupant: {
        kind: RoomOccupantKind;
        id: string;
        title: string;
        startTime: string;
        endTime: string;
    };
};

export function toConflictBody(c: ScheduleConflict): CourseConflict {
    return {
        index: c.index,
        startTime: c.startTime.toISOString(),
        endTime: c.endTime.toISOString(),
        roomId: c.roomId,
        roomName: c.roomName,
        occupant: {
            kind: c.occupant.kind,
            id: c.occupant.id,
            title: c.occupant.title,
            startTime: c.occupant.startTime.toISOString(),
            endTime: c.occupant.endTime.toISOString(),
        },
    };
}

/** Os horários do bloco antigo (`roomId` + `startTime` + `endTime`) como entrada da programação. */
export function blockAsSchedule(startTime: Date, endTime: Date, roomId: string): CourseSessionInput[] {
    return entriesFromBlock(startTime, endTime, roomId).map(e => ({
        startTime: e.startTime.toISOString(),
        endTime: e.endTime.toISOString(),
        roomId: e.roomId,
    }));
}

export type PreparedSchedule = {
    plan: SchedulePlan;
    rooms: Map<string, ScheduleRoom>;
};

/** Busca as salas citadas (inclusive excluídas) e valida a programação (item 6.1). */
export async function prepareSchedule(
    rooms: RoomRepository,
    input: CourseSessionInput[],
    existing: ExistingSession[],
    matchIdentical = false,
): Promise<{
    error?: string;
    prepared?: PreparedSchedule;
}> {
    const ids = [...new Set(input
        .map(e => (typeof e?.roomId === 'string' ? e.roomId.trim() : ''))
        .filter(Boolean))];
    const found = await rooms.findByIds(ids);
    const map = new Map<string, ScheduleRoom>(found.map(r => [r.id, { id: r.id,
        name: r.name,
        maxCapacity: r.maxCapacity,
        isDeleted: r.isDeleted }]));
    const r = planSchedule(input, { existing,
        rooms: map,
        matchIdentical });
    if (r.error || !r.plan) return { error: r.error ?? SCHEDULE_REQUIRED };
    return { prepared: { plan: r.plan,
        rooms: map } };
}

/**
 * Procura ou cria cada local externo do plano (fora da transação: um P2002 lá
 * dentro abortaria a gravação). Devolve o id por nome e as descrições a trocar
 * dos lugares que já existiam (descrição com texto substitui; vazia não apaga).
 */
export async function resolvePlaces(places: ExternalPlaceRepository, plan: SchedulePlan): Promise<{
    ids: Map<string, string>;
    descriptions: {
        id: string;
        description: string;
    }[];
}> {
    const ids = new Map<string, string>();
    const descriptions: {
        id: string;
        description: string;
    }[] = [];
    for (const p of plan.externalPlaces) {
        const ref = await places.findOrCreate(p.name, p.description);
        ids.set(placeKey(p.name), ref.id);
        if (!ref.created && p.description && p.description !== ref.description) {
            descriptions.push({ id: ref.id,
                description: p.description });
        }
    }
    return { ids,
        descriptions };
}

/** O que o `saveWithSchedule` grava dos horários, e os horários em sala a conferir. */
export function scheduleWrite(
    prepared: PreparedSchedule,
    placeIds: Map<string, string>,
    descriptions: {
        id: string;
        description: string;
    }[],
): ScheduleWrite {
    const { plan } = prepared;
    return {
        sessions: plan.sessions.map(s => ({
            id: s.id,
            startTime: s.startTime,
            endTime: s.endTime,
            roomId: s.roomId,
            externalPlaceId: s.externalPlace ? placeIds.get(placeKey(s.externalPlace.name)) ?? null : null,
            changed: s.changed,
        })),
        removeIds: plan.removeIds,
        placeDescriptions: descriptions,
        check: plan.sessions
            .filter(s => s.changed && s.roomId !== null)
            .map(s => ({ index: s.index,
                startTime: s.startTime,
                endTime: s.endTime,
                roomId: s.roomId! })),
    };
}

/** A guarda do conflito: os horários a conferir × os ocupantes de cada sala. */
export function conflictGuard(prepared: PreparedSchedule, write: ScheduleWrite) {
    const entries = write.check.map(c => ({ ...c,
        roomName: prepared.rooms.get(c.roomId)?.name ?? '' }));
    return (occupants: Parameters<typeof findScheduleConflicts>[1]) => findScheduleConflicts(entries, occupants);
}

/** O resultado da gravação, já com o erro pronto para a resposta. */
export type SaveOutcome =
    | { courseId: string }
    | {
 conflicts: CourseConflict[];
        message: string 
}
    | { seatsShort: string }
    | { notFound: true }
    | { stale: true };

export async function saveCourseSchedule(
    repo: CourseRepository,
    save: CourseScheduleSave<ScheduleConflict>,
): Promise<SaveOutcome> {
    const saved: CourseScheduleSaved<ScheduleConflict> = await repo.saveWithSchedule(save);
    if ('result' in saved) return { courseId: saved.result.id };
    if ('conflicts' in saved) {
        return { conflicts: saved.conflicts.map(toConflictBody),
            message: scheduleConflictMessage(saved.conflicts) };
    }
    if ('seatsShort' in saved) return { seatsShort: seatsShortMessage(saved.seatsShort.enrolled, saved.seatsShort.seats) };
    if ('stale' in saved) return { stale: true };
    return { notFound: true };
}
