import { describe, expect, it } from 'vitest';
import {
    addWallDays,
    nowWallClock,
    todayWallDay,
    wallDateTime,
    wallDay,
    wallDayLabel,
    wallEndLabel,
    wallFromParts,
    wallHm,
} from '../brasilia-time.js';

const HOUR = 60 * 60 * 1000;

describe('nowWallClock (decisão 004)', () => {
    it('em 2026 dá o mesmo que o −3 h fixo de antes', () => {
        const instantes = [
            '2026-01-01T00:00:00.000Z',
            '2026-02-28T02:59:59.999Z',
            '2026-06-15T12:34:56.789Z',
            '2026-10-05T11:00:00.000Z',
            '2026-11-01T03:00:00.000Z',
            '2026-12-31T23:59:59.000Z',
        ];
        for (const iso of instantes) {
            const now = new Date(iso);
            expect(nowWallClock(now).toISOString()).toBe(new Date(now.getTime() - 3 * HOUR).toISOString());
        }
    });

    it('23:30 de Brasília (02:30 UTC do dia seguinte) ainda é "hoje"', () => {
        const now = new Date('2026-10-06T02:30:00.000Z');
        expect(nowWallClock(now).toISOString()).toBe('2026-10-05T23:30:00.000Z');
        expect(todayWallDay(now)).toBe('2026-10-05');
    });

    it('meia-noite de Brasília já é o dia novo', () => {
        expect(todayWallDay(new Date('2026-10-06T03:00:00.000Z'))).toBe('2026-10-06');
    });
});

describe('leitura dos dígitos', () => {
    const d = new Date('2026-10-05T08:30:00.000Z');

    it('dia, hora e rótulo do dia', () => {
        expect(wallDay(d)).toBe('2026-10-05');
        expect(wallHm(d)).toBe('08:30');
        expect(wallDayLabel(d)).toBe('05/10');
    });

    it('término às 00:00 aparece como "24:00"', () => {
        expect(wallEndLabel(new Date('2026-10-06T00:00:00.000Z'))).toBe('24:00');
        expect(wallEndLabel(new Date('2026-10-05T17:00:00.000Z'))).toBe('17:00');
    });

    it('monta a hora de parede pelo dia e pela hora', () => {
        expect(wallFromParts('2026-10-05', '08:00').toISOString()).toBe('2026-10-05T08:00:00.000Z');
    });

    it('soma dias atravessando mês e ano, e para trás', () => {
        expect(addWallDays('2026-10-31', 1)).toBe('2026-11-01');
        expect(addWallDays('2026-12-31', 1)).toBe('2027-01-01');
        expect(addWallDays('2026-03-01', -1)).toBe('2026-02-28');
        expect(addWallDays('2026-10-05', 0)).toBe('2026-10-05');
    });
});

describe('wallDateTime', () => {
    const schema = wallDateTime('Início');

    it('aceita a hora de parede com Z', () => {
        expect(schema.safeParse('2026-10-05T08:00:00.000Z').success).toBe(true);
    });

    it('recusa com fuso, com a mensagem da decisão', () => {
        const r = schema.safeParse('2026-10-05T08:00:00-03:00');
        expect(r.success).toBe(false);
        expect(r.error?.issues[0].message).toBe(
            'Início inválido: use data e hora no formato AAAA-MM-DDTHH:MM:00.000Z (hora de Brasília).',
        );
    });
});
