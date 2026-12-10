import type { PrismaClient } from '../../generated/prisma/client.js';
import type {
    BookingType,
    ConflictGuard,
    GuardedWrite,
    OccupantExclusion,
    RoomBookingCreateData,
    RoomBookingFilters,
    RoomBookingItem,
    RoomBookingRepository,
    RoomBookingUpdateData,
    RoomOccupant,
    RoomScheduleItem,
    PublicEventItem,
} from '../../ports/external/room-booking-repository.js';
import { courseDay, courseSeats, deadlineTime } from '../../lib/course-registration-rules.js';
import { searchKey } from './list-filters.js';

export function createRoomBookingAdapter(prisma: PrismaClient): RoomBookingRepository {
    return new RoomBookingAdapter(prisma);
}

const insensitive = (value: string) => ({ contains: value,
mode: 'insensitive' as const });

/** Filtros da listagem e da exportação (com `ids`, só esses). */
export function buildRoomBookingWhere(f: RoomBookingFilters) {
    if (f.ids?.length) return { isDeleted: false,
id: { in: f.ids } };
    const search = f.search?.trim();
    return {
        isDeleted: false,
        // Sobrepõe o período: começa antes do fim e termina depois do início.
        ...(f.to && { startTime: { lt: f.to } }),
        ...(f.from && { endTime: { gt: f.from } }),
        ...(f.roomId && { roomId: f.roomId }),
        ...(f.type && { type: f.type }),
        ...(search && {
            OR: [
                // Sem acento: o titulo do evento vai para o site e agora guarda
                // acento e caixa como foi digitado (coluna titleSearch, trigger).
                { titleSearch: { contains: searchKey(search) } },
                { title: insensitive(search) },
                { description: insensitive(search) },
                { responsibleName: insensitive(search) },
                { responsible: { name: insensitive(search) } },
            ],
        }),
    };
}

export const roomBookingSelect = {
    id: true,
    type: true,
    title: true,
    description: true,
    publicOnSite: true,
    publicDescription: true,
    roomId: true,
    startTime: true,
    endTime: true,
    responsibleName: true,
    seriesId: true,
    room: { select: { name: true } },
    responsible: { select: { id: true,
name: true } },
} as const;

type BookingRow = Omit<RoomBookingItem, 'roomName'> & { room: { name: string } };

export function toRoomBookingItem(row: BookingRow): RoomBookingItem {
    const { room, ...rest } = row;
    return { ...rest,
roomName: room.name,
responsible: row.responsible ?? null };
}

/**
 * Quem ocupa a sala em [start, end), por início: os horários da programação
 * (CourseSession ativo, em sala, de curso não excluído; decisão 008) e as
 * reservas não excluídas. `exclude.courseId` tira todos os horários do curso
 * que está sendo gravado; `exclude.bookingId`, a reserva editada.
 * Compartilhado com o adapter de cursos (a programação também respeita reservas).
 */
export async function findRoomOccupants(
    prisma: PrismaClient,
    roomId: string,
    start: Date,
    end: Date,
    exclude?: OccupantExclusion,
): Promise<RoomOccupant[]> {
    const overlap = { roomId,
isDeleted: false,
startTime: { lt: end },
endTime: { gt: start } };
    // Em sequência: dentro de transação interativa as consultas usam a mesma conexão.
    const sessions: {
        courseId: string;
        startTime: Date;
        endTime: Date;
        course: { name: string };
    }[] = await prisma.courseSession.findMany({
        where: { ...overlap,
            course: { isDeleted: false },
            ...(exclude?.courseId && { courseId: { not: exclude.courseId } }) },
        select: { courseId: true,
            startTime: true,
            endTime: true,
            course: { select: { name: true } } },
    });
    const bookings: {
 id: string;
type: BookingType;
title: string;
startTime: Date;
endTime: Date 
}[] =
        await prisma.roomBooking.findMany({
            where: { ...overlap,
...(exclude?.bookingId && { id: { not: exclude.bookingId } }) },
            select: { id: true,
type: true,
title: true,
startTime: true,
endTime: true },
        });
    return [
        ...sessions.map(s => ({ kind: 'COURSE' as const,
            id: s.courseId,
            title: s.course.name,
            startTime: s.startTime,
            endTime: s.endTime })),
        ...bookings.map(b => ({ kind: b.type,
id: b.id,
title: b.title,
startTime: b.startTime,
endTime: b.endTime })),
    ].sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
}

// Serializa as gravações que ocupam a mesma sala (duas pessoas marcando o mesmo
// horário ao mesmo tempo): trava liberada no fim da transação. Reservas e cursos
// usam a MESMA chave (course-adapter.ts), senão um curso e uma reserva gravados
// juntos passariam os dois pela checagem de conflito.
export async function lockRoom(tx: PrismaClient, roomId: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`room-booking:${roomId}`}))`;
}

type ScheduleSessionRow = {
    id: string;
    courseId: string;
    roomId: string | null;
    startTime: Date;
    endTime: Date;
    room: { name: string } | null;
    externalPlace: { name: string } | null;
    course: {
        name: string;
        status: string;
        registrationDeadline: Date | null;
        seats: number | null;
        room: { maxCapacity: number } | null;
        _count: { courseUserRegistration: number };
    };
};

class RoomBookingAdapter implements RoomBookingRepository {
    constructor(private prisma: PrismaClient) {}

    async list(filters: RoomBookingFilters): Promise<RoomBookingItem[]> {
        const rows: BookingRow[] = await this.prisma.roomBooking.findMany({
            where: buildRoomBookingWhere(filters),
            select: roomBookingSelect,
            orderBy: [{ startTime: 'asc' }, { title: 'asc' }],
        });
        return rows.map(toRoomBookingItem);
    }

    async schedule({ from, to, roomId, includeExternal }: {
        from: Date;
        to: Date;
        roomId?: string;
        includeExternal?: boolean;
    }): Promise<RoomScheduleItem[]> {
        const overlap = { isDeleted: false,
            startTime: { lt: to },
            endTime: { gt: from } };
        // Curso: um item por horário (decisão 008). Externo só quando pedido e
        // sem filtro de sala. Os dados do curso vêm junto (sem N+1).
        const place = roomId ? { roomId } : includeExternal ? {} : { roomId: { not: null } };
        const sessions: ScheduleSessionRow[] = await this.prisma.courseSession.findMany({
            where: { ...overlap,
                ...place,
                course: { isDeleted: false } },
            select: {
                id: true,
                courseId: true,
                roomId: true,
                startTime: true,
                endTime: true,
                room: { select: { name: true } },
                externalPlace: { select: { name: true } },
                course: {
                    select: {
                        name: true,
                        status: true,
                        registrationDeadline: true,
                        seats: true,
                        room: { select: { maxCapacity: true } },
                        _count: { select: { courseUserRegistration: { where: { isDeleted: false } } } },
                    },
                },
            },
        });
        const bookings: BookingRow[] = await this.prisma.roomBooking.findMany({
            where: { ...overlap,
                ...(roomId && { roomId }) },
            select: roomBookingSelect,
        });
        const items: RoomScheduleItem[] = [
            ...sessions.map(s => ({
                kind: 'COURSE' as const,
                id: s.courseId,
                sessionId: s.id,
                title: s.course.name,
                roomId: s.roomId,
                roomName: s.room?.name ?? null,
                placeName: s.externalPlace?.name ?? null,
                startTime: s.startTime,
                endTime: s.endTime,
                status: s.course.status,
                seriesId: null,
                publicOnSite: false,
                enrolled: s.course._count.courseUserRegistration,
                maxStudents: courseSeats(s.course),
                registrationDeadline: s.course.registrationDeadline
                    ? courseDay(s.course.registrationDeadline)
                    : null,
                registrationDeadlineTime: deadlineTime(s.course.registrationDeadline),
            })),
            ...bookings.map(b => ({
                kind: b.type,
                id: b.id,
                sessionId: null,
                title: b.title,
                roomId: b.roomId,
                roomName: b.room.name,
                placeName: null,
                startTime: b.startTime,
                endTime: b.endTime,
                status: null,
                seriesId: b.seriesId,
                publicOnSite: b.publicOnSite,
                // Campos só de curso.
                enrolled: null,
                maxStudents: null,
                registrationDeadline: null,
                registrationDeadlineTime: null,
            })),
        ];
        return items.sort((a, b) => a.startTime.getTime() - b.startTime.getTime() || a.title.localeCompare(b.title));
    }

    async listPublicEvents(from: Date, limit: number): Promise<PublicEventItem[]> {
        const rows: {
            id: string;
            title: string;
            publicDescription: string | null;
            startTime: Date;
            endTime: Date;
            room: { name: string };
        }[] = await this.prisma.roomBooking.findMany({
            // Reunião nunca vai para o site, mesmo que a flag fique marcada.
            where: { isDeleted: false,
publicOnSite: true,
type: 'EVENT',
endTime: { gte: from } },
            select: {
                id: true,
                title: true,
                publicDescription: true,
                startTime: true,
                endTime: true,
                room: { select: { name: true } },
            },
            orderBy: [{ startTime: 'asc' }, { title: 'asc' }],
            take: limit,
        });
        return rows.map(r => ({
            id: r.id,
            title: r.title,
            description: r.publicDescription,
            startTime: r.startTime,
            endTime: r.endTime,
            roomName: r.room.name,
        }));
    }

    async findById(id: string): Promise<RoomBookingItem | null> {
        const row: BookingRow | null = await this.prisma.roomBooking.findFirst({
            where: { id,
isDeleted: false },
            select: roomBookingSelect,
        });
        return row ? toRoomBookingItem(row) : null;
    }

    occupants(roomId: string, start: Date, end: Date, exclude?: OccupantExclusion): Promise<RoomOccupant[]> {
        return findRoomOccupants(this.prisma, roomId, start, end, exclude);
    }

    async createMany(rows: RoomBookingCreateData[], guard: ConflictGuard): Promise<GuardedWrite<string[]>> {
        const roomId = rows[0].roomId;
        const start = new Date(Math.min(...rows.map(r => r.startTime.getTime())));
        const end = new Date(Math.max(...rows.map(r => r.endTime.getTime())));
        return this.prisma.$transaction(async (tx: unknown) => {
            const t = tx as PrismaClient;
            await lockRoom(t, roomId);
            const conflict = guard(await findRoomOccupants(t, roomId, start, end));
            if (conflict) return { conflict };
            const ids: string[] = [];
            for (const data of rows) {
                const created: { id: string } = await t.roomBooking.create({ data,
select: { id: true } });
                ids.push(created.id);
            }
            return { result: ids };
        });
    }

    async update(
        id: string,
        data: RoomBookingUpdateData,
        slot: {
 roomId: string;
startTime: Date;
endTime: Date 
},
        guard: ConflictGuard | null,
    ): Promise<GuardedWrite<RoomBookingItem>> {
        return this.prisma.$transaction(async (tx: unknown) => {
            const t = tx as PrismaClient;
            if (guard) {
                await lockRoom(t, slot.roomId);
                const occupants = await findRoomOccupants(t, slot.roomId, slot.startTime, slot.endTime, { bookingId: id });
                const conflict = guard(occupants);
                if (conflict) return { conflict };
            }
            const row: BookingRow = await t.roomBooking.update({ where: { id },
data,
select: roomBookingSelect });
            return { result: toRoomBookingItem(row) };
        });
    }

    async softDelete(booking: RoomBookingItem, scope: 'one' | 'future'): Promise<number> {
        const now = new Date();
        const where =
            scope === 'future' && booking.seriesId
                ? { seriesId: booking.seriesId,
isDeleted: false,
startTime: { gte: booking.startTime } }
                : { id: booking.id,
isDeleted: false };
        const { count }: { count: number } = await this.prisma.roomBooking.updateMany({
            where,
            data: { isDeleted: true,
deletedAt: now },
        });
        return count;
    }

    async personExists(userDataId: string): Promise<boolean> {
        return (await this.prisma.userData.count({ where: { id: userDataId,
isDeleted: false } })) > 0;
    }

    async roomExists(roomId: string): Promise<boolean> {
        return (await this.prisma.room.count({ where: { id: roomId,
isDeleted: false } })) > 0;
    }
}
