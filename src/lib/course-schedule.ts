// Programação do curso (decisão 008): os horários (CourseSession), cada um num
// dia, com início, término e um lugar (sala do Sindicato ou local externo).
// Tudo aqui é puro: normaliza e valida o que veio do painel, calcula o plano
// (criar, atualizar, excluir) e os valores que o curso guarda derivados dos
// horários. Os horários são hora de parede (decisão 004).

import { stripAccents } from './text.js';
import {
    addWallDays,
    wallDateTime,
    wallDay,
    wallDayLabel,
    wallEndLabel,
    wallFromParts,
    wallHm,
} from './brasilia-time.js';
import type { SessionSnapshot } from '../ports/external/course-repository.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_SESSIONS = 500;
/** Do primeiro ao último dia, contando os dois. */
export const MAX_SCHEDULE_DAYS = 366;
export const PLACE_NAME_MIN = 2;
export const PLACE_NAME_MAX = 120;
export const PLACE_DESCRIPTION_MAX = 2000;

/**
 * - `DAILY`: todos na sala principal, um por dia em dias seguidos, com o mesmo
 *   início e término (HH:MM). Um horário só, ou nenhum, também.
 * - `CONTINUOUS`: dois ou mais na sala principal, cada um terminando quando o
 *   próximo começa (o corte na meia-noite da conversão).
 * - `BY_DAY`: o resto. Só nele as telas mostram a lista dia a dia.
 */
export type ScheduleKind = 'DAILY' | 'CONTINUOUS' | 'BY_DAY';

export type SessionSlot = {
    startTime: Date;
    endTime: Date;
    /** null = local externo. */
    roomId: string | null;
};

export type BlockEntry = {
    startTime: Date;
    endTime: Date;
    roomId: string;
};

const byStart = <T extends { startTime: Date }>(a: T, b: T) => a.startTime.getTime() - b.startTime.getTime();

/** Milissegundos desde a meia-noite (dos dígitos). */
const timeOfDay = (d: Date) => ((d.getTime() % DAY_MS) + DAY_MS) % DAY_MS;

/**
 * Os horários equivalentes a um bloco `startTime`–`endTime` numa sala: a mesma
 * regra da migration `20261209160100_course_sessions_fill` (decisão 008,
 * item 4). Um horário por dia, do dia do início ao do término, com a hora de
 * início e a de término; término com hora menor ou igual à do início vira o
 * bloco contínuo cortado na meia-noite, sem pedaço de duração zero. Término
 * antes ou igual ao início → nenhum.
 */
export function entriesFromBlock(startTime: Date, endTime: Date, roomId: string): BlockEntry[] {
    if (endTime.getTime() <= startTime.getTime()) return [];
    const firstDay = wallDay(startTime);
    const days = Math.round((Date.parse(`${wallDay(endTime)}T00:00:00.000Z`) - Date.parse(`${firstDay}T00:00:00.000Z`)) / DAY_MS);
    const sameHours = timeOfDay(endTime) > timeOfDay(startTime);
    const out: BlockEntry[] = [];
    for (let n = 0; n <= days; n++) {
        const dayStart = Date.parse(`${addWallDays(firstDay, n)}T00:00:00.000Z`);
        const s = sameHours ? dayStart + timeOfDay(startTime) : Math.max(startTime.getTime(), dayStart);
        const e = sameHours ? dayStart + timeOfDay(endTime) : Math.min(endTime.getTime(), dayStart + DAY_MS);
        if (e > s) {
            out.push({ startTime: new Date(s),
                endTime: new Date(e),
                roomId });
        }
    }
    return out;
}

/** Sala principal: a sala do primeiro horário em sala, pela ordem de início. null = nenhum em sala. */
export function mainRoomOf(sessions: SessionSlot[]): string | null {
    return [...sessions].sort(byStart).find(s => s.roomId !== null)?.roomId ?? null;
}

/** Formato da programação (decisão 008, item 6.3). */
export function scheduleKind(sessions: SessionSlot[], mainRoomId: string | null): ScheduleKind {
    if (sessions.length === 0) return 'DAILY';
    const sorted = [...sessions].sort(byStart);
    if (mainRoomId === null || sorted.some(s => s.roomId !== mainRoomId)) return 'BY_DAY';
    const firstDay = wallDay(sorted[0].startTime);
    const startHm = wallHm(sorted[0].startTime);
    const endHm = wallHm(sorted[0].endTime);
    const daily = sorted.every((s, i) =>
        wallDay(s.startTime) === addWallDays(firstDay, i) && wallHm(s.startTime) === startHm && wallHm(s.endTime) === endHm);
    if (daily) return 'DAILY';
    const continuous = sorted.every((s, i) => i === 0 || sorted[i - 1].endTime.getTime() === s.startTime.getTime());
    return continuous ? 'CONTINUOUS' : 'BY_DAY';
}

/** Soma dos horários em horas, com uma casa decimal (7,5 h = 7.5). */
export function scheduleHours(sessions: {
 startTime: Date;
endTime: Date 
}[]): number {
    const ms = sessions.reduce((sum, s) => sum + Math.max(0, s.endTime.getTime() - s.startTime.getTime()), 0);
    return Math.round((ms / (60 * 60 * 1000)) * 10) / 10;
}

/** Nome do local externo como a API grava: sem espaços nas pontas e sem espaços repetidos. */
export function normalizePlaceName(name: string): string {
    return name.replace(/\s+/g, ' ').trim();
}

/** "Mesmo lugar": minúsculo e sem acento (o `nameSearch` do banco). */
export function placeKey(name: string): string {
    return stripAccents(normalizePlaceName(name)).toLowerCase();
}

// ─── Entrada do painel e plano de gravação ─────────────────────────────────

/** Um horário como chega no corpo (`schedule[]`). */
export type CourseSessionInput = {
    /** Só no PATCH: horário que já existe. Sem id = novo. */
    id?: string | null;
    startTime: string;
    endTime: string;
    roomId?: string | null;
    externalPlace?: {
        name: string;
        description?: string | null;
    } | null;
};

/** Horário ativo já gravado do curso. */
export type ExistingSession = SessionSlot & {
    id: string;
    externalPlace: {
        id: string;
        name: string;
    } | null;
};

export type ScheduleRoom = {
    id: string;
    name: string;
    maxCapacity: number;
    isDeleted: boolean;
};

export type PlannedSession = {
    /** Posição no `schedule` enviado (o `index` do conflito). */
    index: number;
    /** Horário que já existe (atualiza ou fica); null = criar. */
    id: string | null;
    startTime: Date;
    endTime: Date;
    roomId: string | null;
    externalPlace: {
        name: string;
        description: string | null;
    } | null;
    /** Novo ou mudou: só estes passam pela checagem de sala (decisão 008, item 5). */
    changed: boolean;
};

export type SchedulePlan = {
    sessions: PlannedSession[];
    /** Horários ativos do curso que não vieram: marcados como excluídos. */
    removeIds: string[];
    /** O bloco derivado (item 2): menor início, maior término e a sala principal. */
    startTime: Date;
    endTime: Date;
    mainRoomId: string | null;
    /** Os locais externos do pedido, um por nome, com a descrição dada (null = não mexe). */
    externalPlaces: {
        name: string;
        description: string | null;
    }[];
};

export type PlanContext = {
    /** Horários ativos do curso (vazio na criação). */
    existing: ExistingSession[];
    /** As salas citadas no pedido, inclusive as excluídas. */
    rooms: Map<string, ScheduleRoom>;
    /**
     * Caminho de compatibilidade (item 6.2): horário sem `id` idêntico (início,
     * término e sala) a um que já existe fica como está.
     */
    matchIdentical?: boolean;
};

const horarioInvalido = wallDateTime('Horário');

const dayOf = (d: Date) => `No dia ${wallDayLabel(d)}`;
const spanOf = (s: Date, e: Date) => `das ${wallHm(s)} às ${wallEndLabel(e)}`;

function samePlace(
    a: {
 roomId: string | null;
externalPlace: { name: string } | null 
},
    b: {
 roomId: string | null;
externalPlace: { name: string } | null 
},
): boolean {
    if (a.roomId !== null || b.roomId !== null) return a.roomId === b.roomId;
    return !!a.externalPlace && !!b.externalPlace && placeKey(a.externalPlace.name) === placeKey(b.externalPlace.name);
}

/**
 * Os mesmos horários (id, início, fim, sala e lugar externo), em qualquer
 * ordem. Serve para ver, dentro da transação, se a programação que o plano
 * leu ainda é a gravada.
 */
export function sameSessions(a: SessionSnapshot[], b: SessionSnapshot[]): boolean {
    if (a.length !== b.length) return false;
    const key = (s: SessionSnapshot) => [s.id, s.startTime.getTime(), s.endTime.getTime(), s.roomId ?? '', s.externalPlaceId ?? ''].join('|');
    const keys = new Set(a.map(key));
    return keys.size === a.length && b.every(s => keys.has(key(s)));
}

/** Dias do primeiro ao último horário, contando os dois (0 = nenhum horário). */
export function spanDays(sessions: { startTime: Date }[]): number {
    if (!sessions.length) return 0;
    const days = sessions.map(s => Date.parse(`${wallDay(s.startTime)}T00:00:00.000Z`));
    return Math.round((Math.max(...days) - Math.min(...days)) / DAY_MS) + 1;
}

/**
 * Valida a programação na ordem da decisão 008 (item 6.1) e calcula o plano.
 * Mensagem de erro pronta para o 400, ou o plano.
 */
export function planSchedule(input: CourseSessionInput[], ctx: PlanContext): {
    error?: string;
    plan?: SchedulePlan;
} {
    if (input.length === 0) return { error: 'Adicione pelo menos um horário na programação.' };
    // Os limites só barram o que cresce: um curso que já passa deles (convertido
    // de um bloco longo) continua editável enquanto não aumentar.
    if (input.length > MAX_SESSIONS && input.length > ctx.existing.length) {
        return { error: `A programação aceita até ${MAX_SESSIONS} horários.` };
    }

    // Formato da data e hora (decisão 004).
    for (const e of input) {
        if (!horarioInvalido.safeParse(e.startTime).success || !horarioInvalido.safeParse(e.endTime).success) {
            return { error: 'Horário inválido: use data e hora no formato AAAA-MM-DDTHH:MM:00.000Z (hora de Brasília).' };
        }
    }
    const slots = input.map(e => ({ startTime: new Date(e.startTime),
        endTime: new Date(e.endTime) }));

    for (const s of slots) {
        if (s.endTime.getTime() <= s.startTime.getTime()) {
            return { error: `${dayOf(s.startTime)}, o horário que começa às ${wallHm(s.startTime)} precisa terminar depois do início.` };
        }
    }
    for (const s of slots) {
        const midnight = wallFromParts(addWallDays(wallDay(s.startTime), 1), '00:00');
        if (s.endTime.getTime() > midnight.getTime()) {
            return { error: `${dayOf(s.startTime)}, o horário das ${wallHm(s.startTime)} passa da meia-noite: divida em dois, um em cada dia.` };
        }
    }

    const places = input.map((e) => {
        const roomId = typeof e.roomId === 'string' && e.roomId.trim() ? e.roomId.trim() : null;
        const external = e.externalPlace ?? null;
        return { roomId,
            external };
    });
    for (let i = 0; i < input.length; i++) {
        const { roomId, external } = places[i];
        if ((roomId === null) === (external === null)) {
            return { error: `${dayOf(slots[i].startTime)}, ${spanOf(slots[i].startTime, slots[i].endTime)}: escolha uma sala do Sindicato ou um local externo.` };
        }
    }

    // Novo ou mudou (mesmo id com início, término e lugar iguais = não mudou).
    const existingById = new Map(ctx.existing.map(s => [s.id, s]));
    const used = new Set<string>();
    const ids: (string | null)[] = input.map(e => (typeof e.id === 'string' && e.id ? e.id : null));
    const changed: boolean[] = input.map((e, i) => {
        const id = ids[i];
        const old = id ? existingById.get(id) : undefined;
        if (!old) return true;
        const place = { roomId: places[i].roomId,
            externalPlace: places[i].external };
        return old.startTime.getTime() !== slots[i].startTime.getTime()
            || old.endTime.getTime() !== slots[i].endTime.getTime()
            || !samePlace(old, place);
    });
    if (ctx.matchIdentical) {
        ids.forEach(id => id && used.add(id));
        for (let i = 0; i < input.length; i++) {
            if (ids[i] || places[i].roomId === null) continue;
            const twin = ctx.existing.find(s =>
                !used.has(s.id)
                && s.roomId === places[i].roomId
                && s.startTime.getTime() === slots[i].startTime.getTime()
                && s.endTime.getTime() === slots[i].endTime.getTime());
            if (twin) {
                ids[i] = twin.id;
                changed[i] = false;
                used.add(twin.id);
            }
        }
    }

    // Sala que não existe ou foi excluída: só no horário novo ou que mudou.
    for (let i = 0; i < input.length; i++) {
        const roomId = places[i].roomId;
        if (roomId === null || !changed[i]) continue;
        const room = ctx.rooms.get(roomId);
        if (!room || room.isDeleted) {
            return { error: `${dayOf(slots[i].startTime)}, ${spanOf(slots[i].startTime, slots[i].endTime)}: a sala escolhida não existe ou foi excluída.` };
        }
    }

    // Locais externos: nome, descrição e a mesma descrição para o mesmo lugar.
    const externals = new Map<string, {
        name: string;
        description: string | null;
    }>();
    const normalized = places.map(p => {
        if (!p.external) return null;
        const name = normalizePlaceName(typeof p.external.name === 'string' ? p.external.name : '');
        const description = typeof p.external.description === 'string' && p.external.description.trim()
            ? p.external.description.trim()
            : null;
        return { name,
            description };
    });
    for (const n of normalized) {
        if (n && (n.name.length < PLACE_NAME_MIN || n.name.length > PLACE_NAME_MAX)) {
            return { error: `Dê um nome ao local externo (de ${PLACE_NAME_MIN} a ${PLACE_NAME_MAX} letras).` };
        }
    }
    for (const n of normalized) {
        if (n?.description && n.description.length > PLACE_DESCRIPTION_MAX) {
            return { error: 'A descrição do local externo passa de 2.000 letras.' };
        }
    }
    for (const n of normalized) {
        if (!n) continue;
        const key = placeKey(n.name);
        const seen = externals.get(key);
        if (!seen) {
            externals.set(key, { ...n });
            continue;
        }
        if (n.description && seen.description && n.description !== seen.description) {
            return { error: `O local externo "${seen.name}" aparece com duas descrições diferentes. Deixe uma só.` };
        }
        seen.description ??= n.description;
    }

    // Horários do mesmo curso não se sobrepõem, nem em lugares diferentes.
    const order = slots.map((s, i) => ({ ...s,
        i })).sort(byStart);
    for (let k = 1; k < order.length; k++) {
        const a = order[k - 1];
        const b = order[k];
        if (a.endTime.getTime() > b.startTime.getTime()) {
            return {
                error: `Dois horários se sobrepõem no dia ${wallDayLabel(a.startTime)}: `
                    + `${wallHm(a.startTime)}–${wallEndLabel(a.endTime)} e ${wallHm(b.startTime)}–${wallEndLabel(b.endTime)}.`,
            };
        }
    }

    // `id` que não é horário ativo deste curso (ou que veio duas vezes).
    const seenIds = new Set<string>();
    for (let i = 0; i < input.length; i++) {
        const raw = typeof input[i].id === 'string' && input[i].id ? input[i].id as string : null;
        if (!raw) continue;
        if (!existingById.has(raw) || seenIds.has(raw)) {
            return { error: 'Um dos horários não pertence a este curso. Recarregue a página e tente de novo.' };
        }
        seenIds.add(raw);
    }

    const first = order[0];
    const last = order.reduce((m, s) => (s.endTime.getTime() > m.endTime.getTime() ? s : m), order[0]);
    const firstDay = Date.parse(`${wallDay(first.startTime)}T00:00:00.000Z`);
    const lastDay = Date.parse(`${wallDay(order[order.length - 1].startTime)}T00:00:00.000Z`);
    const span = Math.round((lastDay - firstDay) / DAY_MS) + 1;
    if (span > MAX_SCHEDULE_DAYS && span > spanDays(ctx.existing)) {
        return { error: 'A programação passa de um ano. Confira as datas.' };
    }

    const sessions: PlannedSession[] = input.map((_, i) => ({
        index: i,
        id: ids[i],
        startTime: slots[i].startTime,
        endTime: slots[i].endTime,
        roomId: places[i].roomId,
        externalPlace: normalized[i]
            ? { name: externals.get(placeKey(normalized[i]!.name))!.name,
                description: normalized[i]!.description }
            : null,
        changed: changed[i],
    }));
    const kept = new Set(sessions.map(s => s.id).filter((id): id is string => id !== null));
    return {
        plan: {
            sessions,
            removeIds: ctx.existing.filter(s => !kept.has(s.id)).map(s => s.id),
            startTime: first.startTime,
            endTime: last.endTime,
            mainRoomId: mainRoomOf(sessions),
            externalPlaces: [...externals.values()],
        },
    };
}
