import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hash } from 'bcrypt';
import type { PrismaClient } from '../generated/prisma/client.js';
import { createTestApp } from './helpers/create-test-app.js';
import { createTestPrisma, cleanDatabase, seedSuperAdmin, loginAndGetToken, bearer } from './helpers/db.js';
import { todayWallDay } from '../lib/brasilia-time.js';

// Sino do painel contra o Postgres de verdade: inscrição pública, mensagem de
// contato e convite aceito geram eventos; cada admin só vê os tipos que a
// regra permite; marcar uma / todas como lidas; leitura é por admin e não
// entra na auditoria. SR-210: o aviso some para todos quando o assunto é
// tratado, e as pendências de curso, cotação e cadastro que não saíam do sino.

type EventItem = {
    id: string;
    type: string;
    title: string;
    body: string | null;
    link: string | null;
    createdAt: string;
    read: boolean;
};
type PendingItem = {
    type: string;
    title: string;
    body: string | null;
    count: number;
    link: string | null;
    severity: string;
};
type Bell = {
 unreadCount: number;
pendingCount: number;
events: EventItem[];
pending: PendingItem[] 
};

let app: FastifyInstance;
let prisma: PrismaClient;
let superToken: string;
let courseOnlyToken: string;
let contactOnlyToken: string;
const ids: Record<string, string> = {};

async function createLimitedAdmin(username: string, permissions: string[]) {
    const rule = await prisma.rule.create({
        data: { name: `RULE_${username}`,
description: 'e2e',
permissions: permissions as never },
    });
    const person = await prisma.userData.create({
        data: { name: `ADMIN ${username.toUpperCase()}`,
phone: '44900000001' },
    });
    await prisma.userAdmin.create({
        data: { username,
passwordHash: await hash('limitedPass123!', 4),
userDataId: person.id,
rulesId: rule.id },
    });
    return loginAndGetToken(app, username, 'limitedPass123!');
}

async function bell(token: string): Promise<Bell> {
    const res = await app.inject({ method: 'GET',
url: '/admin/notifications',
headers: bearer(token) });
    expect(res.statusCode, res.body).toBe(200);
    return JSON.parse(res.body) as Bell;
}

beforeAll(async () => {
    prisma = createTestPrisma();
    await cleanDatabase(prisma);
    const { rule } = await seedSuperAdmin(prisma);
    ids.superRule = rule.id;
    app = await createTestApp(prisma);
    superToken = await loginAndGetToken(app);
    courseOnlyToken = await createLimitedAdmin('courseonly', ['READ_COURSE']);
    contactOnlyToken = await createLimitedAdmin('contactonly', ['READ_CONTACT']);

    const room = await prisma.room.create({ data: { name: 'SALA 1',
description: 'x',
maxCapacity: 20 } });
    ids.room = room.id;
    const course = await prisma.course.create({
        data: {
            name: 'CURSO NOTIFICACAO',
            description: 'x',
            roomId: room.id,
            status: 'PUBLIC',
            startTime: new Date('2032-05-10T08:00:00Z'),
            endTime: new Date('2032-05-12T17:00:00Z'),
        },
    });
    ids.course = course.id;
});

afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
});

describe('Notificações do painel', () => {
    it('exige login', async () => {
        const res = await app.inject({ method: 'GET',
url: '/admin/notifications' });
        expect(res.statusCode).toBe(401);
    });

    it('começa vazio, com a lista de pendências presente', async () => {
        const body = await bell(superToken);
        expect(body.events).toEqual([]);
        expect(body.unreadCount).toBe(0);
        expect(Array.isArray(body.pending)).toBe(true);
        expect(body.pendingCount).toBe(body.pending.length);
    });

    it('inscrição pública gera evento visível só para quem tem READ_COURSE', async () => {
        const res = await app.inject({
            method: 'POST',
            url: `/courses/${ids.course}/register-full`,
            payload: { name: 'JOAO NOTIFICADO',
phone: '44911112222',
cpf: '52998224725' },
        });
        expect(res.statusCode, res.body).toBe(201);

        const reg = await prisma.courseUserRegistration.findFirstOrThrow({ where: { courseId: ids.course } });
        const forCourse = await bell(courseOnlyToken);
        expect(forCourse.unreadCount).toBe(1);
        expect(forCourse.events).toHaveLength(1);
        expect(forCourse.events[0]).toMatchObject({
            type: 'COURSE_REGISTRATION',
            title: 'Nova inscrição em CURSO NOTIFICACAO',
            body: 'JOAO NOTIFICADO',
            link: `/admin/cursos?curso=${ids.course}&aba=inscricoes`,
            read: false,
        });
        expect(Number.isNaN(Date.parse(forCourse.events[0].createdAt))).toBe(false);
        const stored = await prisma.notification.findUniqueOrThrow({ where: { id: forCourse.events[0].id } });
        expect(stored.entityId).toBe(reg.id);

        const forContact = await bell(contactOnlyToken);
        expect(forContact.events).toEqual([]);
        expect(forContact.unreadCount).toBe(0);
    });

    it('mensagem de contato gera evento para quem tem READ_CONTACT', async () => {
        const res = await app.inject({
            method: 'POST',
            url: '/contacts/message',
            payload: { name: 'Maria Contato',
email: 'maria@contato.com',
subject: 'Dúvida',
message: 'Olá' },
        });
        expect(res.statusCode, res.body).toBe(201);

        const forContact = await bell(contactOnlyToken);
        expect(forContact.events).toHaveLength(1);
        expect(forContact.events[0]).toMatchObject({
            type: 'CONTACT_MESSAGE',
            title: 'Nova mensagem de Maria Contato',
            body: 'Dúvida',
            link: '/admin/mensagens',
            read: false,
        });
        expect((await bell(courseOnlyToken)).events.map(e => e.type)).toEqual(['COURSE_REGISTRATION']);
    });

    it('convite aceito gera evento para quem tem READ_USER_ADMIN (o gestor vê os três, mais recente primeiro)', async () => {
        const person = await prisma.userData.create({ data: { name: 'ANA CONVIDADA',
phone: '44900000009' } });
        const invite = await app.inject({
            method: 'POST',
            url: '/admin/invites',
            headers: bearer(superToken),
            payload: { userDataId: person.id,
rulesId: ids.superRule },
        });
        expect(invite.statusCode, invite.body).toBe(201);
        const { token } = JSON.parse(invite.body) as { token: string };
        const accept = await app.inject({
            method: 'POST',
            url: `/invites/${token}/accept`,
            payload: { username: 'ana.convidada',
password: 'senhaForte123' },
        });
        expect(accept.statusCode, accept.body).toBe(200);

        const all = await bell(superToken);
        expect(all.events.map(e => e.type)).toEqual(['INVITE_ACCEPTED', 'CONTACT_MESSAGE', 'COURSE_REGISTRATION']);
        expect(all.events[0]).toMatchObject({
            title: 'ANA CONVIDADA ativou o acesso ao painel',
            body: null,
            link: '/admin/usuarios?tab=admins',
        });
        expect(all.unreadCount).toBe(3);
        expect((await bell(courseOnlyToken)).events).toHaveLength(1);
    });

    it('marca uma como lida só para o próprio admin, sem auditoria', async () => {
        const before = await bell(superToken);
        const target = before.events.find(e => e.type === 'CONTACT_MESSAGE')!;

        const res = await app.inject({
            method: 'PATCH',
            url: '/admin/notifications/read',
            headers: bearer(superToken),
            payload: { ids: [target.id] },
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ updated: 1 });

        const after = await bell(superToken);
        expect(after.unreadCount).toBe(2);
        expect(after.events.find(e => e.id === target.id)?.read).toBe(true);

        // Repetir não conta de novo; a leitura do gestor não vale para outro admin.
        const again = await app.inject({
            method: 'PATCH',
            url: '/admin/notifications/read',
            headers: bearer(superToken),
            payload: { ids: [target.id] },
        });
        expect(JSON.parse(again.body)).toEqual({ updated: 0 });
        expect((await bell(contactOnlyToken)).unreadCount).toBe(1);

        const audit = await prisma.auditLog.count({ where: { path: '/admin/notifications/read' } });
        expect(audit).toBe(0);
    });

    it('não marca evento que o admin não pode ver', async () => {
        const all = await bell(superToken);
        const contactEvent = all.events.find(e => e.type === 'CONTACT_MESSAGE')!;
        const res = await app.inject({
            method: 'PATCH',
            url: '/admin/notifications/read',
            headers: bearer(courseOnlyToken),
            payload: { ids: [contactEvent.id] },
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ updated: 0 });
    });

    it('sem ids marca todas as visíveis (corpo vazio também vale)', async () => {
        const res = await app.inject({
            method: 'PATCH',
            url: '/admin/notifications/read',
            headers: bearer(superToken),
            payload: {},
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ updated: 2 });
        const after = await bell(superToken);
        expect(after.unreadCount).toBe(0);
        expect(after.events.every(e => e.read)).toBe(true);

        const noBody = await app.inject({
            method: 'PATCH',
            url: '/admin/notifications/read',
            headers: bearer(courseOnlyToken),
        });
        expect(noBody.statusCode, noBody.body).toBe(200);
        expect(JSON.parse(noBody.body)).toEqual({ updated: 1 });
        expect((await bell(courseOnlyToken)).unreadCount).toBe(0);
    });

    it('eventos com mais de 30 dias saem do sino', async () => {
        await prisma.notification.create({
            data: {
                type: 'CONTACT_MESSAGE',
                title: 'Antiga',
                permission: 'READ_CONTACT',
                createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
            },
        });
        const body = await bell(contactOnlyToken);
        expect(body.events.map(e => e.title)).not.toContain('Antiga');
        expect(body.unreadCount).toBe(1);
    });
});

// Hora "de parede" de Brasília gravada com Z, a `days` dias de hoje.
function wallDate(days: number, time: string): Date {
    const today = new Date(`${todayWallDay()}T00:00:00.000Z`);
    const day = new Date(today.getTime() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return new Date(`${day}T${time}:00.000Z`);
}

/** "DD/MM", como o texto da pendência. */
function dayMonth(date: Date): string {
    const iso = date.toISOString();
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

async function registerFull(name: string, phone: string, cpf: string): Promise<string> {
    const res = await app.inject({
        method: 'POST',
        url: `/courses/${ids.course}/register-full`,
        payload: { name,
phone,
cpf },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (JSON.parse(res.body) as { registrationId: string }).registrationId;
}

function eventFor(body: Bell, title: string, bodyText: string): EventItem | undefined {
    return body.events.find(e => e.title === title && e.body === bodyText);
}

describe('Avisos acompanham o assunto (SR-210)', () => {
    it('confirmar a inscrição tira o aviso do número de dois admins, sem gravar leitura', async () => {
        const regId = await registerFull('PEDRO CONFIRMADO', '44933330001', '21021021067');
        const title = 'Nova inscrição em CURSO NOTIFICACAO';

        const [superBefore, courseBefore] = [await bell(superToken), await bell(courseOnlyToken)];
        expect(eventFor(superBefore, title, 'PEDRO CONFIRMADO')?.read).toBe(false);
        expect(eventFor(courseBefore, title, 'PEDRO CONFIRMADO')?.read).toBe(false);

        const res = await app.inject({
            method: 'PATCH',
            url: `/admin/registrations/${regId}/confirm`,
            headers: bearer(superToken),
            payload: { confirmed: true },
        });
        expect(res.statusCode, res.body).toBe(200);

        const [superAfter, courseAfter] = [await bell(superToken), await bell(courseOnlyToken)];
        expect(superAfter.unreadCount).toBe(superBefore.unreadCount - 1);
        expect(courseAfter.unreadCount).toBe(courseBefore.unreadCount - 1);
        expect(eventFor(superAfter, title, 'PEDRO CONFIRMADO')?.read).toBe(true);
        expect(eventFor(courseAfter, title, 'PEDRO CONFIRMADO')?.read).toBe(true);
        // Calculado na hora: ninguém "leu" o aviso.
        const notification = await prisma.notification.findFirstOrThrow({ where: { entityId: regId } });
        expect(await prisma.notificationRead.count({ where: { notificationId: notification.id } })).toBe(0);
    });

    it('cancelar a inscrição também tira o aviso', async () => {
        const regId = await registerFull('PAULA CANCELADA', '44933330002', '31031031154');
        const before = await bell(courseOnlyToken);
        expect(eventFor(before, 'Nova inscrição em CURSO NOTIFICACAO', 'PAULA CANCELADA')?.read).toBe(false);

        const res = await app.inject({
            method: 'DELETE',
            url: `/admin/registrations/${regId}`,
            headers: bearer(superToken),
        });
        expect(res.statusCode, res.body).toBe(204);

        const after = await bell(courseOnlyToken);
        expect(after.unreadCount).toBe(before.unreadCount - 1);
        expect(eventFor(after, 'Nova inscrição em CURSO NOTIFICACAO', 'PAULA CANCELADA')?.read).toBe(true);
    });

    it('concluir o curso tira o aviso das inscrições que ficaram sem confirmar', async () => {
        const regId = await registerFull('RITA SEM CONFIRMAR', '44933330005', '41041041241');
        const title = 'Nova inscrição em CURSO NOTIFICACAO';
        const before = await bell(courseOnlyToken);
        expect(eventFor(before, title, 'RITA SEM CONFIRMAR')?.read).toBe(false);

        const start = await app.inject({ method: 'POST',
url: `/admin/courses/${ids.course}/start`,
headers: bearer(superToken) });
        expect(start.statusCode, start.body).toBe(200);
        // Iniciado não basta: a inscrição ainda espera a equipe.
        expect((await bell(courseOnlyToken)).unreadCount).toBe(before.unreadCount);

        const complete = await app.inject({ method: 'PATCH',
url: `/admin/courses/${ids.course}/complete`,
headers: bearer(superToken) });
        expect(complete.statusCode, complete.body).toBe(200);
        const after = await bell(courseOnlyToken);
        expect(after.unreadCount).toBe(before.unreadCount - 1);
        expect(eventFor(after, title, 'RITA SEM CONFIRMAR')?.read).toBe(true);
        expect(await prisma.courseUserRegistration.count({ where: { id: regId,
confirmed: false,
isDeleted: false } })).toBe(1);
    });

    it('marcar a mensagem como lida tira o aviso de contato; excluir a mensagem também', async () => {
        const created = await app.inject({
            method: 'POST',
            url: '/contacts/message',
            payload: { name: 'Lucas Contato',
email: 'lucas@contato.com',
subject: 'Horário',
message: 'Olá' },
        });
        expect(created.statusCode, created.body).toBe(201);
        const message = await prisma.contactMessage.findFirstOrThrow({ where: { name: 'Lucas Contato' } });
        const title = 'Nova mensagem de Lucas Contato';

        const before = await bell(contactOnlyToken);
        expect(eventFor(before, title, 'Horário')?.read).toBe(false);

        const read = await app.inject({
            method: 'PATCH',
            url: `/admin/contacts/messages/${message.id}`,
            headers: bearer(superToken),
            payload: {},
        });
        expect(read.statusCode, read.body).toBe(200);

        const after = await bell(contactOnlyToken);
        expect(after.unreadCount).toBe(before.unreadCount - 1);
        expect(eventFor(after, title, 'Horário')?.read).toBe(true);
        expect(eventFor(await bell(superToken), title, 'Horário')?.read).toBe(true);

        // A mensagem da Maria, que só o gestor marcou no sino, sai quando é excluída.
        const maria = await prisma.contactMessage.findFirstOrThrow({ where: { name: 'Maria Contato' } });
        expect(eventFor(after, 'Nova mensagem de Maria Contato', 'Dúvida')?.read).toBe(false);
        const del = await app.inject({
            method: 'DELETE',
            url: `/admin/contacts/messages/${maria.id}`,
            headers: bearer(superToken),
        });
        expect(del.statusCode, del.body).toBe(204);
        const afterDelete = await bell(contactOnlyToken);
        expect(afterDelete.unreadCount).toBe(after.unreadCount - 1);
        expect(eventFor(afterDelete, 'Nova mensagem de Maria Contato', 'Dúvida')?.read).toBe(true);
    });
});

describe('Pendências que não saíam do sino (SR-210)', () => {
    async function createCourse(name: string, start: Date, end: Date) {
        return prisma.course.create({
            data: { name,
description: 'x',
roomId: ids.room,
status: 'PUBLIC',
startTime: start,
endTime: end },
        });
    }

    async function addRegistration(courseId: string, name: string, phone: string) {
        const person = await prisma.userData.create({ data: { name,
phone } });
        await prisma.courseUserRegistration.create({ data: { courseId,
userDataId: person.id } });
    }

    const sr210 = (body: Bell) => body.pending.filter(p => p.title.includes('SR210'));

    it('curso sem inscrição que já passou não aparece; o que terminou sem ser iniciado aparece uma vez', async () => {
        await createCourse('SR210 SEM INSCRICAO TERMINADO', wallDate(-5, '08:00'), wallDate(-3, '17:00'));
        await createCourse('SR210 SEM INSCRICAO EM CURSO', wallDate(-2, '08:00'), wallDate(2, '17:00'));
        const ended = await createCourse('SR210 TERMINOU SEM INICIAR', wallDate(-5, '08:00'), wallDate(-3, '17:00'));
        await addRegistration(ended.id, 'ALUNO SR210', '44933330003');

        const before = sr210(await bell(superToken));
        expect(before).toEqual([
            {
                type: 'COURSE_END_NOT_COMPLETED',
                title: 'Curso terminou: confirme o início, marque a presença e conclua — SR210 TERMINOU SEM INICIAR',
                body: `Terminou em ${dayMonth(wallDate(-3, '00:00'))}`,
                count: 1,
                link: `/admin/cursos?curso=${ended.id}&aba=inscricoes`,
                severity: 'warning',
            },
        ]);

        // "Confirmar início": continua um item só, do mesmo tipo, pedindo o que falta.
        const start = await app.inject({
            method: 'POST',
            url: `/admin/courses/${ended.id}/start`,
            headers: bearer(superToken),
        });
        expect(start.statusCode, start.body).toBe(200);
        const after = sr210(await bell(superToken));
        expect(after.map(p => [p.type, p.title])).toEqual([
            ['COURSE_END_NOT_COMPLETED', 'Curso terminou: marque a presença e conclua — SR210 TERMINOU SEM INICIAR'],
        ]);
    });

    it('"Cadastros incompletos" não aparece no sino (segue no filtro da lista de pessoas)', async () => {
        await prisma.userData.create({ data: { name: 'SR210 CADASTRO INCOMPLETO',
phone: '44933330004' } });
        const body = await bell(superToken);
        expect(body.pending.map(p => p.type)).not.toContain('INCOMPLETE_REGISTRATIONS');
        expect(body.pendingCount).toBe(body.pending.length);

        const list = await app.inject({
            method: 'GET',
            url: '/admin/users?incompleteRegistration=true&limit=100',
            headers: bearer(superToken),
        });
        expect(list.statusCode, list.body).toBe(200);
        expect(list.body).toContain('SR210 CADASTRO INCOMPLETO');
    });
});
