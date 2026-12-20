/** Evento do sino do painel. `permission` = permissão exigida para ver. */
export type NotificationEvent = {
    type: string;
    title: string;
    body?: string | null;
    link?: string | null;
    permission: string;
    entityId?: string | null;
};

/**
 * Evento como o admin vê: `read` = esse admin já leu ou o assunto já foi
 * tratado (vale para todos; regras em `lib/notification-events.ts`).
 */
export type NotificationItem = {
    id: string;
    type: string;
    title: string;
    body: string | null;
    link: string | null;
    createdAt: Date;
    read: boolean;
};

/** O que um admin enxerga: permissões da regra, janela de tempo e o próprio admin (leituras). */
export type NotificationScope = {
    adminId: string;
    permissions: string[];
    since: Date;
};

/**
 * Publica eventos. Não deve lançar: notificação não pode derrubar a ação que
 * a gerou (inscrição, mensagem, convite).
 */
export interface NotificationPublisher {
    publish(event: NotificationEvent): Promise<void>;
}

export interface NotificationRepository {
    /** Mais recentes primeiro, no máximo `limit`. */
    listVisible(scope: NotificationScope, limit: number): Promise<NotificationItem[]>;
    /** Visíveis que esse admin não leu, sem contar as de assunto já tratado. */
    countUnread(scope: NotificationScope): Promise<number>;
    /**
     * Grava a leitura deste admin nas visíveis que ele ainda não leu (só as de
     * `ids`, se vier), inclusive as de assunto tratado. Devolve quantas marcou.
     */
    markRead(scope: NotificationScope, ids?: string[]): Promise<number>;
}
