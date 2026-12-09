// Ocupação das salas: cursos e reservas (eventos/reuniões) dividem a mesma agenda.
// Todos os horários são hora "de parede" de Brasília rotulada em UTC (como o
// painel grava os cursos), então os campos UTC já são o relógio de Terra Roxa.
import { ValidationError } from '../errors/validation.js';
import type { RoomOccupant, RoomOccupantKind } from '../ports/external/room-booking-repository.js';
import { wallDay, wallDayLabel, wallEndLabel, wallHm } from '../lib/brasilia-time.js';

export type { RoomOccupant, RoomOccupantKind };

export type TimeSlot = {
    startTime: Date;
    endTime: Date;
};

export type RepeatRule = {
    frequency: 'WEEKLY' | 'MONTHLY';
    /** Último dia (inclusive), "AAAA-MM-DD". */
    until: string;
};

export const MAX_OCCURRENCES = 60;

export const OCCUPANT_KIND_LABEL: Record<RoomOccupantKind, string> = {
    COURSE: 'Curso',
    EVENT: 'Evento',
    MEETING: 'Reunião',
};

/** "Agora" no mesmo formato dos horários gravados (relógio de Brasília com Z, decisão 004). */
export { nowWallClock } from '../lib/brasilia-time.js';

/** Sobreposição estrita: encostar (um termina quando o outro começa) é permitido. */
export function overlaps(a: TimeSlot, b: TimeSlot): boolean {
    return a.startTime.getTime() < b.endTime.getTime() && a.endTime.getTime() > b.startTime.getTime();
}

/** Primeiro ocupante (na ordem recebida) que sobrepõe algum dos horários. */
export function findConflict(slots: TimeSlot[], occupants: RoomOccupant[]): RoomOccupant | null {
    for (const slot of slots) {
        const hit = occupants.find(o => overlaps(slot, o));
        if (hit) return hit;
    }
    return null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Termina no dia em que começa: no mesmo dia, ou à meia-noite seguinte (o
 * "24:00" da decisão 004), sem passar de 24 horas.
 */
function endsSameDay(o: TimeSlot): boolean {
    return wallDay(o.endTime) === wallDay(o.startTime)
        || (wallHm(o.endTime) === '00:00' && o.endTime.getTime() - o.startTime.getTime() <= DAY_MS);
}

/**
 * 'Sala ocupada: Curso "X" em 05/10 08:00–12:00'. Até a meia-noite sai
 * "05/10 19:00–24:00"; o dia do término só aparece quando o horário passa dela.
 */
export function conflictMessage(o: RoomOccupant): string {
    const end = endsSameDay(o) ? wallEndLabel(o.endTime) : `${wallDayLabel(o.endTime)} ${wallHm(o.endTime)}`;
    return `Sala ocupada: ${OCCUPANT_KIND_LABEL[o.kind]} "${o.title}" em ${wallDayLabel(o.startTime)} ${wallHm(o.startTime)}–${end}`;
}

/** Horário em sala da programação de um curso, a conferir (decisão 008, item 5). */
export type ScheduleEntryToCheck = {
    /** Posição no `schedule` enviado. */
    index: number;
    startTime: Date;
    endTime: Date;
    roomId: string;
    roomName: string;
};

/** Um horário da programação × quem já ocupa a sala nele. */
export type ScheduleConflict = ScheduleEntryToCheck & { occupant: RoomOccupant };

/**
 * Todos os conflitos dos horários com os ocupantes das salas (sobreposição
 * estrita: encostar pode), na ordem dos horários e, dentro de um horário, dos
 * ocupantes.
 */
export function findScheduleConflicts(
    entries: ScheduleEntryToCheck[],
    occupantsByRoom: Map<string, RoomOccupant[]>,
): ScheduleConflict[] {
    const out: ScheduleConflict[] = [];
    const ordered = [...entries].sort((a, b) => a.startTime.getTime() - b.startTime.getTime() || a.index - b.index);
    for (const entry of ordered) {
        const occupants = [...(occupantsByRoom.get(entry.roomId) ?? [])]
            .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
        for (const occupant of occupants) {
            if (overlaps(entry, occupant)) {
                out.push({ ...entry,
                    occupant });
            }
        }
    }
    return out;
}

/** "06/10, 10:00–11:00" (ou "05/10 19:00–06/10 02:00" quando atravessa o dia). */
function occupantSpan(o: RoomOccupant): string {
    return endsSameDay(o)
        ? `${wallDayLabel(o.startTime)}, ${wallHm(o.startTime)}–${wallEndLabel(o.endTime)}`
        : `${wallDayLabel(o.startTime)} ${wallHm(o.startTime)}–${wallDayLabel(o.endTime)} ${wallHm(o.endTime)}`;
}

/** "a", "a e b", "a, b e c". */
function joinPt(items: string[]): string {
    return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

/** Quantos horários com conflito a mensagem mostra; o resto vai em "E mais N…". */
export const CONFLICTS_IN_MESSAGE = 3;

/**
 * 'No dia 06/10, das 08:00 às 12:00, a sala Auditório está ocupada: Reunião
 * "Diretoria" (06/10, 10:00–11:00).' — uma frase por **horário** (com dois
 * ocupantes no mesmo horário: 'Reunião "A" (…) e Evento "B" (…)'), até três,
 * separadas por espaço, e "E mais N horários com conflito." contando os
 * horários distintos que sobraram. O `conflicts[]` da resposta continua com
 * um item por (horário, ocupante).
 */
export function scheduleConflictMessage(conflicts: ScheduleConflict[]): string {
    const byEntry = new Map<number, ScheduleConflict[]>();
    for (const c of conflicts) byEntry.set(c.index, [...(byEntry.get(c.index) ?? []), c]);
    const entries = [...byEntry.values()];
    const parts = entries.slice(0, CONFLICTS_IN_MESSAGE).map(list => {
        const c = list[0];
        const who = joinPt(list.map(x => `${OCCUPANT_KIND_LABEL[x.occupant.kind]} "${x.occupant.title}" (${occupantSpan(x.occupant)})`));
        return `No dia ${wallDayLabel(c.startTime)}, das ${wallHm(c.startTime)} às ${wallEndLabel(c.endTime)}, `
            + `a sala ${c.roomName} está ocupada: ${who}.`;
    });
    const rest = entries.length - CONFLICTS_IN_MESSAGE;
    if (rest > 0) parts.push(`E mais ${rest} ${rest === 1 ? 'horário' : 'horários'} com conflito.`);
    return parts.join(' ');
}

/**
 * Ocorrências de uma reserva. Sem repetição, só a própria. Semanal: a cada 7
 * dias; mensal: mesmo dia do mês (mês sem esse dia, ex. 31, é pulado). Vai até
 * o dia `until` inclusive, no máximo MAX_OCCURRENCES.
 */
export function generateOccurrences(
    first: TimeSlot,
    repeat?: RepeatRule | null,
): {
 error?: ValidationError;
occurrences?: TimeSlot[] 
} {
    if (!repeat) return { occurrences: [first] };

    const firstDay = first.startTime.toISOString().slice(0, 10);
    if (repeat.until < firstDay) {
        return { error: new ValidationError('A repetição precisa terminar no dia do início ou depois.') };
    }

    const duration = first.endTime.getTime() - first.startTime.getTime();
    const occurrences: TimeSlot[] = [];
    const s = first.startTime;
    const push = (start: Date) => occurrences.push({ startTime: start,
        endTime: new Date(start.getTime() + duration) });

    for (let k = 0; ; k++) {
        let start: Date;
        if (repeat.frequency === 'WEEKLY') {
            start = new Date(s.getTime() + k * 7 * 24 * 60 * 60 * 1000);
        } else {
            start = new Date(Date.UTC(
                s.getUTCFullYear(),
                s.getUTCMonth() + k,
                s.getUTCDate(),
                s.getUTCHours(),
                s.getUTCMinutes(),
                s.getUTCSeconds(),
                s.getUTCMilliseconds(),
            ));
            // Date.UTC "transborda" o dia 31 para o mês seguinte: esse mês não tem o dia.
            if (start.getUTCDate() !== s.getUTCDate()) {
                // Ainda precisa parar quando o mês alvo passou de `until`.
                const monthStart = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k, 1));
                if (monthStart.toISOString().slice(0, 10) > repeat.until) break;
                continue;
            }
        }
        if (start.toISOString().slice(0, 10) > repeat.until) break;
        if (occurrences.length >= MAX_OCCURRENCES) {
            return {
                error: new ValidationError(`A repetição passa de ${MAX_OCCURRENCES} ocorrências. Escolha uma data final mais próxima.`),
            };
        }
        push(start);
    }

    // Duração maior que o intervalo: as próprias ocorrências se sobreporiam.
    for (let i = 1; i < occurrences.length; i++) {
        if (overlaps(occurrences[i - 1], occurrences[i])) {
            return { error: new ValidationError('A reserva é mais longa que o intervalo da repetição.') };
        }
    }
    return { occurrences };
}
