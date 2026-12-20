import { describe, expect, it } from 'vitest';
import { easterSunday, isNationalHoliday } from '../feriados.js';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

// Datas da Páscoa e dos feriados móveis conferidas no calendário oficial de cada ano.
const MOVABLE: Record<number, {
    pascoa: string;
    carnaval: [string, string];
    sextaFeiraSanta: string;
    corpusChristi: string;
}> = {
    2026: { pascoa: '2026-04-05',
carnaval: ['2026-02-16', '2026-02-17'],
sextaFeiraSanta: '2026-04-03',
corpusChristi: '2026-06-04' },
    2027: { pascoa: '2027-03-28',
carnaval: ['2027-02-08', '2027-02-09'],
sextaFeiraSanta: '2027-03-26',
corpusChristi: '2027-05-27' },
    // Ano bissexto: a terça de Carnaval cai em 29/02.
    2028: { pascoa: '2028-04-16',
carnaval: ['2028-02-28', '2028-02-29'],
sextaFeiraSanta: '2028-04-14',
corpusChristi: '2028-06-15' },
    2029: { pascoa: '2029-04-01',
carnaval: ['2029-02-12', '2029-02-13'],
sextaFeiraSanta: '2029-03-30',
corpusChristi: '2029-05-31' },
    // Páscoa no dia de Tiradentes.
    2030: { pascoa: '2030-04-21',
carnaval: ['2030-03-04', '2030-03-05'],
sextaFeiraSanta: '2030-04-19',
corpusChristi: '2030-06-20' },
};

const FIXED = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'];

describe('easterSunday', () => {
    it.each(Object.entries(MOVABLE))('Páscoa de %s', (year, m) => {
        expect(easterSunday(Number(year)).toISOString().slice(0, 10)).toBe(m.pascoa);
    });

    it('é sempre domingo, entre 22/03 e 25/04 (2000 a 2100)', () => {
        for (let year = 2000; year <= 2100; year++) {
            const easter = easterSunday(year);
            expect(easter.getUTCDay(), String(year)).toBe(0);
            const mmdd = easter.toISOString().slice(5, 10);
            expect(mmdd >= '03-22' && mmdd <= '04-25', `${year}: ${mmdd}`).toBe(true);
        }
    });
});

describe('isNationalHoliday', () => {
    it.each([2026, 2027, 2028, 2029, 2030])('os fixos de %i', year => {
        for (const mmdd of FIXED) {
            expect(isNationalHoliday(day(`${year}-${mmdd}`)), `${year}-${mmdd}`).toBe(true);
        }
    });

    it.each(Object.entries(MOVABLE))('os móveis de %s, cada um no dia da semana certo', (_year, m) => {
        const [segunda, terca] = m.carnaval;
        expect(isNationalHoliday(day(segunda))).toBe(true);
        expect(day(segunda).getUTCDay()).toBe(1);
        expect(isNationalHoliday(day(terca))).toBe(true);
        expect(day(terca).getUTCDay()).toBe(2);
        expect(isNationalHoliday(day(m.sextaFeiraSanta))).toBe(true);
        expect(day(m.sextaFeiraSanta).getUTCDay()).toBe(5);
        expect(isNationalHoliday(day(m.corpusChristi))).toBe(true);
        expect(day(m.corpusChristi).getUTCDay()).toBe(4);
    });

    it('Natal e Ano-Novo desta virada caem na sexta', () => {
        expect(isNationalHoliday(day('2026-12-25'))).toBe(true);
        expect(isNationalHoliday(day('2027-01-01'))).toBe(true);
    });

    it('dias úteis comuns e as vésperas não são feriado', () => {
        for (const iso of [
            '2026-12-21',
            '2026-12-24', // véspera de Natal
            '2026-12-31', // véspera de Ano-Novo
            '2026-02-18', // Quarta-feira de Cinzas
            '2026-04-02', // Quinta-feira Santa
            '2026-04-04', // Sábado de Aleluia
            '2026-04-05', // a própria Páscoa (domingo) não entra na lista
            '2026-06-05', // dia seguinte a Corpus Christi
            '2026-11-21',
            '2028-03-01',
        ]) {
            expect(isNationalHoliday(day(iso)), iso).toBe(false);
        }
    });

    it('lê só o dia (campos UTC), não a hora', () => {
        expect(isNationalHoliday(new Date('2026-12-25T23:59:59.999Z'))).toBe(true);
        expect(isNationalHoliday(new Date('2026-12-26T00:00:00.000Z'))).toBe(false);
    });
});
