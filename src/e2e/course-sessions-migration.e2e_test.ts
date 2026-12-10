/**
 * Programação dos cursos, ida 1 (SR-162, decisão 008) — E2E das migrations.
 *
 * `20261209160000_course_sessions`: as tabelas novas `CourseSession` e
 * `ExternalPlace`, com os três CHECK (término depois do início, no mesmo dia,
 * um lugar só), as FKs RESTRICT, o trigger da busca do local externo e o nome
 * único entre os lugares ativos.
 *
 * `20261209160100_course_sessions_fill`: roda o SQL do arquivo, do jeito que vai
 * para a produção, sobre cursos montados direto no banco como estão hoje, e
 * confere os horários de cada caso do item 4 da decisão: 1 dia; 3 dias; horário
 * que vira a meia-noite; término 00:00; término antes do início; curso excluído;
 * rodar duas vezes não duplica. E que nenhuma coluna de "course" muda
 * (a consulta 7 da decisão dá o mesmo resultado antes e depois).
 *
 * Na ida 1 nenhum código da API lê ou grava as tabelas novas: tudo aqui fala
 * direto com o banco.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createTestPrisma, cleanDatabase } from './helpers/db.js';

// A migration de preenchimento, do jeito que vai para a produção.
const FILL_SQL = readFileSync(
    new URL('../../prisma/migrations/20261209160100_course_sessions_fill/migration.sql', import.meta.url),
    'utf8',
);

// Consulta 7 da decisão 008 (impressão digital das colunas do curso).
const FINGERPRINT_SQL = `
    SELECT count(*)::int AS cursos,
           md5(string_agg(c.id || '|' || c."startTime"::text || '|' || c."endTime"::text
                          || '|' || coalesce(c."roomId", '-') || '|' || coalesce(r."maxCapacity"::text, '-')
                          || '|' || c."workloadHours"::text || '|' || c."isDeleted"::text, ',' ORDER BY c.id)) AS assinatura
    FROM "course" c LEFT JOIN "room" r ON r.id = c."roomId"`;

type Fingerprint = {
    cursos: number;
    assinatura: string;
};

type Lugar = {
    roomId?: string;
    externalPlaceId?: string;
};

let prisma: PrismaClient;
let roomId: string;
let seq = 0;

/** Hora de parede (decisão 004): `wall('2026-10-05T08:00')` = 08:00 em Brasília, escrito com Z. */
const wall = (s: string) => new Date(`${s}:00.000Z`);

async function createCourse(start: string, end: string, extra: Record<string, unknown> = {}) {
    seq += 1;
    return prisma.course.create({
        data: {
            name: `CURSO ${seq}`,
            description: 'E2E',
            roomId,
            startTime: wall(start),
            endTime: wall(end),
            workloadHours: 8,
            ...extra,
        },
    });
}

/** Os horários do curso como texto, por início: "2026-10-05T08:00 → 2026-10-05T17:00". */
async function sessionsOf(courseId: string): Promise<string[]> {
    const rows = await prisma.courseSession.findMany({
        where: { courseId },
        orderBy: { startTime: 'asc' },
    });
    return rows.map(r => `${r.startTime.toISOString().slice(0, 16)} → ${r.endTime.toISOString().slice(0, 16)}`);
}

const fill = () => prisma.$executeRawUnsafe(FILL_SQL);

beforeAll(async () => {
    prisma = createTestPrisma();
    await cleanDatabase(prisma);
});

afterAll(async () => {
    await prisma.$disconnect();
});

beforeEach(async () => {
    await cleanDatabase(prisma);
    seq = 0;
    const room = await prisma.room.create({
        data: {
            name: 'AUDITORIO',
            description: 'E2E',
            maxCapacity: 30,
        },
    });
    roomId = room.id;
});

describe('migration de preenchimento (…_course_sessions_fill)', () => {
    it('curso de 1 dia: um horário idêntico ao bloco, na sala do curso', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-05T17:00');

        expect(await fill()).toBe(1);

        expect(await sessionsOf(c.id)).toEqual(['2026-10-05T08:00 → 2026-10-05T17:00']);
        const [s] = await prisma.courseSession.findMany({ where: { courseId: c.id } });
        expect(s.roomId).toBe(roomId);
        expect(s.externalPlaceId).toBeNull();
        expect(s.isDeleted).toBe(false);
        expect(s.deletedAt).toBeNull();
        expect(s.createdAt).toBeInstanceOf(Date);
        expect(s.updatedAt).toBeInstanceOf(Date);
    });

    it('3 dias com o mesmo horário: um horário por dia, cada um 08:00–17:00', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-07T17:00');

        await fill();

        expect(await sessionsOf(c.id)).toEqual([
            '2026-10-05T08:00 → 2026-10-05T17:00',
            '2026-10-06T08:00 → 2026-10-06T17:00',
            '2026-10-07T08:00 → 2026-10-07T17:00',
        ]);
    });

    it('horário que vira a meia-noite (19:00 → 17:00): o bloco contínuo cortado na meia-noite', async () => {
        const c = await createCourse('2026-10-05T19:00', '2026-10-07T17:00');

        await fill();

        // A ocupação é exatamente a de hoje: 05/10 19:00 até 07/10 17:00, sem buraco.
        expect(await sessionsOf(c.id)).toEqual([
            '2026-10-05T19:00 → 2026-10-06T00:00',
            '2026-10-06T00:00 → 2026-10-07T00:00',
            '2026-10-07T00:00 → 2026-10-07T17:00',
        ]);
    });

    it('vários dias com a mesma hora de início e de término (08:00 → 08:00): também é bloco contínuo', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-06T08:00');

        await fill();

        expect(await sessionsOf(c.id)).toEqual([
            '2026-10-05T08:00 → 2026-10-06T00:00',
            '2026-10-06T00:00 → 2026-10-06T08:00',
        ]);
    });

    it('término 00:00: corta na meia-noite, sem pedaço de duração zero no último dia', async () => {
        const varios = await createCourse('2026-10-05T08:00', '2026-10-07T00:00');
        const umaNoite = await createCourse('2026-10-05T19:00', '2026-10-06T00:00');

        await fill();

        expect(await sessionsOf(varios.id)).toEqual([
            '2026-10-05T08:00 → 2026-10-06T00:00',
            '2026-10-06T00:00 → 2026-10-07T00:00',
        ]);
        // Termina à meia-noite do dia em que começou ("24:00" na tela).
        expect(await sessionsOf(umaNoite.id)).toEqual(['2026-10-05T19:00 → 2026-10-06T00:00']);
    });

    it('término antes ou igual ao início (dado inválido antigo): nenhum horário', async () => {
        const antes = await createCourse('2026-10-05T17:00', '2026-10-05T08:00');
        const diaAntes = await createCourse('2026-10-07T08:00', '2026-10-05T17:00');
        const igual = await createCourse('2026-10-05T08:00', '2026-10-05T08:00');

        expect(await fill()).toBe(0);

        expect(await sessionsOf(antes.id)).toEqual([]);
        expect(await sessionsOf(diaAntes.id)).toEqual([]);
        expect(await sessionsOf(igual.id)).toEqual([]);
    });

    it('curso excluído: nenhum horário', async () => {
        const excluido = await createCourse('2026-10-05T08:00', '2026-10-07T17:00', {
            isDeleted: true,
            deletedAt: new Date(),
        });

        expect(await fill()).toBe(0);

        expect(await sessionsOf(excluido.id)).toEqual([]);
    });

    it('curso numa sala excluída: o horário aponta para a mesma sala', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-05T12:00');
        await prisma.room.update({
            where: { id: roomId },
            data: {
                isDeleted: true,
                deletedAt: new Date(),
            },
        });

        await fill();

        const rows = await prisma.courseSession.findMany({ where: { courseId: c.id } });
        expect(rows.map(r => r.roomId)).toEqual([roomId]);
    });

    it('curso de 60 dias: 60 horários, um por dia', async () => {
        const c = await createCourse('2026-10-01T08:00', '2026-11-29T12:00');

        await fill();

        const rows = await sessionsOf(c.id);
        expect(rows).toHaveLength(60);
        expect(rows[0]).toBe('2026-10-01T08:00 → 2026-10-01T12:00');
        expect(rows[59]).toBe('2026-11-29T08:00 → 2026-11-29T12:00');
    });

    it('rodar duas vezes não duplica; curso criado entre as duas rodadas ganha os seus', async () => {
        const a = await createCourse('2026-10-05T08:00', '2026-10-07T17:00');
        const b = await createCourse('2026-10-05T19:00', '2026-10-06T17:00');

        expect(await fill()).toBe(5);
        const primeira = await prisma.courseSession.findMany({ orderBy: { id: 'asc' } });

        expect(await fill()).toBe(0);
        expect(await prisma.courseSession.findMany({ orderBy: { id: 'asc' } })).toEqual(primeira);

        const novo = await createCourse('2026-10-10T08:00', '2026-10-10T12:00');
        expect(await fill()).toBe(1);
        expect(await sessionsOf(novo.id)).toEqual(['2026-10-10T08:00 → 2026-10-10T12:00']);
        expect(await sessionsOf(a.id)).toHaveLength(3);
        expect(await sessionsOf(b.id)).toHaveLength(2);
    });

    it('curso que já tem horário ativo fica como está', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-07T17:00');
        await prisma.courseSession.create({
            data: {
                courseId: c.id,
                roomId,
                startTime: wall('2026-10-06T13:00'),
                endTime: wall('2026-10-06T15:00'),
            },
        });

        expect(await fill()).toBe(0);

        expect(await sessionsOf(c.id)).toEqual(['2026-10-06T13:00 → 2026-10-06T15:00']);
    });

    it('nenhuma coluna de "course" muda: a consulta 7 e as linhas são as mesmas antes e depois', async () => {
        await createCourse('2026-10-05T08:00', '2026-10-05T17:00');
        await createCourse('2026-10-05T19:00', '2026-10-07T17:00');
        await createCourse('2026-10-05T17:00', '2026-10-05T08:00');
        await createCourse('2026-10-05T08:00', '2026-10-07T17:00', {
            isDeleted: true,
            deletedAt: new Date(),
        });
        const linhas = () => prisma.course.findMany({ orderBy: { id: 'asc' } });
        const assinatura = () => prisma.$queryRawUnsafe<Fingerprint[]>(FINGERPRINT_SQL);

        const antes = await assinatura();
        const linhasAntes = await linhas();

        await fill();
        await fill();

        expect(await assinatura()).toEqual(antes);
        expect(antes[0].cursos).toBe(4);
        // Inclusive o updatedAt: a migration não escreve em "course".
        expect(await linhas()).toEqual(linhasAntes);
    });
});

describe('tabelas novas (…_course_sessions)', () => {
    async function place(name: string, extra: Record<string, unknown> = {}) {
        return prisma.externalPlace.create({
            data: {
                name,
                ...extra,
            },
        });
    }

    it('CHECK de um lugar só: recusa os dois nulos e os dois preenchidos', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-05T17:00');
        const sitio = await place('Sítio São João');
        const horario = (lugar: Lugar) =>
            prisma.courseSession.create({
                data: {
                    courseId: c.id,
                    startTime: wall('2026-10-05T08:00'),
                    endTime: wall('2026-10-05T12:00'),
                    ...lugar,
                },
            });

        await expect(horario({})).rejects.toThrow(/CourseSession_one_place/);
        await expect(horario({
            roomId,
            externalPlaceId: sitio.id,
        })).rejects.toThrow(/CourseSession_one_place/);

        await expect(horario({ roomId })).resolves.toMatchObject({
            roomId,
            externalPlaceId: null,
        });
        await expect(horario({ externalPlaceId: sitio.id })).resolves.toMatchObject({
            roomId: null,
            externalPlaceId: sitio.id,
        });
    });

    it('CHECK de horário: término depois do início, no mesmo dia, no máximo à meia-noite seguinte', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-05T17:00');
        const horario = (start: string, end: string) =>
            prisma.courseSession.create({
                data: {
                    courseId: c.id,
                    roomId,
                    startTime: wall(start),
                    endTime: wall(end),
                },
            });

        await expect(horario('2026-10-05T08:00', '2026-10-05T08:00')).rejects.toThrow(/CourseSession_time_order/);
        await expect(horario('2026-10-05T12:00', '2026-10-05T08:00')).rejects.toThrow(/CourseSession_time_order/);
        await expect(horario('2026-10-05T19:00', '2026-10-06T00:01')).rejects.toThrow(/CourseSession_same_day/);

        await expect(horario('2026-10-05T19:00', '2026-10-06T00:00')).resolves.toBeTruthy();
        await expect(horario('2026-10-06T00:00', '2026-10-06T23:59')).resolves.toBeTruthy();
    });

    it('FKs RESTRICT: apagar de verdade o curso, a sala ou o local de um horário é recusado', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-05T17:00');
        const sitio = await place('Fazenda Boa Vista');
        await prisma.courseSession.create({
            data: {
                courseId: c.id,
                roomId,
                startTime: wall('2026-10-05T08:00'),
                endTime: wall('2026-10-05T12:00'),
            },
        });
        await prisma.courseSession.create({
            data: {
                courseId: c.id,
                externalPlaceId: sitio.id,
                startTime: wall('2026-10-05T13:00'),
                endTime: wall('2026-10-05T17:00'),
            },
        });

        await expect(prisma.course.delete({ where: { id: c.id } })).rejects.toThrow();
        await expect(prisma.room.delete({ where: { id: roomId } })).rejects.toThrow();
        await expect(prisma.externalPlace.delete({ where: { id: sitio.id } })).rejects.toThrow();
        expect(await prisma.courseSession.count()).toBe(2);
    });

    it('o trigger preenche nameSearch, minúsculo e sem acento, também ao renomear', async () => {
        const sitio = await place('Sítio São João');
        expect(sitio.nameSearch).toBe('sitio sao joao');

        const renomeado = await prisma.externalPlace.update({
            where: { id: sitio.id },
            data: { name: 'Chácara Ipê' },
        });
        expect(renomeado.nameSearch).toBe('chacara ipe');

        // O que a aplicação mandar em nameSearch é sobrescrito.
        const forcado = await place('Escola Rural', { nameSearch: 'outra coisa' });
        expect(forcado.nameSearch).toBe('escola rural');
    });

    it('o mesmo nome, sem acento nem maiúscula, é um lugar só entre os ativos; excluído libera o nome', async () => {
        const sitio = await place('Sítio São João');

        await expect(place('SITIO SAO JOAO')).rejects.toThrow();
        await expect(place('sítio são joão')).rejects.toThrow();

        await prisma.externalPlace.update({
            where: { id: sitio.id },
            data: {
                isDeleted: true,
                deletedAt: new Date(),
            },
        });
        const deNovo = await place('sitio sao joao');
        expect(deNovo.nameSearch).toBe('sitio sao joao');
        expect(await prisma.externalPlace.count({ where: { nameSearch: 'sitio sao joao' } })).toBe(2);
    });
});
