import type { NotificationEvent, NotificationPublisher } from '../ports/external/notification-repository.js';

// Eventos do sino do painel: tipo, permissão para ver, título e link montados
// num lugar só (o painel usa `type` para o ícone e `link` para abrir).

export function courseRegistrationEvent(input: {
    courseId: string;
    courseName: string;
    personName: string;
    registrationId: string;
}): NotificationEvent {
    return {
        type: 'COURSE_REGISTRATION',
        permission: 'READ_COURSE',
        title: `Nova inscrição em ${input.courseName}`,
        body: input.personName,
        link: `/admin/cursos?curso=${input.courseId}&aba=inscricoes`,
        entityId: input.registrationId,
    };
}

export function contactMessageEvent(input: {
    messageId: string;
    name: string;
    subject?: string | null;
}): NotificationEvent {
    return {
        type: 'CONTACT_MESSAGE',
        permission: 'READ_CONTACT',
        title: `Nova mensagem de ${input.name}`,
        body: input.subject?.trim() || null,
        link: '/admin/mensagens',
        entityId: input.messageId,
    };
}

export function inviteAcceptedEvent(input: {
 personName: string;
userDataId: string 
}): NotificationEvent {
    return {
        type: 'INVITE_ACCEPTED',
        permission: 'READ_USER_ADMIN',
        title: `${input.personName} ativou o acesso ao painel`,
        body: null,
        link: '/admin/usuarios?tab=admins',
        entityId: input.userDataId,
    };
}

/**
 * Avisos que acompanham o assunto (SR-210): quando o assunto foi tratado, o
 * aviso conta como lido para todos os admins (sai do `unreadCount` e vem com
 * `read: true`), mesmo que ninguém tenha aberto o sino. Nada é gravado: o
 * adapter consulta o assunto pelo `entityId`, em lote, a cada leitura do sino.
 *
 * - `COURSE_REGISTRATION` (`entityId` = inscrição): tratado quando a inscrição
 *   foi confirmada ou cancelada/excluída (excluir o curso ou a pessoa cancela as
 *   inscrições), ou quando o curso foi excluído ou concluído.
 * - `CONTACT_MESSAGE` (`entityId` = mensagem): tratado quando a mensagem foi
 *   marcada como lida ou excluída. Voltar a "não lida" reabre o aviso de quem
 *   não o marcou como lido no sino.
 * - `INVITE_ACCEPTED` é só informativo, sem "tratado": some quando cada admin lê.
 */
export const NOTIFICATION_SUBJECTS = {
    COURSE_REGISTRATION: 'registration',
    CONTACT_MESSAGE: 'contactMessage',
} as const;

export type NotificationSubject = (typeof NOTIFICATION_SUBJECTS)[keyof typeof NOTIFICATION_SUBJECTS];

/** O que o adapter precisa de um aviso para achar o assunto. */
export type NotificationRef = {
    id: string;
    type: string;
    entityId: string | null;
};

function subjectOf(type: string): NotificationSubject | null {
    return (NOTIFICATION_SUBJECTS as Record<string, NotificationSubject | undefined>)[type] ?? null;
}

/** Os `entityId` a consultar, por assunto, sem repetir. Aviso sem `entityId` ou de tipo sem assunto fica fora. */
export function subjectIdsOf(refs: NotificationRef[]): Record<NotificationSubject, string[]> {
    const ids: Record<NotificationSubject, Set<string>> = {
        registration: new Set(),
        contactMessage: new Set(),
    };
    for (const ref of refs) {
        const subject = subjectOf(ref.type);
        if (subject && ref.entityId) ids[subject].add(ref.entityId);
    }
    return { registration: [...ids.registration],
contactMessage: [...ids.contactMessage] };
}

/**
 * Ids dos avisos com o assunto já tratado: o `entityId` não está entre os
 * assuntos ainda abertos (`open`, o que a consulta achou pendente; registro que
 * sumiu também conta como tratado). Sem `entityId` ou sem assunto: nunca.
 */
export function handledNotificationIds(
    refs: NotificationRef[],
    open: Record<NotificationSubject, ReadonlySet<string>>,
): Set<string> {
    const handled = new Set<string>();
    for (const ref of refs) {
        const subject = subjectOf(ref.type);
        if (subject && ref.entityId && !open[subject].has(ref.entityId)) handled.add(ref.id);
    }
    return handled;
}

/**
 * Publica sem nunca lançar: o adapter já trata os erros, mas o use case não
 * depende disso (outro publicador ou um mock podem falhar).
 */
export async function publishSafely(publisher: NotificationPublisher, event: NotificationEvent): Promise<void> {
    try {
        await publisher.publish(event);
    } catch (e) {
        console.error('[notifications] falha ao publicar', event.type, e);
    }
}
