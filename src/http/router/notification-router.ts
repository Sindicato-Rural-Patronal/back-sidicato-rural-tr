import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { createNotificationAdapter } from '../../adapter/database/notification-adapter.js';
import { createPendingNotificationsAdapter } from '../../adapter/database/pending-notifications-adapter.js';
import { computePendingNotifications } from '../../usecase/pending-notifications.js';
import { ListNotificationsUseCase, MarkNotificationsReadUseCase } from '../../usecase/notifications.js';
import { NotificationController } from '../controllers/notification-controller.js';
import { errorResponse } from '../lib/swagger-schemas.js';
import { loggedIn } from '../lib/route-auth.js';

const str = { type: 'string' };
const nstr = { type: 'string',
nullable: true };
const tags = ['Admin — Notificações'];

const eventSchema = {
    type: 'object',
    properties: {
        id: str,
        type: str,
        title: str,
        body: nstr,
        link: nstr,
        createdAt: { type: 'string',
format: 'date-time' },
        read: { type: 'boolean' },
    },
};

const pendingSchema = {
    type: 'object',
    properties: {
        type: str,
        title: str,
        body: nstr,
        count: { type: 'integer' },
        link: nstr,
        severity: { type: 'string',
enum: ['info', 'warning'] },
    },
};

export async function notificationRouter(fastify: FastifyInstance, prisma: PrismaClient) {
    const repo = createNotificationAdapter(prisma);
    const pendingRepo = createPendingNotificationsAdapter(prisma);

    const controller = new NotificationController(
        new ListNotificationsUseCase(repo, (permissions, now) => computePendingNotifications(pendingRepo, permissions, now)),
        new MarkNotificationsReadUseCase(repo),
    );

    fastify.get(
        '/admin/notifications',
        {
            config: { auth: loggedIn() },
            schema: {
                tags,
                summary: 'Sino do painel: eventos e pendências',
                description: `Qualquer admin logado. Só aparece o que a regra do admin permite ver.

- \`events\`: inscrições em curso, mensagens de contato e convites aceitos dos últimos 30 dias (mais recentes primeiro, até 50); \`read\` = este admin já leu **ou o assunto já foi tratado**, para todos os admins: inscrição confirmada, cancelada ou com o curso excluído ou concluído; mensagem lida ou excluída. O convite aceito só sai quando cada admin lê.
- \`unreadCount\`: eventos não lidos na janela, sem os de assunto tratado.
- \`pending\`: pendências calculadas na hora (não são gravadas); \`pendingCount\` = tamanho da lista.`,
                response: {
                    200: {
                        type: 'object',
                        properties: {
                            unreadCount: { type: 'integer' },
                            pendingCount: { type: 'integer' },
                            events: { type: 'array',
items: eventSchema },
                            pending: { type: 'array',
items: pendingSchema },
                        },
                    },
                    401: errorResponse,
                },
            },
        },
        (req: FastifyRequest, res: FastifyReply) => controller.handleList(req, res),
    );

    fastify.patch(
        '/admin/notifications/read',
        {
            config: { auth: loggedIn() },
            schema: {
                tags,
                summary: 'Marcar notificações como lidas',
                description: 'Sem `ids`: todos os eventos visíveis ainda não lidos por este admin. Com `ids`: só esses (se visíveis). Responde quantos foram marcados agora.',
                body: {
                    type: 'object',
                    nullable: true,
                    properties: {
                        ids: { type: 'array',
items: str,
maxItems: 500 },
                    },
                },
                response: {
                    200: { type: 'object',
properties: { updated: { type: 'integer' } } },
                    400: errorResponse,
                    401: errorResponse,
                },
            },
        },
        (req: FastifyRequest, res: FastifyReply) => controller.handleMarkRead(req, res),
    );
}
