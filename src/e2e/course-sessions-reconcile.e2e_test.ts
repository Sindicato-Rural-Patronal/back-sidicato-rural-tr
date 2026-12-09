/**
 * Programação dos cursos, ida 2 (SR-163, decisão 008) — E2E da migration
 * `20261209170000_course_sessions_reconcile`, rodando o SQL do arquivo do jeito
 * que vai para a produção.
 *
 * Entre a ida 1 e a ida 2 o código antigo criava e editava cursos sem gravar
 * horários. A migration: (a) exclui os horários de curso excluído; (b) exclui
 * os horários de curso que não bate com eles (início, término ou sala); (c)
 * refaz, pela regra da conversão, os horários de todo curso ativo com sala que
 * ficou sem nenhum. Curso que já bate não muda (os ids ficam). Nenhuma coluna
 * de "course" muda, e rodar de novo não muda nada.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createTestPrisma, cleanDatabase } from './helpers/db.js';

const RECONCILE_SQL = readFileSync(
    new URL('../../prisma/migrations/20261209170000_course_sessions_reconcile/migration.sql', import.meta.url),
    'utf8',
);

// O arquivo tem três comandos; o Prisma manda um por vez (sem ";" nos comentários).
const reconcile = async () => {
    for (const statement of RECONCILE_SQL.split(/;\s*$/m).map(s => s.trim()).filter(s => s.replace(/--.*$/gm, '').trim())) {
        await prisma.$executeRawUnsafe(statement);
    }
};

let prisma: PrismaClient;
let roomId: string;
let otherRoomId: string;
let seq = 0;

const wall = (s: string) => new Date(`${s}:00.000Z`);

async function createCourse(start: string, end: string, extra: Record<string, unknown> = {}) {
    seq += 1;
    return prisma.course.create({
        data: { name: `CURSO ${seq}`,
            description: 'E2E',
            roomId,
            startTime: wall(start),
            endTime: wall(end),
            ...extra },
    });
}

async function addSession(courseId: string, start: string, end: string, room = roomId) {
    return prisma.courseSession.create({ data: { courseId,
        roomId: room,
        startTime: wall(start),
        endTime: wall(end) } });
}

/** Os horários ativos do curso: "id|início → término|sala". */
async function activeOf(courseId: string) {
    const rows = await prisma.courseSession.findMany({ where: { courseId,
        isDeleted: false },
    orderBy: { startTime: 'asc' } });
    return rows.map(r => ({ id: r.id,
        span: `${r.startTime.toISOString().slice(0, 16)} → ${r.endTime.toISOString().slice(0, 16)}`,
        roomId: r.roomId }));
}

beforeAll(async () => {
    prisma = createTestPrisma();
});

afterAll(async () => {
    await prisma.$disconnect();
});

beforeEach(async () => {
    await cleanDatabase(prisma);
    seq = 0;
    roomId = (await prisma.room.create({ data: { name: 'AUDITORIO',
        description: 'E2E',
        maxCapacity: 30 } })).id;
    otherRoomId = (await prisma.room.create({ data: { name: 'SALA 1',
        description: 'E2E',
        maxCapacity: 20 } })).id;
});

describe('migration de reconciliação (…_course_sessions_reconcile)', () => {
    it('curso que já bate com os horários não muda (mesmos ids)', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-06T12:00');
        await addSession(c.id, '2026-10-05T08:00', '2026-10-05T12:00');
        await addSession(c.id, '2026-10-06T08:00', '2026-10-06T12:00');
        const before = await activeOf(c.id);
        await reconcile();
        expect(await activeOf(c.id)).toEqual(before);
    });

    it('curso criado pela tela entre as idas (sem horário): ganha os horários do bloco', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-07T17:00');
        await reconcile();
        expect((await activeOf(c.id)).map(s => s.span)).toEqual([
            '2026-10-05T08:00 → 2026-10-05T17:00',
            '2026-10-06T08:00 → 2026-10-06T17:00',
            '2026-10-07T08:00 → 2026-10-07T17:00',
        ]);
    });

    it.each([
        ['o término mudou', { endTime: wall('2026-10-07T12:00') }, null],
        ['o início mudou', { startTime: wall('2026-10-05T09:00') }, null],
        ['a sala mudou', {}, 'outra'],
    ])('curso editado pela tela (%s): os horários antigos saem e os do bloco entram', async (_caso, change, sala) => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-06T12:00');
        const old = await addSession(c.id, '2026-10-05T08:00', '2026-10-05T12:00');
        await addSession(c.id, '2026-10-06T08:00', '2026-10-06T12:00');
        await prisma.course.update({ where: { id: c.id },
            data: { ...change,
                ...(sala && { roomId: otherRoomId }) } });
        await reconcile();
        const now = await activeOf(c.id);
        expect(now.map(s => s.id)).not.toContain(old.id);
        const course = await prisma.course.findUniqueOrThrow({ where: { id: c.id } });
        expect(now[0].span.slice(0, 16)).toBe(course.startTime.toISOString().slice(0, 16));
        expect(now.at(-1)!.span.slice(-16)).toBe(course.endTime.toISOString().slice(0, 16));
        expect(new Set(now.map(s => s.roomId))).toEqual(new Set([course.roomId]));
        const excluded = await prisma.courseSession.findUniqueOrThrow({ where: { id: old.id } });
        expect(excluded.isDeleted).toBe(true);
        expect(excluded.deletedAt).toBeInstanceOf(Date);
    });

    it('curso excluído: os horários passam a excluídos e não voltam', async () => {
        const c = await createCourse('2026-10-05T08:00', '2026-10-05T12:00', { isDeleted: true,
            deletedAt: new Date() });
        await addSession(c.id, '2026-10-05T08:00', '2026-10-05T12:00');
        await reconcile();
        expect(await activeOf(c.id)).toEqual([]);
        expect(await prisma.courseSession.count({ where: { courseId: c.id } })).toBe(1);
    });

    it('curso sem sala (criado pela ida 2) e curso com datas trocadas: nada é criado', async () => {
        const semSala = await createCourse('2026-10-05T08:00', '2026-10-05T12:00', { roomId: null,
            seats: 10 });
        const trocado = await createCourse('2026-10-05T12:00', '2026-10-05T08:00');
        await reconcile();
        expect(await activeOf(semSala.id)).toEqual([]);
        expect(await activeOf(trocado.id)).toEqual([]);
    });

    it('nenhuma coluna de "course" muda, e rodar de novo não muda nada', async () => {
        const a = await createCourse('2026-10-05T08:00', '2026-10-06T12:00');
        await addSession(a.id, '2026-10-05T08:00', '2026-10-05T12:00');
        await createCourse('2026-11-01T19:00', '2026-11-03T17:00');
        const courses = () => prisma.course.findMany({ orderBy: { id: 'asc' } });
        const before = await courses();
        await reconcile();
        const first = await prisma.courseSession.findMany({ orderBy: { id: 'asc' } });
        await reconcile();
        expect(await prisma.courseSession.findMany({ orderBy: { id: 'asc' } })).toEqual(first);
        expect(await courses()).toEqual(before);
    });
});
