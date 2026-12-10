import { describe, it, expect } from 'vitest';
import {
    MAX_OCCURRENCES,
    conflictMessage,
    findConflict,
    findScheduleConflicts,
    generateOccurrences,
    nowWallClock,
    overlaps,
    scheduleConflictMessage,
    type RoomOccupant,
} from '../room-availability.js';

const slot = (start: string, end: string) => ({ startTime: new Date(start),
endTime: new Date(end) });
const days = (list: { startTime: Date }[]) => list.map(o => o.startTime.toISOString().slice(0, 16));

describe('overlaps', () => {
    const a = slot('2026-10-05T08:00:00.000Z', '2026-10-05T12:00:00.000Z');

    it('encostar não é conflito (termina quando o outro começa)', () => {
        expect(overlaps(a, slot('2026-10-05T12:00:00.000Z', '2026-10-05T14:00:00.000Z'))).toBe(false);
        expect(overlaps(a, slot('2026-10-05T06:00:00.000Z', '2026-10-05T08:00:00.000Z'))).toBe(false);
    });

    it('um minuto de sobreposição já é conflito', () => {
        expect(overlaps(a, slot('2026-10-05T11:59:00.000Z', '2026-10-05T14:00:00.000Z'))).toBe(true);
        expect(overlaps(a, slot('2026-10-05T06:00:00.000Z', '2026-10-05T08:01:00.000Z'))).toBe(true);
    });

    it('contido e contendo são conflito', () => {
        expect(overlaps(a, slot('2026-10-05T09:00:00.000Z', '2026-10-05T10:00:00.000Z'))).toBe(true);
        expect(overlaps(a, slot('2026-10-04T00:00:00.000Z', '2026-10-06T00:00:00.000Z'))).toBe(true);
    });
});

describe('conflictMessage', () => {
    const base = { id: 'x',
startTime: new Date('2026-10-05T08:00:00.000Z'),
endTime: new Date('2026-10-05T12:00:00.000Z') };

    it('nomeia o tipo, o título e o horário "de parede"', () => {
        expect(conflictMessage({ ...base,
kind: 'COURSE',
title: 'Irrigação' })).toBe('Sala ocupada: Curso "Irrigação" em 05/10 08:00–12:00');
        expect(conflictMessage({ ...base,
kind: 'EVENT',
title: 'Feira' })).toBe('Sala ocupada: Evento "Feira" em 05/10 08:00–12:00');
        expect(conflictMessage({ ...base,
kind: 'MEETING',
title: 'Diretoria' })).toBe('Sala ocupada: Reunião "Diretoria" em 05/10 08:00–12:00');
    });

    it('mostra o dia do término quando é outro dia', () => {
        const o: RoomOccupant = { ...base,
kind: 'COURSE',
title: 'Curso longo',
endTime: new Date('2026-10-07T17:30:00.000Z') };
        expect(conflictMessage(o)).toBe('Sala ocupada: Curso "Curso longo" em 05/10 08:00–07/10 17:30');
    });

    it('até a meia-noite sai 24:00, sem o dia seguinte; passando dela, com o dia', () => {
        const night: RoomOccupant = { id: 'x',
            kind: 'COURSE',
            title: 'Noturno',
            startTime: new Date('2026-10-05T19:00:00.000Z'),
            endTime: new Date('2026-10-06T00:00:00.000Z') };
        expect(conflictMessage(night)).toBe('Sala ocupada: Curso "Noturno" em 05/10 19:00–24:00');
        expect(conflictMessage({ ...night,
            endTime: new Date('2026-10-06T02:00:00.000Z') })).toBe('Sala ocupada: Curso "Noturno" em 05/10 19:00–06/10 02:00');
    });
});

describe('findConflict', () => {
    const occupants: RoomOccupant[] = [
        { kind: 'COURSE',
id: 'c1',
title: 'A',
...slot('2026-10-05T08:00:00.000Z', '2026-10-05T12:00:00.000Z') },
        { kind: 'MEETING',
id: 'b1',
title: 'B',
...slot('2026-10-12T08:00:00.000Z', '2026-10-12T09:00:00.000Z') },
    ];

    it('devolve null quando nada sobrepõe', () => {
        expect(findConflict([slot('2026-10-05T12:00:00.000Z', '2026-10-05T13:00:00.000Z')], occupants)).toBeNull();
    });

    it('devolve o primeiro conflito na ordem das ocorrências', () => {
        const slots = [
            slot('2026-10-05T13:00:00.000Z', '2026-10-05T14:00:00.000Z'),
            slot('2026-10-12T08:30:00.000Z', '2026-10-12T10:00:00.000Z'),
        ];
        expect(findConflict(slots, occupants)?.id).toBe('b1');
    });
});

describe('generateOccurrences', () => {
    const first = slot('2026-10-05T08:00:00.000Z', '2026-10-05T10:00:00.000Z');

    it('sem repetição, só a própria', () => {
        expect(generateOccurrences(first).occurrences).toEqual([first]);
    });

    it('semanal até o dia final inclusive, mantendo a hora e a duração', () => {
        const r = generateOccurrences(first, { frequency: 'WEEKLY',
until: '2026-10-26' });
        expect(days(r.occurrences!)).toEqual(['2026-10-05T08:00', '2026-10-12T08:00', '2026-10-19T08:00', '2026-10-26T08:00']);
        expect(r.occurrences!.every(o => o.endTime.getTime() - o.startTime.getTime() === 2 * 60 * 60 * 1000)).toBe(true);
    });

    it('semanal com until no meio da semana para antes', () => {
        const r = generateOccurrences(first, { frequency: 'WEEKLY',
until: '2026-10-25' });
        expect(r.occurrences).toHaveLength(3);
    });

    it('mensal no mesmo dia do mês', () => {
        const r = generateOccurrences(slot('2026-01-15T19:00:00.000Z', '2026-01-15T21:00:00.000Z'), { frequency: 'MONTHLY',
until: '2026-04-15' });
        expect(days(r.occurrences!)).toEqual(['2026-01-15T19:00', '2026-02-15T19:00', '2026-03-15T19:00', '2026-04-15T19:00']);
    });

    it('mensal no dia 31 pula os meses sem esse dia', () => {
        const r = generateOccurrences(slot('2026-01-31T08:00:00.000Z', '2026-01-31T09:00:00.000Z'), { frequency: 'MONTHLY',
until: '2026-08-31' });
        expect(days(r.occurrences!)).toEqual([
            '2026-01-31T08:00',
            '2026-03-31T08:00',
            '2026-05-31T08:00',
            '2026-07-31T08:00',
            '2026-08-31T08:00',
        ]);
    });

    it('mensal no dia 29 inclui fevereiro só em ano bissexto', () => {
        const r = generateOccurrences(slot('2027-12-29T08:00:00.000Z', '2027-12-29T09:00:00.000Z'), { frequency: 'MONTHLY',
until: '2028-03-01' });
        expect(days(r.occurrences!)).toEqual(['2027-12-29T08:00', '2028-01-29T08:00', '2028-02-29T08:00']);
    });

    it(`aceita exatamente ${MAX_OCCURRENCES} ocorrências`, () => {
        // 05/10/2026 + 59 semanas = 22/11/2027
        const r = generateOccurrences(first, { frequency: 'WEEKLY',
until: '2027-11-22' });
        expect(r.error).toBeUndefined();
        expect(r.occurrences).toHaveLength(MAX_OCCURRENCES);
    });

    it(`recusa mais de ${MAX_OCCURRENCES} ocorrências`, () => {
        const r = generateOccurrences(first, { frequency: 'WEEKLY',
until: '2027-11-29' });
        expect(r.occurrences).toBeUndefined();
        expect(r.error?.message).toContain('60 ocorrências');
    });

    it('recusa repetição infinita sem travar (until muito distante)', () => {
        const r = generateOccurrences(first, { frequency: 'MONTHLY',
until: '9999-12-31' });
        expect(r.error?.message).toContain('60 ocorrências');
    });

    it('recusa until antes do início', () => {
        const r = generateOccurrences(first, { frequency: 'WEEKLY',
until: '2026-10-04' });
        expect(r.error?.message).toContain('terminar no dia do início ou depois');
    });

    it('recusa duração maior que o intervalo (ocorrências se sobreporiam)', () => {
        const long = slot('2026-10-05T08:00:00.000Z', '2026-10-13T08:00:00.000Z');
        const r = generateOccurrences(long, { frequency: 'WEEKLY',
until: '2026-10-20' });
        expect(r.error?.message).toContain('mais longa que o intervalo');
    });
});

describe('nowWallClock', () => {
    it('é o relógio de Brasília (UTC-3) rotulado em UTC', () => {
        expect(nowWallClock(new Date('2026-10-05T11:00:00.000Z')).toISOString()).toBe('2026-10-05T08:00:00.000Z');
    });
});

describe('findScheduleConflicts e scheduleConflictMessage (decisão 008, item 5)', () => {
    const at = (iso: string) => new Date(`${iso}:00.000Z`);
    const entry = (index: number, a: string, b: string, roomId = 'sala-1') => ({ index,
        startTime: at(a),
        endTime: at(b),
        roomId,
        roomName: roomId === 'sala-1' ? 'Auditório' : 'Sala 2' });
    const meeting = (id: string, a: string, b: string): RoomOccupant => ({ kind: 'MEETING',
        id,
        title: 'Diretoria',
        startTime: at(a),
        endTime: at(b) });

    it('encostado pode; sala livre no intervalo pode; dentro do horário não', () => {
        const entries = [entry(0, '2026-10-05T08:00', '2026-10-05T12:00'), entry(1, '2026-10-05T13:30', '2026-10-05T17:00')];
        const occupants = new Map([['sala-1', [meeting('m1', '2026-10-05T12:00', '2026-10-05T13:30')]]]);
        expect(findScheduleConflicts(entries, occupants)).toEqual([]);
        occupants.set('sala-1', [meeting('m2', '2026-10-05T10:00', '2026-10-05T11:00')]);
        const found = findScheduleConflicts(entries, occupants);
        expect(found).toHaveLength(1);
        expect(found[0].index).toBe(0);
    });

    it('reserva à noite no meio de um curso de três dias pode', () => {
        const entries = ['05', '06', '07'].map((d, i) => entry(i, `2026-10-${d}T08:00`, `2026-10-${d}T17:00`));
        const occupants = new Map([['sala-1', [meeting('m1', '2026-10-06T19:00', '2026-10-06T21:00')]]]);
        expect(findScheduleConflicts(entries, occupants)).toEqual([]);
    });

    it('cada sala só com os seus ocupantes; um conflito por (horário, ocupante), por início', () => {
        const entries = [entry(0, '2026-10-06T08:00', '2026-10-06T12:00', 'sala-2'), entry(1, '2026-10-05T08:00', '2026-10-05T12:00')];
        const occupants = new Map([
            ['sala-1', [meeting('b', '2026-10-05T11:00', '2026-10-05T12:00'), meeting('a', '2026-10-05T09:00', '2026-10-05T10:00')]],
            ['sala-2', [meeting('c', '2026-10-05T09:00', '2026-10-05T10:00')]],
        ]);
        expect(findScheduleConflicts(entries, occupants).map(c => [c.index, c.occupant.id])).toEqual([[1, 'a'], [1, 'b']]);
    });

    it('mensagem: até três, depois "E mais N horários com conflito."', () => {
        const conflicts = ['05', '06', '07', '08', '09'].map((d, i) => ({ ...entry(i, `2026-10-${d}T08:00`, `2026-10-${d}T12:00`),
            occupant: meeting(`m${i}`, `2026-10-${d}T10:00`, `2026-10-${d}T11:00`) }));
        const one = 'No dia 05/10, das 08:00 às 12:00, a sala Auditório está ocupada: Reunião "Diretoria" (05/10, 10:00–11:00).';
        expect(scheduleConflictMessage(conflicts.slice(0, 1))).toBe(one);
        const msg = scheduleConflictMessage(conflicts);
        expect(msg.startsWith(`${one} No dia 06/10`)).toBe(true);
        expect(msg.endsWith('(07/10, 10:00–11:00). E mais 2 horários com conflito.')).toBe(true);
        expect(scheduleConflictMessage(conflicts.slice(0, 4))).toMatch(/E mais 1 horário com conflito\.$/);
    });

    it('o mesmo horário com dois ocupantes sai uma vez só e conta como um horário', () => {
        const pair = (i: number, d: string) => [
            { ...entry(i, `2026-10-${d}T08:00`, `2026-10-${d}T12:00`),
                occupant: meeting(`a${i}`, `2026-10-${d}T08:00`, `2026-10-${d}T09:00`) },
            { ...entry(i, `2026-10-${d}T08:00`, `2026-10-${d}T12:00`),
                occupant: { ...meeting(`b${i}`, `2026-10-${d}T10:00`, `2026-10-${d}T11:00`),
                    kind: 'EVENT' as const,
                    title: 'Feira' } },
        ];
        const two = pair(0, '05');
        expect(scheduleConflictMessage(two)).toBe(
            'No dia 05/10, das 08:00 às 12:00, a sala Auditório está ocupada: '
            + 'Reunião "Diretoria" (05/10, 08:00–09:00) e Evento "Feira" (05/10, 10:00–11:00).',
        );
        // 4 horários (8 pares): três frases e "E mais 1 horário".
        const msg = scheduleConflictMessage([...two, ...pair(1, '06'), ...pair(2, '07'), ...pair(3, '08')]);
        expect(msg.match(/No dia/g)).toHaveLength(3);
        expect(msg).toMatch(/E mais 1 horário com conflito\.$/);
    });

    it('término à meia-noite sai como 24:00; ocupante que atravessa o dia mostra os dois dias', () => {
        const c = { ...entry(0, '2026-10-05T19:00', '2026-10-06T00:00'),
            occupant: { ...meeting('m', '2026-10-05T22:00', '2026-10-06T02:00'),
                kind: 'EVENT' as const,
                title: 'Festa' } };
        expect(scheduleConflictMessage([c])).toBe(
            'No dia 05/10, das 19:00 às 24:00, a sala Auditório está ocupada: Evento "Festa" (05/10 22:00–06/10 02:00).',
        );
    });
});
