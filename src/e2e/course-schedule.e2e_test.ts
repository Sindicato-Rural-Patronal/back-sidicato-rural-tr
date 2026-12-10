/**
 * Programação dos cursos, ida 2 (SR-163, decisão 008) — E2E da API.
 *
 * Os casos de borda do item 5 (encostado, sala livre no intervalo, reserva no
 * meio do curso, local externo, horários do mesmo curso, conflito antigo que
 * não trava a edição, duas gravações ao mesmo tempo, `conflicts` com o
 * `index`), o caminho de compatibilidade do item 6.2 (corpo antigo), as vagas
 * do item 6.8 (inclusive 10 inscrições ao mesmo tempo com 3 vagas), o detalhe,
 * a agenda das salas por horário, os locais externos e a exclusão do curso.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createTestApp } from './helpers/create-test-app.js';
import { createTestPrisma, cleanDatabase, seedSuperAdmin, loginAndGetToken, bearer } from './helpers/db.js';
import { createCourseAdapter } from '../adapter/database/course-adapter.js';

let app: FastifyInstance;
let prisma: PrismaClient;
let token: string;
let auditorio: string;
let sala1: string;
let seq = 0;

/** Hora de parede (decisão 004), num ano longe para nada "terminar" durante o teste. */
const at = (dayHm: string) => `2031-${dayHm.replace(' ', 'T')}:00.000Z`;
const room = (roomId: string, day: string, a: string, b: string) => ({ startTime: at(`${day} ${a}`),
    endTime: at(`${day} ${b}`),
    roomId });
const external = (name: string, day: string, a: string, b: string, description?: string) => ({
    startTime: at(`${day} ${a}`),
    endTime: at(`${day} ${b}`),
    externalPlace: { name,
        ...(description !== undefined && { description }) },
});

type Session = ReturnType<typeof room> | ReturnType<typeof external> | Record<string, unknown>;

async function inject(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({ method,
        url,
        headers: bearer(token),
        ...(payload !== undefined && { payload: payload as object }) });
}

async function createCourse(schedule: Session[], extra: Record<string, unknown> = {}) {
    seq += 1;
    return inject('POST', '/courses', { name: `CURSO ${seq}`,
        description: 'E2E',
        schedule,
        ...extra });
}

async function createOk(schedule: Session[], extra: Record<string, unknown> = {}): Promise<string> {
    const res = await createCourse(schedule, extra);
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
}

async function detail(id: string) {
    const res = await inject('GET', `/admin/courses/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
        title: string;
        roomId: string | null;
        seats: number | null;
        maxStudents: number;
        location: string;
        startTime: string;
        endTime: string;
        workloadHours: number;
        scheduleKind: string;
        scheduleHours: number;
        schedule: {
            id: string;
            startTime: string;
            endTime: string;
            place: {
                kind: string;
                id: string;
                name: string;
                description: string | null;
            };
        }[];
    };
}

async function booking(roomId: string, start: string, end: string, title = 'Diretoria') {
    return inject('POST', '/admin/room-bookings', { type: 'MEETING',
        title,
        roomId,
        startTime: at(start),
        endTime: at(end) });
}

beforeAll(async () => {
    prisma = createTestPrisma();
    await cleanDatabase(prisma);
    await seedSuperAdmin(prisma);
    app = await createTestApp(prisma);
    token = await loginAndGetToken(app);
    auditorio = (await prisma.room.create({ data: { name: 'AUDITORIO',
        description: 'E2E',
        maxCapacity: 30 } })).id;
    sala1 = (await prisma.room.create({ data: { name: 'SALA 1',
        description: 'E2E',
        maxCapacity: 20 } })).id;
});

afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
});

describe('criar com programação', () => {
    it('detalhe: horários, formato, sala principal, local, vagas da sala e carga somada', async () => {
        const id = await createOk([room(auditorio, '01-06', '08:00', '12:00'), room(auditorio, '01-07', '08:00', '12:00')]);
        const c = await detail(id);
        expect(c).toMatchObject({ roomId: auditorio,
            seats: null,
            maxStudents: 30,
            location: 'AUDITORIO',
            startTime: '08:00',
            endTime: '12:00',
            workloadHours: 8,
            scheduleKind: 'DAILY',
            scheduleHours: 8 });
        expect(c.schedule.map(s => [s.startTime, s.endTime, s.place.kind, s.place.name])).toEqual([
            [at('01-06 08:00'), at('01-06 12:00'), 'ROOM', 'AUDITORIO'],
            [at('01-07 08:00'), at('01-07 12:00'), 'ROOM', 'AUDITORIO'],
        ]);
    });

    it('encostado: dois horários do mesmo curso, e curso × reserva, podem', async () => {
        await createOk([room(auditorio, '01-10', '08:00', '12:00'), room(auditorio, '01-10', '12:00', '14:00')]);
        expect((await booking(auditorio, '01-10 14:00', '01-10 15:00')).statusCode).toBe(201);
        await createOk([room(auditorio, '01-10', '15:00', '16:00')]);
    });

    it('sala livre no intervalo: curso 08:00–12:00 e 13:30–17:00, reunião 12:00–13:30', async () => {
        await createOk([room(sala1, '01-13', '08:00', '12:00'), room(sala1, '01-13', '13:30', '17:00')]);
        expect((await booking(sala1, '01-13 12:00', '01-13 13:30')).statusCode).toBe(201);
    });

    it('reserva no meio do curso: à noite pode, dentro do horário não', async () => {
        await createOk([room(auditorio, '01-20', '08:00', '17:00'), room(auditorio, '01-21', '08:00', '17:00'),
            room(auditorio, '01-22', '08:00', '17:00')], { name: 'Manejo de Pastagem' });
        expect((await booking(auditorio, '01-21 19:00', '01-21 21:00')).statusCode).toBe(201);
        const busy = await booking(auditorio, '01-21 10:00', '01-21 11:00');
        expect(busy.statusCode).toBe(409);
        expect(busy.json().error).toBe('Sala ocupada: Curso "Manejo de Pastagem" em 21/01 08:00–17:00');
    });

    it('local externo não confere: dois cursos no mesmo sítio ao mesmo tempo', async () => {
        await createOk([external('Sítio Boa Vista', '01-24', '08:00', '12:00')], { seats: 10 });
        await createOk([external('sitio boa  vista', '01-24', '08:00', '12:00')], { seats: 10 });
        // O mesmo lugar (sem acento nem maiúscula), não dois.
        expect(await prisma.externalPlace.count({ where: { isDeleted: false } })).toBe(1);
    });

    it('horários do mesmo curso que se sobrepõem → 400, mesmo em lugares diferentes', async () => {
        const res = await createCourse([room(auditorio, '02-03', '08:00', '12:00'), external('Fazenda', '02-03', '11:00', '13:00')],
            { seats: 5 });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Dois horários se sobrepõem no dia 03/02: 08:00–12:00 e 11:00–13:00.');
    });

    it('conflito: 400 com conflicts[] e o index de cada horário', async () => {
        expect((await booking(sala1, '02-05 09:00', '02-05 10:00')).statusCode).toBe(201);
        expect((await booking(sala1, '02-07 15:00', '02-07 16:00', 'Conselho')).statusCode).toBe(201);
        const res = await createCourse([
            room(sala1, '02-05', '08:00', '12:00'),
            room(sala1, '02-06', '08:00', '12:00'),
            room(sala1, '02-07', '14:00', '17:00'),
        ]);
        expect(res.statusCode).toBe(400);
        const body = res.json();
        expect(body.error).toBe(
            'No dia 05/02, das 08:00 às 12:00, a sala SALA 1 está ocupada: Reunião "Diretoria" (05/02, 09:00–10:00). '
            + 'No dia 07/02, das 14:00 às 17:00, a sala SALA 1 está ocupada: Reunião "Conselho" (07/02, 15:00–16:00).',
        );
        expect(body.conflicts.map((c: { index: number }) => c.index)).toEqual([0, 2]);
        expect(body.conflicts[0]).toMatchObject({ startTime: at('02-05 08:00'),
            endTime: at('02-05 12:00'),
            roomId: sala1,
            roomName: 'SALA 1',
            occupant: { kind: 'MEETING',
                title: 'Diretoria',
                startTime: at('02-05 09:00'),
                endTime: at('02-05 10:00') } });
    });

    it('duas gravações ao mesmo tempo na mesma sala: uma entra, a outra vê a primeira', async () => {
        const [a, b] = await Promise.all([
            createCourse([room(auditorio, '02-10', '08:00', '12:00')]),
            createCourse([room(auditorio, '02-10', '10:00', '14:00')]),
        ]);
        expect([a.statusCode, b.statusCode].sort()).toEqual([201, 400]);
        expect(await prisma.courseSession.count({ where: { roomId: auditorio,
            isDeleted: false,
            startTime: { gte: new Date(at('02-10 00:00')),
                lt: new Date(at('02-11 00:00')) } } })).toBe(1);
    });

    it('corpo antigo (bloco): vira um horário por dia, como a conversão', async () => {
        const res = await inject('POST', '/courses', { name: 'BLOCO',
            description: 'E2E',
            roomId: sala1,
            startTime: at('02-15 08:00'),
            endTime: at('02-17 12:00') });
        expect(res.statusCode, res.body).toBe(201);
        const c = await detail(res.json().id);
        expect(c.scheduleKind).toBe('DAILY');
        expect(c.schedule).toHaveLength(3);
        // Sem schedule, a carga horária ausente segue 0, como antes.
        expect(c.workloadHours).toBe(0);
    });

    it('nem programação nem bloco → 400', async () => {
        const res = await inject('POST', '/courses', { name: 'X',
            description: 'E2E' });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Informe a programação do curso.');
    });
});

describe('editar a programação', () => {
    it('editar o nome pelo corpo antigo (bloco igual) não mexe nos horários', async () => {
        const id = await createOk([room(auditorio, '03-02', '08:00', '12:00'), room(auditorio, '03-03', '08:00', '12:00')]);
        const before = (await detail(id)).schedule.map(s => s.id);
        const res = await inject('PATCH', `/courses/${id}`, { name: 'NOVO NOME',
            roomId: auditorio,
            startTime: at('03-02 08:00'),
            endTime: at('03-03 12:00') });
        expect(res.statusCode, res.body).toBe(200);
        const after = await detail(id);
        expect(after.title).toBe('NOVO NOME');
        expect(after.schedule.map(s => s.id)).toEqual(before);
    });

    it('corpo antigo num curso DAILY com o término mudado: mantém os horários idênticos e cria o novo', async () => {
        const id = await createOk([room(auditorio, '03-05', '08:00', '12:00')]);
        const [first] = (await detail(id)).schedule;
        const res = await inject('PATCH', `/courses/${id}`, { startTime: at('03-05 08:00'),
            endTime: at('03-06 12:00') });
        expect(res.statusCode, res.body).toBe(200);
        const c = await detail(id);
        expect(c.schedule.map(s => s.startTime)).toEqual([at('03-05 08:00'), at('03-06 08:00')]);
        expect(c.schedule[0].id).toBe(first.id);
    });

    it('corpo antigo num curso BY_DAY → 409, sem gravar', async () => {
        const id = await createOk([room(auditorio, '03-09', '08:00', '12:00'), room(sala1, '03-10', '13:00', '17:00')]);
        const res = await inject('PATCH', `/courses/${id}`, { startTime: at('03-09 08:00'),
            endTime: at('03-11 17:00') });
        expect(res.statusCode).toBe(409);
        expect(res.json().error).toBe('Este curso tem programação por dia. Recarregue a página (Ctrl+F5) para editar a programação.');
        expect((await detail(id)).schedule).toHaveLength(2);
    });

    it('horário que não mudou não é conferido de novo (conflito antigo não trava a edição)', async () => {
        const id = await createOk([room(sala1, '03-12', '08:00', '12:00')]);
        const [old] = (await detail(id)).schedule;
        // Reserva gravada por fora da checagem, em cima do horário (dado antigo).
        await prisma.roomBooking.create({ data: { type: 'MEETING',
            title: 'Antiga',
            roomId: sala1,
            startTime: new Date(at('03-12 09:00')),
            endTime: new Date(at('03-12 10:00')) } });
        const res = await inject('PATCH', `/courses/${id}`, { schedule: [
            { id: old.id,
                startTime: old.startTime,
                endTime: old.endTime,
                roomId: sala1 },
            room(sala1, '03-13', '08:00', '12:00'),
        ] });
        expect(res.statusCode, res.body).toBe(200);
        // Mudar o horário antigo passa a conferir: 409 com conflicts.
        const moved = await inject('PATCH', `/courses/${id}`, { schedule: [
            { id: old.id,
                startTime: at('03-12 08:30'),
                endTime: at('03-12 12:00'),
                roomId: sala1 },
        ] });
        expect(moved.statusCode).toBe(409);
        expect(moved.json().conflicts).toEqual([expect.objectContaining({ index: 0,
            occupant: expect.objectContaining({ title: 'Antiga' }) })]);
    });

    it('a lista inteira: o horário que não veio é excluído e deixa de ocupar a sala', async () => {
        const id = await createOk([room(auditorio, '03-16', '08:00', '12:00'), room(auditorio, '03-17', '08:00', '12:00')]);
        const [first] = (await detail(id)).schedule;
        const res = await inject('PATCH', `/courses/${id}`, { schedule: [{ id: first.id,
            startTime: first.startTime,
            endTime: first.endTime,
            roomId: auditorio }] });
        expect(res.statusCode, res.body).toBe(200);
        const c = await detail(id);
        expect(c.schedule).toHaveLength(1);
        expect(c.endTime).toBe('12:00');
        expect((await booking(auditorio, '03-17 09:00', '03-17 10:00')).statusCode).toBe(201);
    });

    it('id de horário de outro curso → 400', async () => {
        const other = await createOk([room(auditorio, '03-19', '08:00', '12:00')]);
        const [foreign] = (await detail(other)).schedule;
        const id = await createOk([room(auditorio, '03-20', '08:00', '12:00')]);
        const res = await inject('PATCH', `/courses/${id}`, { schedule: [{ id: foreign.id,
            startTime: at('03-20 08:00'),
            endTime: at('03-20 12:00'),
            roomId: auditorio }] });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Um dos horários não pertence a este curso. Recarregue a página e tente de novo.');
    });

    it('sala e sítio: BY_DAY, "Vários locais"; a descrição do lugar é trocada e não é apagada', async () => {
        const id = await createOk([room(auditorio, '03-23', '08:00', '12:00'), external('Sítio São João', '03-24', '08:00', '17:00', 'Porteira azul')]);
        let c = await detail(id);
        expect(c.scheduleKind).toBe('BY_DAY');
        expect(c.location).toBe('Vários locais');
        expect(c.schedule[1].place).toMatchObject({ kind: 'EXTERNAL',
            name: 'Sítio São João',
            description: 'Porteira azul' });
        const [s1, s2] = c.schedule;
        const keep = { id: s1.id,
            startTime: s1.startTime,
            endTime: s1.endTime,
            roomId: auditorio };
        await inject('PATCH', `/courses/${id}`, { schedule: [keep, { id: s2.id,
            ...external('SITIO SAO JOAO', '03-24', '08:00', '17:00', '') }] });
        c = await detail(id);
        expect(c.schedule[1].place.description).toBe('Porteira azul');
        await inject('PATCH', `/courses/${id}`, { schedule: [keep, { id: s2.id,
            ...external('Sítio São João', '03-24', '08:00', '17:00', 'Porteira verde') }] });
        expect((await detail(id)).schedule[1].place.description).toBe('Porteira verde');
    });

    it('a auditoria guarda a programação de antes e de depois', async () => {
        const id = await createOk([room(auditorio, '03-26', '08:00', '12:00')]);
        await inject('PATCH', `/courses/${id}`, { schedule: [room(auditorio, '03-26', '13:00', '17:00')] });
        // A linha é gravada depois da resposta (onResponse): espera ela aparecer.
        let log = null;
        for (let i = 0; i < 40 && !log; i++) {
            log = await prisma.auditLog.findFirst({ where: { method: 'PATCH',
                path: `/courses/${id}` } });
            if (!log) await new Promise(r => setTimeout(r, 50));
        }
        const changes = log!.changes as {
            field: string;
            before: unknown;
            after: unknown;
        }[];
        expect(changes).toEqual(expect.arrayContaining([
            { field: 'schedule',
                before: '26/03 08:00–12:00 AUDITORIO',
                after: '26/03 13:00–17:00 AUDITORIO' },
        ]));
    });
});

describe('duas gravações do mesmo curso (SR-167)', () => {
    const STALE = 'A programação deste curso foi alterada em outra tela enquanto você editava. '
        + 'Recarregue a página (F5) e confira os horários antes de salvar de novo.';
    const active = (courseId: string) => prisma.courseSession.findMany({ where: { courseId,
        isDeleted: false } });

    it('quatro abas acrescentam o mesmo horário em local externo: nenhum horário repetido', async () => {
        const id = await createOk([external('Sítio Boa Vista', '04-20', '08:00', '12:00')], { seats: 10 });
        const [a] = (await detail(id)).schedule;
        const body = { schedule: [{ id: a.id,
            startTime: a.startTime,
            endTime: a.endTime,
            externalPlace: { name: 'Sítio Boa Vista' } }, external('Sítio Boa Vista', '04-21', '08:00', '12:00')] };
        const results = await Promise.all([1, 2, 3, 4].map(() => inject('PATCH', `/courses/${id}`, body)));
        const codes = results.map(r => r.statusCode);
        expect(codes, results.map(r => r.body).join(' | ')).toContain(200);
        for (const r of results) {
            expect([200, 409], r.body).toContain(r.statusCode);
            if (r.statusCode === 409) expect(r.json().error).toBe(STALE);
        }
        const left = await active(id);
        expect(left).toHaveLength(2);
        expect(left.filter(s => s.startTime.toISOString() === at('04-21 08:00'))).toHaveLength(1);
    });

    it('adapter: programação diferente da lida → stale, nada gravado; curso excluído → notFound', async () => {
        const id = await createOk([room(auditorio, '04-23', '08:00', '12:00')]);
        const [s] = await active(id);
        const repo = createCourseAdapter(prisma);
        const base = { courseId: id,
            data: { name: 'NOME NOVO' },
            schedule: { sessions: [{ id: null,
                startTime: new Date(at('04-24 08:00')),
                endTime: new Date(at('04-24 12:00')),
                roomId: auditorio,
                externalPlaceId: null,
                changed: true }],
            removeIds: [],
            placeDescriptions: [],
            check: [] },
            guard: () => [] };
        const read = { id: s.id,
            startTime: s.startTime,
            endTime: s.endTime,
            roomId: s.roomId,
            externalPlaceId: s.externalPlaceId };
        // Outra tela mudou o término depois da leitura.
        expect(await repo.saveWithSchedule({ ...base,
            expectedSessions: [{ ...read,
                endTime: new Date(at('04-23 11:00')) }] })).toEqual({ stale: true });
        expect(await active(id)).toHaveLength(1);
        expect((await prisma.course.findUniqueOrThrow({ where: { id } })).name).not.toBe('NOME NOVO');
        // Com a leitura certa, grava.
        expect(await repo.saveWithSchedule({ ...base,
            expectedSessions: [read] })).toEqual({ result: { id } });
        expect(await active(id)).toHaveLength(2);
        await prisma.course.update({ where: { id },
            data: { isDeleted: true } });
        expect(await repo.saveWithSchedule({ ...base,
            data: { name: 'DEPOIS DE EXCLUIR' } })).toEqual({ notFound: true });
        expect((await prisma.course.findUniqueOrThrow({ where: { id } })).name).toBe('NOME NOVO');
    });

    it('PATCH ao mesmo tempo que a exclusão: o curso sai sem horário ativo, sem erro 500', async () => {
        for (const day of ['04-26', '04-28', '04-14']) {
            const id = await createOk([external('Sítio Boa Vista', day, '08:00', '12:00')], { seats: 10 });
            const [a] = (await detail(id)).schedule;
            const [patch, removed] = await Promise.all([
                inject('PATCH', `/courses/${id}`, { schedule: [{ id: a.id,
                    startTime: a.startTime,
                    endTime: a.endTime,
                    externalPlace: { name: 'Sítio Boa Vista' } }, external('Sítio Boa Vista', `${day.slice(0, 3)}${Number(day.slice(3)) + 1}`, '08:00', '12:00')] }),
                inject('DELETE', `/courses/${id}`),
            ]);
            expect(removed.statusCode, removed.body).toBeLessThan(300);
            expect([200, 404], patch.body).toContain(patch.statusCode);
            expect((await prisma.course.findUniqueOrThrow({ where: { id } })).isDeleted).toBe(true);
            expect(await active(id)).toHaveLength(0);
        }
    });
});

describe('vagas (decisão 008, item 6.8)', () => {
    it.each([
        [0, 'As vagas precisam ser um número inteiro maior que zero.'],
        [2.5, 'As vagas precisam ser um número inteiro maior que zero.'],
        [10_001, 'As vagas vão até 10.000.'],
    ])('seats %s → 400', async (seats, message) => {
        const res = await createCourse([room(auditorio, '04-02', '08:00', '09:00')], { seats });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe(message);
    });

    it('curso sem sala do Sindicato exige as vagas', async () => {
        const res = await createCourse([external('Escola Rural', '04-03', '08:00', '12:00')]);
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('Informe o número de vagas: o curso não usa sala do Sindicato.');
        const id = await createOk([external('Escola Rural', '04-03', '08:00', '12:00')], { seats: 12 });
        const c = await detail(id);
        expect(c).toMatchObject({ roomId: null,
            seats: 12,
            maxStudents: 12,
            location: 'Escola Rural' });
        const cleared = await inject('PATCH', `/courses/${id}`, { seats: null });
        expect(cleared.statusCode).toBe(400);
        expect(cleared.json().error).toBe('Informe o número de vagas: o curso não usa sala do Sindicato.');
    });

    it('vagas abaixo das inscrições → 400; null volta para a capacidade da sala', async () => {
        const id = await createOk([room(sala1, '04-06', '08:00', '12:00')], { seats: 5 });
        const people = await Promise.all([1, 2, 3].map(n => prisma.userData.create({ data: { name: `VAGA ${n}`,
            phone: `4490000000${n}` } })));
        for (const p of people) {
            expect((await inject('POST', `/admin/courses/${id}/registrations`, { userDataId: p.id })).statusCode).toBe(201);
        }
        const low = await inject('PATCH', `/courses/${id}`, { seats: 2 });
        expect(low.statusCode).toBe(400);
        expect(low.json().error).toBe('O curso já tem 3 inscritos e ficaria com 2 vagas. Aumente as vagas ou escolha outra sala.');
        expect((await detail(id)).seats).toBe(5);
        expect((await inject('PATCH', `/courses/${id}`, { seats: null })).statusCode).toBe(200);
        expect(await detail(id)).toMatchObject({ seats: null,
            maxStudents: 20 });
    });

    it('10 inscrições ao mesmo tempo com 3 vagas: entram 3', async () => {
        const id = await createOk([room(auditorio, '04-09', '08:00', '12:00')], { seats: 3 });
        const people = await Promise.all(Array.from({ length: 10 }, (_, n) => prisma.userData.create({ data: { name: `CORRIDA ${n}`,
            phone: `449100000${String(n).padStart(2, '0')}` } })));
        const results = await Promise.all(people.map(p => inject('POST', `/admin/courses/${id}/registrations`, { userDataId: p.id })));
        expect(results.filter(r => r.statusCode === 201)).toHaveLength(3);
        expect(results.filter(r => r.statusCode === 409)).toHaveLength(7);
        expect(await prisma.courseUserRegistration.count({ where: { courseId: id,
            isDeleted: false } })).toBe(3);
    });
});

describe('agenda, locais externos e exclusão', () => {
    it('room-schedule: um item por horário; externo só com includeExternal e nunca com roomId', async () => {
        const id = await createOk([room(sala1, '05-04', '08:00', '12:00'), room(sala1, '05-05', '08:00', '12:00'),
            external('Sítio Agenda', '05-06', '08:00', '12:00')]);
        const items = async (query: string) => {
            const res = await inject('GET', `/admin/room-schedule?from=2031-05-04&to=2031-05-06${query}`);
            expect(res.statusCode, res.body).toBe(200);
            return (res.json() as {
                id: string;
                sessionId: string | null;
                roomId: string | null;
                placeName: string | null;
                maxStudents: number | null;
            }[]).filter(i => i.id === id);
        };
        const plain = await items('');
        expect(plain).toHaveLength(2);
        expect(new Set(plain.map(i => i.sessionId)).size).toBe(2);
        expect(plain[0]).toMatchObject({ roomId: sala1,
            placeName: null,
            maxStudents: 20 });
        const all = await items('&includeExternal=true');
        expect(all).toHaveLength(3);
        expect(all[2]).toMatchObject({ roomId: null,
            placeName: 'Sítio Agenda' });
        expect(await items(`&includeExternal=true&roomId=${sala1}`)).toHaveLength(2);
    });

    it('external-places: os em uso, pelo mais recente, busca sem acento; limite de 1 a 20', async () => {
        const res = await inject('GET', '/admin/external-places?search=SITIO%20sao');
        expect(res.statusCode, res.body).toBe(200);
        const names = (res.json() as {
            name: string;
            courseCount: number;
        }[]).map(p => p.name);
        expect(names).toContain('Sítio São João');
        expect((await inject('GET', '/admin/external-places?limit=21')).json().error).toBe('O limite vai de 1 a 20.');
        expect((await inject('GET', '/admin/external-places?limit=0')).statusCode).toBe(400);
        const recent = (await inject('GET', '/admin/external-places?limit=1')).json() as { name: string }[];
        // O do maior início de horário ativo (05/06, Sítio Agenda).
        expect(recent.map(p => p.name)).toEqual(['Sítio Agenda']);
    });

    it('excluir o curso marca os horários e libera a sala; sala com horário futuro não sai', async () => {
        const sala2 = (await prisma.room.create({ data: { name: 'SALA 2',
            description: 'E2E',
            maxCapacity: 10 } })).id;
        const id = await createOk([room(auditorio, '06-02', '08:00', '12:00'), room(sala2, '06-03', '08:00', '12:00')]);
        // A sala 2 só aparece num horário (não é a principal) e segura a exclusão.
        const blocked = await inject('DELETE', `/rooms/${sala2}`);
        expect(blocked.statusCode).toBe(409);
        expect((await inject('DELETE', `/courses/${id}`)).statusCode).toBeLessThan(300);
        expect(await prisma.courseSession.count({ where: { courseId: id,
            isDeleted: false } })).toBe(0);
        expect((await booking(auditorio, '06-02 09:00', '06-02 10:00')).statusCode).toBe(201);
        expect((await inject('DELETE', `/rooms/${sala2}`)).statusCode).toBeLessThan(300);
    });
});
