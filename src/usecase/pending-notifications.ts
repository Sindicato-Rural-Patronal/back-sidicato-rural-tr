import type {
    NamedCount,
    PendingCourse,
    PendingNotificationsRepository,
    PendingRoomBooking,
} from '../ports/external/pending-notifications-repository.js';
import { isNationalHoliday } from '../lib/feriados.js';

// Pendências do painel (sino de notificações), calculadas na hora a partir dos
// dados — nada é gravado. Cada tipo só é consultado quando o admin tem a
// permissão de leitura correspondente.

export type PendingNotification = {
    type: string;
    title: string;
    body: string | null;
    count: number;
    link: string | null;
    severity: 'info' | 'warning';
};

const DAY_MS = 24 * 60 * 60 * 1000;
// Brasília é UTC-3 fixo (sem horário de verão desde 2019).
const BRASILIA_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Máximo de itens por curso de cada tipo. */
const COURSE_ITEMS_LIMIT = 10;
/** Nomes citados no texto antes do "e mais N". */
const NAMES_IN_BODY = 3;
/** Cotações do dia passam a ser cobradas a partir desta hora (Brasília), de segunda a sexta, fora os feriados nacionais. */
const QUOTES_DEADLINE_HOUR = 11;
/** Curso que não foi iniciado no sistema só é cobrado se terminou há no máximo estes dias. */
const OVERDUE_WINDOW_DAYS = 30;
/** Inscrições sem confirmar nos cursos dos próximos dias (hoje fica no aviso próprio). */
const UPCOMING_DAYS = 7;
const MEMBERSHIP_WINDOW_DAYS = 30;
// Folga na busca: os cursos de hoje são reordenados (com inscrição pendente primeiro)
// antes do limite; os próximos são somados no aviso agregado.
const TODAY_FETCH_CAP = 50;
const UPCOMING_FETCH_CAP = 100;

const OPEN_STATUSES = ['PUBLIC', 'PRIVATE'] as const;

/**
 * Relógio de Brasília: o dia de hoje como meia-noite com Z (mesmo formato das
 * datas "de parede" do curso e do referenceDate das cotações), dia da semana e hora.
 */
function brasiliaClock(now: Date) {
    const wall = new Date(now.getTime() - BRASILIA_OFFSET_MS);
    const today = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()));
    return {
        today,
        weekday: wall.getUTCDay(),
        hour: wall.getUTCHours(),
    };
}

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

/** "DD/MM" de uma data gravada como hora de parede com Z. */
function dayMonth(date: Date): string {
    const iso = date.toISOString();
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/** "A", "A e B", "A, B e C" ou "A, B, C e mais N". */
export function formatNames(names: string[], total: number): string | null {
    const shown = names.slice(0, NAMES_IN_BODY);
    if (shown.length === 0) return null;
    const rest = total - shown.length;
    if (rest > 0) return `${shown.join(', ')} e mais ${rest}`;
    if (shown.length === 1) return shown[0];
    return `${shown.slice(0, -1).join(', ')} e ${shown[shown.length - 1]}`;
}

function unconfirmedText(n: number): string {
    return n === 1 ? '1 inscrição sem confirmar' : `${n} inscrições sem confirmar`;
}

const courseLink = (id: string) => `/admin/cursos?curso=${id}&aba=inscricoes`;

/**
 * Pendências dos cursos. Curso sem inscrição ativa não cobra início nem conclusão
 * ("Confirmar início" recusa curso sem inscrição): só aparece no aviso de hoje.
 */
async function coursePendings(
    repo: PendingNotificationsRepository,
    today: Date,
): Promise<PendingNotification[]> {
    const tomorrow = addDays(today, 1);
    const [startingToday, startedNotStarted, endedNotStarted, endedInProgress, upcoming] = await Promise.all([
        repo.listCourses({
            statuses: [...OPEN_STATUSES],
            startFrom: today,
            startBefore: tomorrow,
            orderBy: 'startTime',
            take: TODAY_FETCH_CAP,
        }),
        // Já começou, ainda não terminou e não foi iniciado no sistema.
        repo.listCourses({
            statuses: [...OPEN_STATUSES],
            startBefore: today,
            endFrom: today,
            onlyWithRegistrations: true,
            orderBy: 'startTime',
            take: COURSE_ITEMS_LIMIT,
        }),
        // Já terminou sem nunca ser iniciado: um item só, que já diz tudo o que falta.
        repo.listCourses({
            statuses: [...OPEN_STATUSES],
            endFrom: addDays(today, -OVERDUE_WINDOW_DAYS),
            endBefore: today,
            onlyWithRegistrations: true,
            orderBy: 'endTime',
            take: COURSE_ITEMS_LIMIT,
        }),
        repo.listCourses({
            statuses: ['IN_PROGRESS'],
            endBefore: today,
            onlyWithRegistrations: true,
            orderBy: 'endTime',
            take: COURSE_ITEMS_LIMIT,
        }),
        repo.listCourses({
            statuses: [...OPEN_STATUSES],
            startFrom: tomorrow,
            startBefore: addDays(today, UPCOMING_DAYS + 1),
            onlyWithUnconfirmed: true,
            orderBy: 'startTime',
            take: UPCOMING_FETCH_CAP,
        }),
    ]);

    const items: PendingNotification[] = [];

    // Hoje: os que têm inscrição sem confirmar primeiro, depois pela hora de início.
    const byUrgency = [...startingToday].sort(
        (a, b) => Number(b.unconfirmedCount > 0) - Number(a.unconfirmedCount > 0),
    );
    for (const c of byUrgency.slice(0, COURSE_ITEMS_LIMIT)) {
        const n = c.unconfirmedCount;
        items.push({
            type: 'COURSE_STARTS_TODAY',
            title: `Curso começa hoje: ${c.name}`,
            body: n > 0 ? unconfirmedText(n) : null,
            count: n,
            link: courseLink(c.id),
            severity: n > 0 ? 'warning' : 'info',
        });
    }

    for (const c of startedNotStarted.slice(0, COURSE_ITEMS_LIMIT)) {
        items.push({
            type: 'COURSE_START_OVERDUE',
            title: `Curso não iniciado no sistema: ${c.name}`,
            body: `Começou em ${dayMonth(c.startTime)}`,
            count: 1,
            link: courseLink(c.id),
            severity: 'warning',
        });
    }

    // Curso que terminou: o mesmo tipo antes e depois de "Confirmar início", com o
    // texto do que ainda falta. Terminados há mais tempo primeiro.
    const ended = [
        ...endedNotStarted.map(c => ({ c,
todo: 'confirme o início, marque a presença e conclua' })),
        ...endedInProgress.map(c => ({ c,
todo: 'marque a presença e conclua' })),
    ].sort((a, b) => a.c.endTime.getTime() - b.c.endTime.getTime());
    for (const { c, todo } of ended.slice(0, COURSE_ITEMS_LIMIT)) {
        items.push({
            type: 'COURSE_END_NOT_COMPLETED',
            title: `Curso terminou: ${todo} — ${c.name}`,
            body: `Terminou em ${dayMonth(c.endTime)}`,
            count: 1,
            link: courseLink(c.id),
            severity: 'warning',
        });
    }

    const pendingUpcoming = upcoming.filter((c: PendingCourse) => c.unconfirmedCount > 0);
    const totalUnconfirmed = pendingUpcoming.reduce((sum, c) => sum + c.unconfirmedCount, 0);
    if (totalUnconfirmed > 0) {
        items.push({
            type: 'REGISTRATIONS_UNCONFIRMED',
            title: 'Inscrições aguardando confirmação',
            body: formatNames(
                pendingUpcoming.map(c => c.name),
                pendingUpcoming.length,
            ),
            count: totalUnconfirmed,
            link: '/admin/cursos',
            severity: 'info',
        });
    }

    return items;
}

/** "08:00 Reunião (SALA 1)"; reserva que começou antes de hoje leva o dia ("16/09 20:00 …"). */
function bookingText(b: PendingRoomBooking, today: Date): string {
    const iso = b.startTime.toISOString();
    const time = iso.slice(11, 16);
    const when = b.startTime < today ? `${dayMonth(b.startTime)} ${time}` : time;
    return b.roomName ? `${when} ${b.title} (${b.roomName})` : `${when} ${b.title}`;
}

async function roomBookingPendings(
    repo: PendingNotificationsRepository,
    today: Date,
): Promise<PendingNotification[]> {
    const bookings = await repo.roomBookingsOverlapping(today, addDays(today, 1), NAMES_IN_BODY);
    if (bookings.total <= 0) return [];
    return [
        {
            type: 'ROOM_BOOKINGS_TODAY',
            title: 'Reservas de sala hoje',
            body: formatNames(
                bookings.items.map(b => bookingText(b, today)),
                bookings.total,
            ),
            count: bookings.total,
            // A agenda das salas vive no calendário do Painel Geral, no dia de hoje.
            link: `/admin/dashboard?dia=${today.toISOString().slice(0, 10)}`,
            severity: 'info',
        },
    ];
}

async function quotePendings(
    repo: PendingNotificationsRepository,
    clock: ReturnType<typeof brasiliaClock>,
): Promise<PendingNotification[]> {
    const weekday = clock.weekday >= 1 && clock.weekday <= 5;
    if (!weekday || isNationalHoliday(clock.today) || clock.hour < QUOTES_DEADLINE_HOUR) return [];
    const launched = await repo.countQuoteHistory(clock.today, addDays(clock.today, 1));
    if (launched > 0) return [];
    return [
        {
            type: 'QUOTES_NOT_LAUNCHED',
            title: 'Cotações de hoje ainda não lançadas',
            body: null,
            count: 1,
            link: '/admin/cotacoes',
            severity: 'warning',
        },
    ];
}

/** Aviso com total e nomes; omitido quando não há nada. */
function namedItem(
    result: NamedCount,
    base: Omit<PendingNotification, 'body' | 'count'>,
): PendingNotification[] {
    if (result.total <= 0) return [];
    return [{ ...base,
body: formatNames(result.names, result.total),
count: result.total }];
}

async function galleryPendings(
    repo: PendingNotificationsRepository,
): Promise<PendingNotification[]> {
    const galleries = await repo.galleriesWithoutPhoto(NAMES_IN_BODY);
    return namedItem(galleries, {
        type: 'GALLERY_WITHOUT_PHOTO',
        title: 'Galerias ativas sem foto',
        link: '/admin/configuracoes?tab=galerias',
        severity: 'info',
    });
}

async function userPendings(
    repo: PendingNotificationsRepository,
    today: Date,
): Promise<PendingNotification[]> {
    // Cadastros incompletos não entram (SR-210): há muitos cadastros antigos sem foto,
    // propriedade ou nascimento, e o aviso nunca saía do sino. Seguem no cartão do
    // Painel Geral e no filtro da lista de pessoas.
    const [partners, expiring] = await Promise.all([
        repo.partnersWithoutLogo(NAMES_IN_BODY),
        // Validade de hoje até hoje + 30 (inclusive).
        repo.membershipsExpiring(today, addDays(today, MEMBERSHIP_WINDOW_DAYS + 1), NAMES_IN_BODY),
    ]);

    return [
        ...namedItem(partners, {
            type: 'PARTNER_WITHOUT_LOGO',
            title: 'Parceiros sem logo',
            link: '/admin/configuracoes?tab=parceiros',
            severity: 'info',
        }),
        ...namedItem(expiring, {
            type: 'MEMBERSHIP_EXPIRING',
            title: 'Associações vencendo em 30 dias',
            link: '/admin/usuarios',
            severity: 'warning',
        }),
    ];
}

/**
 * Pendências visíveis para um admin, conforme as permissões dele.
 * Ordem: avisos (warning) primeiro, depois informativos; dentro de cada grupo,
 * cursos, reservas de sala, cotações, galerias e pessoas (parceiros e associações).
 */
export async function computePendingNotifications(
    repo: PendingNotificationsRepository,
    permissions: string[],
    now: Date,
): Promise<PendingNotification[]> {
    const can = (permission: string) => permissions.includes(permission);
    const clock = brasiliaClock(now);
    const none = Promise.resolve<PendingNotification[]>([]);

    const groups = await Promise.all([
        can('READ_COURSE') ? coursePendings(repo, clock.today) : none,
        can('READ_COURSE') ? roomBookingPendings(repo, clock.today) : none,
        can('READ_MARKET_QUOTE') ? quotePendings(repo, clock) : none,
        can('READ_BANNER') ? galleryPendings(repo) : none,
        can('READ_USER') ? userPendings(repo, clock.today) : none,
    ]);

    const rank = (n: PendingNotification) => (n.severity === 'warning' ? 0 : 1);
    // sort é estável: mantém a ordem dos grupos dentro de cada severidade.
    return groups.flat().sort((a, b) => rank(a) - rank(b));
}
