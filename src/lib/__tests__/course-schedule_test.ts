import { describe, expect, it } from 'vitest';
import {
    sameSessions,
    spanDays,
    entriesFromBlock,
    mainRoomOf,
    normalizePlaceName,
    placeKey,
    planSchedule,
    scheduleHours,
    scheduleKind,
    type CourseSessionInput,
    type ExistingSession,
    type PlanContext,
    type ScheduleRoom,
} from '../course-schedule.js';

const w = (s: string) => new Date(`${s}:00.000Z`);
const iso = (s: string) => `${s}:00.000Z`;
const show = (es: {
    startTime: Date;
    endTime: Date;
}[]) => es.map(e => `${e.startTime.toISOString().slice(0, 16)} → ${e.endTime.toISOString().slice(0, 16)}`);

const SALA = 'sala-1';
const OUTRA = 'sala-2';

describe('entriesFromBlock (os casos do ensaio e do teste da migration)', () => {
    it('1 dia: o horário idêntico', () => {
        expect(show(entriesFromBlock(w('2026-10-05T08:00'), w('2026-10-05T17:00'), SALA))).toEqual([
            '2026-10-05T08:00 → 2026-10-05T17:00',
        ]);
    });

    it('3 dias com o mesmo horário: um por dia', () => {
        expect(show(entriesFromBlock(w('2026-10-05T08:00'), w('2026-10-07T17:00'), SALA))).toEqual([
            '2026-10-05T08:00 → 2026-10-05T17:00',
            '2026-10-06T08:00 → 2026-10-06T17:00',
            '2026-10-07T08:00 → 2026-10-07T17:00',
        ]);
    });

    it('horário que vira a meia-noite (19:00 → 17:00): o bloco cortado', () => {
        expect(show(entriesFromBlock(w('2026-10-05T19:00'), w('2026-10-07T17:00'), SALA))).toEqual([
            '2026-10-05T19:00 → 2026-10-06T00:00',
            '2026-10-06T00:00 → 2026-10-07T00:00',
            '2026-10-07T00:00 → 2026-10-07T17:00',
        ]);
    });

    it('término com a mesma hora do início (08:00 → 08:00): o bloco cortado', () => {
        expect(show(entriesFromBlock(w('2026-10-05T08:00'), w('2026-10-06T08:00'), SALA))).toEqual([
            '2026-10-05T08:00 → 2026-10-06T00:00',
            '2026-10-06T00:00 → 2026-10-06T08:00',
        ]);
    });

    it('término às 00:00: sem pedaço de duração zero', () => {
        expect(show(entriesFromBlock(w('2026-10-05T08:00'), w('2026-10-07T00:00'), SALA))).toEqual([
            '2026-10-05T08:00 → 2026-10-06T00:00',
            '2026-10-06T00:00 → 2026-10-07T00:00',
        ]);
    });

    it('término antes ou igual ao início: nenhum horário', () => {
        expect(entriesFromBlock(w('2026-10-05T17:00'), w('2026-10-05T08:00'), SALA)).toEqual([]);
        expect(entriesFromBlock(w('2026-10-05T08:00'), w('2026-10-05T08:00'), SALA)).toEqual([]);
    });

    it('60 dias: 60 horários na sala', () => {
        const es = entriesFromBlock(w('2026-10-01T08:00'), w('2026-11-29T12:00'), SALA);
        expect(es).toHaveLength(60);
        expect(es.every(e => e.roomId === SALA)).toBe(true);
        expect(show(es.slice(-1))).toEqual(['2026-11-29T08:00 → 2026-11-29T12:00']);
    });
});

describe('scheduleKind', () => {
    const s = (a: string, b: string, roomId: string | null = SALA) => ({ startTime: w(a),
        endTime: w(b),
        roomId });

    it('sem horário, um horário só ou um por dia no mesmo horário: DAILY', () => {
        expect(scheduleKind([], SALA)).toBe('DAILY');
        expect(scheduleKind([s('2026-10-05T08:00', '2026-10-05T17:00')], SALA)).toBe('DAILY');
        expect(scheduleKind([
            s('2026-10-06T08:00', '2026-10-06T17:00'),
            s('2026-10-05T08:00', '2026-10-05T17:00'),
        ], SALA)).toBe('DAILY');
    });

    it('o bloco cortado na meia-noite: CONTINUOUS', () => {
        const cortado = entriesFromBlock(w('2026-10-05T19:00'), w('2026-10-07T17:00'), SALA);
        expect(scheduleKind(cortado, SALA)).toBe('CONTINUOUS');
    });

    it('dia pulado, horário diferente, outra sala ou local externo: BY_DAY', () => {
        expect(scheduleKind([s('2026-10-05T08:00', '2026-10-05T17:00'), s('2026-10-07T08:00', '2026-10-07T17:00')], SALA)).toBe('BY_DAY');
        expect(scheduleKind([s('2026-10-05T08:00', '2026-10-05T12:00'), s('2026-10-06T08:00', '2026-10-06T17:00')], SALA)).toBe('BY_DAY');
        expect(scheduleKind([s('2026-10-05T08:00', '2026-10-05T12:00'), s('2026-10-05T13:30', '2026-10-05T17:00')], SALA)).toBe('BY_DAY');
        expect(scheduleKind([s('2026-10-05T08:00', '2026-10-05T17:00'), s('2026-10-06T08:00', '2026-10-06T17:00', OUTRA)], SALA)).toBe('BY_DAY');
        expect(scheduleKind([s('2026-10-05T08:00', '2026-10-05T17:00', null)], null)).toBe('BY_DAY');
    });
});

describe('scheduleHours e sala principal', () => {
    it('soma em horas com uma casa', () => {
        expect(scheduleHours([
            { startTime: w('2026-10-05T08:00'),
                endTime: w('2026-10-05T12:00') },
            { startTime: w('2026-10-05T13:30'),
                endTime: w('2026-10-05T17:00') },
        ])).toBe(7.5);
        expect(scheduleHours([])).toBe(0);
    });

    it('sala principal = a do primeiro horário em sala; todo externo = null', () => {
        expect(mainRoomOf([
            { startTime: w('2026-10-06T08:00'),
                endTime: w('2026-10-06T12:00'),
                roomId: OUTRA },
            { startTime: w('2026-10-05T08:00'),
                endTime: w('2026-10-05T12:00'),
                roomId: null },
        ])).toBe(OUTRA);
        expect(mainRoomOf([{ startTime: w('2026-10-05T08:00'),
            endTime: w('2026-10-05T12:00'),
            roomId: null }])).toBeNull();
    });

    it('nome do local: espaços juntados; chave sem acento nem maiúscula', () => {
        expect(normalizePlaceName('  Sítio   São João ')).toBe('Sítio São João');
        expect(placeKey('Sítio São João')).toBe(placeKey('sitio  sao joao'));
    });
});

const rooms = (...list: Partial<ScheduleRoom>[]) => new Map(list.map(r => [r.id!, {
    name: 'AUDITORIO',
    maxCapacity: 30,
    isDeleted: false,
    ...r,
} as ScheduleRoom]));

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
    existing: [],
    rooms: rooms({ id: SALA }, { id: OUTRA,
        name: 'SALA 1',
        maxCapacity: 10 }),
    ...over,
});

const entry = (a: string, b: string, place: Partial<CourseSessionInput> = { roomId: SALA }): CourseSessionInput => ({
    startTime: iso(a),
    endTime: iso(b),
    ...place,
});

const errorOf = (input: CourseSessionInput[], c: PlanContext = ctx()) => planSchedule(input, c).error;

describe('planSchedule: validações na ordem da decisão (item 6.1)', () => {
    it('programação vazia e mais de 500 horários', () => {
        expect(errorOf([])).toBe('Adicione pelo menos um horário na programação.');
        const muitos = Array.from({ length: 501 }, () => entry('2026-10-05T08:00', '2026-10-05T09:00'));
        expect(errorOf(muitos)).toBe('A programação aceita até 500 horários.');
    });

    it('formato da data e hora (com fuso é recusado)', () => {
        expect(errorOf([{ startTime: '2026-10-05T08:00:00-03:00',
            endTime: iso('2026-10-05T12:00'),
            roomId: SALA }])).toBe('Horário inválido: use data e hora no formato AAAA-MM-DDTHH:MM:00.000Z (hora de Brasília).');
    });

    it('término antes do início e passando da meia-noite', () => {
        expect(errorOf([entry('2026-10-05T14:00', '2026-10-05T14:00')]))
            .toBe('No dia 05/10, o horário que começa às 14:00 precisa terminar depois do início.');
        expect(errorOf([entry('2026-10-05T19:00', '2026-10-06T01:00')]))
            .toBe('No dia 05/10, o horário das 19:00 passa da meia-noite: divida em dois, um em cada dia.');
    });

    it('até a meia-noite pode', () => {
        expect(errorOf([entry('2026-10-05T19:00', '2026-10-06T00:00')])).toBeUndefined();
    });

    it('nenhum lugar, ou os dois', () => {
        const msg = 'No dia 05/10, das 08:00 às 12:00: escolha uma sala do Sindicato ou um local externo.';
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00', {})])).toBe(msg);
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00', { roomId: SALA,
            externalPlace: { name: 'Sítio' } })])).toBe(msg);
    });

    it('sala que não existe ou foi excluída, só no horário novo ou que mudou', () => {
        const msg = 'No dia 05/10, das 08:00 às 12:00: a sala escolhida não existe ou foi excluída.';
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00', { roomId: 'nao-existe' })])).toBe(msg);
        const excluida = ctx({ rooms: rooms({ id: SALA,
            isDeleted: true }) });
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00')], excluida)).toBe(msg);
        // O horário antigo, sem mudança, numa sala que depois foi excluída: continua.
        const existing: ExistingSession[] = [{ id: 's1',
            startTime: w('2026-10-05T08:00'),
            endTime: w('2026-10-05T12:00'),
            roomId: SALA,
            externalPlace: null }];
        expect(errorOf([{ id: 's1',
            ...entry('2026-10-05T08:00', '2026-10-05T12:00') }], { ...excluida,
            existing })).toBeUndefined();
    });

    it('nome e descrição do local externo', () => {
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00', { externalPlace: { name: ' x ' } })]))
            .toBe('Dê um nome ao local externo (de 2 a 120 letras).');
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00', { externalPlace: { name: 'a'.repeat(121) } })]))
            .toBe('Dê um nome ao local externo (de 2 a 120 letras).');
        expect(errorOf([entry('2026-10-05T08:00', '2026-10-05T12:00', { externalPlace: { name: 'Sítio',
            description: 'd'.repeat(2001) } })])).toBe('A descrição do local externo passa de 2.000 letras.');
    });

    it('o mesmo local com duas descrições diferentes', () => {
        expect(errorOf([
            entry('2026-10-05T08:00', '2026-10-05T12:00', { externalPlace: { name: 'Sítio São João',
                description: 'Estrada A' } }),
            entry('2026-10-06T08:00', '2026-10-06T12:00', { externalPlace: { name: 'sitio sao joao',
                description: 'Estrada B' } }),
        ])).toBe('O local externo "Sítio São João" aparece com duas descrições diferentes. Deixe uma só.');
        // Descrição vazia num deles não conta como diferente.
        expect(errorOf([
            entry('2026-10-05T08:00', '2026-10-05T12:00', { externalPlace: { name: 'Sítio São João',
                description: 'Estrada A' } }),
            entry('2026-10-06T08:00', '2026-10-06T12:00', { externalPlace: { name: 'Sítio São João' } }),
        ])).toBeUndefined();
    });

    it('dois horários do curso que se sobrepõem, mesmo em lugares diferentes; encostados podem', () => {
        expect(errorOf([
            entry('2026-10-05T08:00', '2026-10-05T12:00'),
            entry('2026-10-05T11:00', '2026-10-05T13:00', { externalPlace: { name: 'Sítio' } }),
        ])).toBe('Dois horários se sobrepõem no dia 05/10: 08:00–12:00 e 11:00–13:00.');
        expect(errorOf([
            entry('2026-10-05T08:00', '2026-10-05T12:00'),
            entry('2026-10-05T12:00', '2026-10-05T13:00', { roomId: OUTRA }),
        ])).toBeUndefined();
    });

    it('id que não é horário ativo deste curso (ou repetido)', () => {
        const msg = 'Um dos horários não pertence a este curso. Recarregue a página e tente de novo.';
        expect(errorOf([{ id: 'outro',
            ...entry('2026-10-05T08:00', '2026-10-05T12:00') }])).toBe(msg);
        const existing: ExistingSession[] = [{ id: 's1',
            startTime: w('2026-10-05T08:00'),
            endTime: w('2026-10-05T12:00'),
            roomId: SALA,
            externalPlace: null }];
        expect(errorOf([
            { id: 's1',
                ...entry('2026-10-05T08:00', '2026-10-05T12:00') },
            { id: 's1',
                ...entry('2026-10-06T08:00', '2026-10-06T12:00') },
        ], ctx({ existing }))).toBe(msg);
    });

    it('programação de mais de um ano', () => {
        expect(errorOf([entry('2026-01-01T08:00', '2026-01-01T12:00'), entry('2027-01-02T08:00', '2027-01-02T12:00')]))
            .toBe('A programação passa de um ano. Confira as datas.');
        // 366 dias contando os dois: ainda pode.
        expect(errorOf([entry('2028-01-01T08:00', '2028-01-01T12:00'), entry('2028-12-31T08:00', '2028-12-31T12:00')]))
            .toBeUndefined();
    });
});

describe('planSchedule: os limites só barram o que cresce (curso grande já gravado)', () => {
    // Um horário por dia a partir de 01/01/2026, 08:00–09:00, na sala.
    const dayN = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
    const big = (n: number): ExistingSession[] => Array.from({ length: n }, (_, i) => ({ id: `s${i}`,
        startTime: w(`${dayN(i)}T08:00`),
        endTime: w(`${dayN(i)}T09:00`),
        roomId: SALA,
        externalPlace: null }));
    const asInput = (list: ExistingSession[]): CourseSessionInput[] => list.map(s => ({ id: s.id,
        startTime: s.startTime.toISOString(),
        endTime: s.endTime.toISOString(),
        roomId: s.roomId }));

    it('600 horários gravados (e 600 dias): editar sem crescer pode; com um a mais, não', () => {
        const existing = big(600);
        expect(errorOf(asInput(existing), ctx({ existing }))).toBeUndefined();
        // Tirar um também pode.
        expect(errorOf(asInput(existing.slice(1)), ctx({ existing }))).toBeUndefined();
        const more = [...asInput(existing), entry(`${dayN(599)}T10:00`, `${dayN(599)}T11:00`)];
        expect(errorOf(more, ctx({ existing }))).toBe('A programação aceita até 500 horários.');
    });

    it('período de 517 dias gravado: manter ou encurtar pode; aumentar, não', () => {
        const existing = [big(1)[0], { ...big(1)[0],
            id: 'fim',
            startTime: w('2027-06-01T08:00'),
            endTime: w('2027-06-01T09:00') }];
        const withLast = (day: string) => [asInput(existing)[0], { id: 'fim',
            startTime: iso(`${day}T08:00`),
            endTime: iso(`${day}T09:00`),
            roomId: SALA }];
        expect(errorOf(withLast('2027-06-01'), ctx({ existing }))).toBeUndefined();
        expect(errorOf(withLast('2027-05-01'), ctx({ existing }))).toBeUndefined();
        expect(errorOf(withLast('2027-06-02'), ctx({ existing }))).toBe('A programação passa de um ano. Confira as datas.');
    });

    it('sameSessions: mesma lista em qualquer ordem; muda se mudar id, hora, sala ou lugar', () => {
        const snap = (id: string, day: string, roomId: string | null = SALA, externalPlaceId: string | null = null) => ({ id,
            startTime: w(`2026-10-${day}T08:00`),
            endTime: w(`2026-10-${day}T12:00`),
            roomId,
            externalPlaceId });
        const a = [snap('s1', '05'), snap('s2', '06')];
        expect(sameSessions(a, [snap('s2', '06'), snap('s1', '05')])).toBe(true);
        expect(sameSessions([], [])).toBe(true);
        expect(sameSessions(a, [snap('s1', '05')])).toBe(false);
        expect(sameSessions(a, [snap('s1', '05'), snap('s3', '06')])).toBe(false);
        expect(sameSessions(a, [snap('s1', '05'), snap('s2', '07')])).toBe(false);
        expect(sameSessions(a, [snap('s1', '05'), snap('s2', '06', OUTRA)])).toBe(false);
        expect(sameSessions(a, [snap('s1', '05'), snap('s2', '06', null, 'lugar-1')])).toBe(false);
        // Repetido não engana a contagem.
        expect(sameSessions([snap('s1', '05'), snap('s1', '05')], [snap('s1', '05'), snap('s2', '06')])).toBe(false);
    });

    it('spanDays conta o primeiro e o último dia', () => {
        expect(spanDays([])).toBe(0);
        expect(spanDays(big(1))).toBe(1);
        expect(spanDays(big(366))).toBe(366);
    });
});

describe('planSchedule: o plano', () => {
    const existing: ExistingSession[] = [
        { id: 's1',
            startTime: w('2026-10-05T08:00'),
            endTime: w('2026-10-05T17:00'),
            roomId: SALA,
            externalPlace: null },
        { id: 's2',
            startTime: w('2026-10-06T08:00'),
            endTime: w('2026-10-06T17:00'),
            roomId: SALA,
            externalPlace: null },
        { id: 's3',
            startTime: w('2026-10-07T08:00'),
            endTime: w('2026-10-07T17:00'),
            roomId: SALA,
            externalPlace: null },
    ];

    it('mantém, muda, cria e exclui; o bloco e a sala principal saem dos horários', () => {
        const { plan } = planSchedule([
            { id: 's1',
                ...entry('2026-10-05T08:00', '2026-10-05T17:00') },
            { id: 's2',
                ...entry('2026-10-06T08:00', '2026-10-06T17:00', { externalPlace: { name: ' Sítio  São João ',
                    description: 'Estrada da Lagoa' } }) },
            entry('2026-10-04T08:00', '2026-10-04T12:00', { roomId: OUTRA }),
        ], ctx({ existing }));
        expect(plan!.sessions.map(s => [s.index, s.id, s.changed])).toEqual([[0, 's1', false], [1, 's2', true], [2, null, true]]);
        expect(plan!.removeIds).toEqual(['s3']);
        expect(plan!.startTime.toISOString()).toBe('2026-10-04T08:00:00.000Z');
        expect(plan!.endTime.toISOString()).toBe('2026-10-06T17:00:00.000Z');
        expect(plan!.mainRoomId).toBe(OUTRA);
        expect(plan!.externalPlaces).toEqual([{ name: 'Sítio São João',
            description: 'Estrada da Lagoa' }]);
    });

    it('todo em local externo: sem sala principal', () => {
        const { plan } = planSchedule([entry('2026-10-05T08:00', '2026-10-05T17:00', { externalPlace: { name: 'Sítio' } })], ctx());
        expect(plan!.mainRoomId).toBeNull();
    });

    it('compatibilidade: horário sem id idêntico a um que existe fica como está', () => {
        const { plan } = planSchedule([
            entry('2026-10-05T08:00', '2026-10-05T17:00'),
            entry('2026-10-06T08:00', '2026-10-06T17:00'),
            entry('2026-10-07T09:00', '2026-10-07T17:00'),
        ], ctx({ existing,
            matchIdentical: true }));
        expect(plan!.sessions.map(s => [s.id, s.changed])).toEqual([['s1', false], ['s2', false], [null, true]]);
        expect(plan!.removeIds).toEqual(['s3']);
    });
});
