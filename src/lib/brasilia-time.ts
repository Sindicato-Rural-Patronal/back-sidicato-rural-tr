// Data e hora (decisão 004 da Arquitetura). Curso, horário da programação,
// reserva de sala, prazo de inscrição e agendamento de notícia são "hora de
// parede": os dígitos de Brasília gravados com Z (08:00 em Terra Roxa =
// `…T08:00:00.000Z`). Este módulo é o único lugar que diz que horas são em
// Brasília e lê os dígitos; função nova de data e hora vem para cá.

import { z } from 'zod';

export const BRASILIA_TZ = 'America/Sao_Paulo';

// h23: meia-noite sai "00", nunca "24".
const brasiliaParts = new Intl.DateTimeFormat('en-US', {
    timeZone: BRASILIA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
});

/**
 * "Agora" no formato dos horários gravados: o relógio de Brasília escrito com
 * Z. Calculado pelo fuso America/Sao_Paulo (Intl), não por −3 h fixo: se o
 * horário de verão voltar, continua certo.
 */
export function nowWallClock(now: Date = new Date()): Date {
    const p: Record<string, number> = {};
    for (const part of brasiliaParts.formatToParts(now)) {
        if (part.type !== 'literal') p[part.type] = Number(part.value);
    }
    return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, now.getUTCMilliseconds()));
}

/** Hoje em Brasília, "AAAA-MM-DD". */
export function todayWallDay(now: Date = new Date()): string {
    return wallDay(nowWallClock(now));
}

/** "AAAA-MM-DD" dos dígitos de uma hora de parede. */
export function wallDay(d: Date): string {
    return d.toISOString().slice(0, 10);
}

/** "HH:MM" dos dígitos de uma hora de parede. */
export function wallHm(d: Date): string {
    return d.toISOString().slice(11, 16);
}

/** "DD/MM" dos dígitos de uma hora de parede. */
export function wallDayLabel(d: Date): string {
    const iso = d.toISOString();
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/**
 * Término de um horário: "HH:MM", ou "24:00" quando termina às 00:00 (a
 * meia-noite do dia em que começou, decisão 004, item 1).
 */
export function wallEndLabel(end: Date): string {
    const hm = wallHm(end);
    return hm === '00:00' ? '24:00' : hm;
}

/** Hora de parede a partir do dia ("AAAA-MM-DD") e da hora ("HH:MM"). */
export function wallFromParts(day: string, hm: string): Date {
    return new Date(`${day}T${hm}:00.000Z`);
}

/** O dia `n` dias depois (ou antes, com `n` negativo), "AAAA-MM-DD". */
export function addWallDays(day: string, n: number): string {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Data e hora de parede na entrada: ISO com Z. Com fuso (`-03:00`) é recusado,
 * porque o fuso mudaria os dígitos.
 */
export function wallDateTime(campo: string) {
    return z.iso.datetime({
        message: `${campo} inválido: use data e hora no formato AAAA-MM-DDTHH:MM:00.000Z (hora de Brasília).`,
    });
}
