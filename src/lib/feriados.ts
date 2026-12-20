// Feriados nacionais (SR-210): o sino não cobra as cotações do dia nesses dias.
// Função pura, sem tabela no banco: os fixos pela data e os móveis contados a
// partir da Páscoa. Carnaval e Corpus Christi são ponto facultativo pela lei,
// mas o Sindicato não abre: entram como feriado por decisão do usuário.
//
// As datas são "de parede" (decisão 004): o dia de Brasília como meia-noite
// rotulada com Z, como o `brasiliaClock` das pendências e o `referenceDate` das
// cotações. Só os campos UTC (ano, mês, dia) são lidos.

const DAY_MS = 24 * 60 * 60 * 1000;

/** Fixos, "MM-DD": Confraternização, Tiradentes, Trabalho, Independência, Aparecida, Finados, República, Consciência Negra e Natal. */
const FIXED_HOLIDAYS = new Set([
    '01-01',
    '04-21',
    '05-01',
    '09-07',
    '10-12',
    '11-02',
    '11-15',
    '11-20',
    '12-25',
]);

/** Móveis, em dias a partir do domingo de Páscoa. */
const EASTER_OFFSETS = {
    carnavalSegunda: -48,
    carnavalTerca: -47,
    sextaFeiraSanta: -2,
    corpusChristi: 60,
} as const;

/** Domingo de Páscoa do ano (calendário gregoriano, algoritmo de Meeus/Jones/Butcher), meia-noite Z. */
export function easterSunday(year: number): Date {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(year, month - 1, day));
}

/** "AAAA-MM-DD" dos feriados móveis do ano (Carnaval, Sexta-feira Santa e Corpus Christi). */
function movableHolidays(year: number): string[] {
    const easter = easterSunday(year).getTime();
    return Object.values(EASTER_OFFSETS).map(offset =>
        new Date(easter + offset * DAY_MS).toISOString().slice(0, 10),
    );
}

/** O dia (de parede, lido em UTC) é feriado nacional? */
export function isNationalHoliday(day: Date): boolean {
    const iso = day.toISOString().slice(0, 10);
    if (FIXED_HOLIDAYS.has(iso.slice(5))) return true;
    return movableHolidays(day.getUTCFullYear()).includes(iso);
}
