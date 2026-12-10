import type { PrismaClient } from '../../generated/prisma/client.js';
import { semRegistro } from './prisma-errors.js';
import { buildCourseListWhere } from './list-filters.js';
import { findRoomOccupants, lockRoom } from './room-booking-adapter.js';
import { lockCourseSeats } from './registration-adapter.js';
import type { RoomOccupant } from '../../ports/external/room-booking-repository.js';
import type {
    CourseRepository,
    CourseWithDetails,
    CourseCreateData,
    CourseUpdateData,
    CourseListFilters,
    CourseListOrder,
    CourseScheduleSave,
    CourseScheduleSaved,
    SessionSnapshot,
    SessionToCheck,
    SessionWrite,
} from '../../ports/external/course-repository.js';
import { sameSessions } from '../../lib/course-schedule.js';
import type { courseModel } from '../../generated/prisma/models/course.js';
import type { CoursePhotoModel } from '../../generated/prisma/models.js';

export function createCourseAdapter(prisma: PrismaClient): CourseRepository {
    return new CourseAdapter(prisma);
}

/**
 * Trava a linha do curso até o fim da transação e diz se ele ainda está ativo
 * (lido depois da trava). `FOR NO KEY UPDATE`: duas gravações do curso, ou a
 * gravação e a exclusão, passam uma de cada vez, mas a inscrição (que só
 * referencia o curso, com `FOR KEY SHARE`) não espera por ela.
 */
async function lockCourse(tx: PrismaClient, courseId: string): Promise<boolean> {
    const rows: { isDeleted: boolean }[] = await tx.$queryRaw`
        SELECT "isDeleted" FROM "course" WHERE id = ${courseId} FOR NO KEY UPDATE`;
    return rows.length > 0 && !rows[0].isDeleted;
}

type SessionOrder = { startTime: 'asc' } | { id: 'asc' };
const SESSION_ORDER: SessionOrder[] = [{ startTime: 'asc' }, { id: 'asc' }];

const courseIncludes = {
    room: { select: { name: true,
maxCapacity: true } },
    photos: { where: { isDeleted: false } },
    // Programação (decisão 008): os horários ativos, por início, com o lugar.
    sessions: {
        where: { isDeleted: false },
        orderBy: SESSION_ORDER,
        select: {
            id: true,
            startTime: true,
            endTime: true,
            roomId: true,
            room: { select: { id: true,
                name: true } },
            externalPlace: { select: { id: true,
                name: true,
                description: true } },
        },
    },
    _count: { select: { courseUserRegistration: { where: { isDeleted: false } } } },
    instructors: {
        where: { isDeleted: false },
        include: {
            instructor: {
                include: { userData: { select: { id: true,
name: true,
avatar: true } } },
            },
        },
    },
} as const;

export class CourseAdapter implements CourseRepository {
    constructor(private prisma: PrismaClient) {}

    findById(id: string): Promise<CourseWithDetails | null> {
        return this.prisma.course.findFirst({
            where: { id,
isDeleted: false },
            include: courseIncludes,
        }) as Promise<CourseWithDetails | null>;
    }

    findAll(
        filters?: CourseListFilters,
        skip?: number,
        take?: number,
        order: CourseListOrder = 'asc',
    ): Promise<CourseWithDetails[]> {
        return this.prisma.course.findMany({
            where: buildCourseListWhere(filters),
            include: courseIncludes,
            orderBy: [{ startTime: order }, { id: 'asc' }],
            skip,
            take,
        }) as Promise<CourseWithDetails[]>;
    }

    async years(): Promise<number[]> {
        // So a data de inicio de cada curso; sao poucas centenas de linhas e
        // evita SQL cru so para um DISTINCT de ano.
        const rows = await this.prisma.course.findMany({
            where: { isDeleted: false },
            select: { startTime: true },
        });
        const anos = new Set((rows as { startTime: Date }[]).map(r => r.startTime.getUTCFullYear()));
        return [...anos].sort((a, b) => b - a);
    }

    count(filters?: CourseListFilters): Promise<number> {
        return this.prisma.course.count({ where: buildCourseListWhere(filters) });
    }

    async update(id: string, data: CourseUpdateData): Promise<courseModel | null> {
        try {
            const { roomId, ...rest } = data;
            const updateData = roomId ? { ...rest,
room: { connect: { id: roomId } } } : rest;
            return await this.prisma.course.update({ where: { id },
data: updateData });
        } catch (e) {
            return semRegistro(e, null);
        }
    }

    async delete(id: string): Promise<boolean> {
        try {
            const now = new Date();
            // Atômico: ou apaga tudo (curso + fotos + inscrições + horários) ou nada.
            // O curso primeiro: a trava da linha dele vem antes da dos horários, na
            // mesma ordem da gravação da programação (saveWithSchedule).
            await this.prisma.$transaction([
                this.prisma.course.update({
                    where: { id },
                    data: { isDeleted: true,
deletedAt: now },
                }),
                this.prisma.coursePhoto.updateMany({
                    where: { courseId: id },
                    data: { isDeleted: true,
deletedAt: now },
                }),
                this.prisma.courseUserRegistration.updateMany({
                    where: { courseId: id },
                    data: { isDeleted: true,
deletedAt: now },
                }),
                // Os horários da programação deixam de ocupar a sala (decisão 008).
                this.prisma.courseSession.updateMany({
                    where: { courseId: id,
                        isDeleted: false },
                    data: { isDeleted: true,
                        deletedAt: now },
                }),
            ]);
            return true;
        } catch (e) {
            return semRegistro(e, false);
        }
    }

    async addPhoto(courseId: string, url: string, caption?: string): Promise<CoursePhotoModel> {
        return this.prisma.coursePhoto.create({
            data: { courseId,
url,
caption },
        }) as Promise<CoursePhotoModel>;
    }

    async deletePhoto(photoId: string): Promise<boolean> {
        try {
            await this.prisma.coursePhoto.update({
                where: { id: photoId },
                data: { isDeleted: true,
deletedAt: new Date() },
            });
            return true;
        } catch (e) {
            return semRegistro(e, false);
        }
    }

    // Programação (decisão 008): horários e reservas dividem a agenda da sala.
    // A checagem e a gravação ficam na mesma transação, com as salas travadas.
    async saveWithSchedule<C>(save: CourseScheduleSave<C>): Promise<CourseScheduleSaved<C>> {
        try {
            return await this.prisma.$transaction(async (tx: unknown): Promise<CourseScheduleSaved<C>> => {
                const t = tx as PrismaClient;
                const schedule = save.schedule;
                // Travas sempre na mesma ordem (o curso, as salas em ordem crescente,
                // depois as vagas): duas gravações nunca esperam uma pela outra em círculo.
                // O curso primeiro: duas gravações do mesmo curso (duas abas) passam uma
                // de cada vez, e a segunda vê o que a primeira gravou.
                if (save.courseId) {
                    if (!(await lockCourse(t, save.courseId))) return { notFound: true };
                    if (save.expectedSessions) {
                        const current: SessionSnapshot[] = await t.courseSession.findMany({
                            where: { courseId: save.courseId,
                                isDeleted: false },
                            select: { id: true,
                                startTime: true,
                                endTime: true,
                                roomId: true,
                                externalPlaceId: true },
                        });
                        if (!sameSessions(current, save.expectedSessions)) return { stale: true };
                    }
                }
                const byRoom = new Map<string, SessionToCheck[]>();
                for (const c of schedule?.check ?? []) byRoom.set(c.roomId, [...(byRoom.get(c.roomId) ?? []), c]);
                const roomIds = [...byRoom.keys()].sort();
                for (const roomId of roomIds) await lockRoom(t, roomId);
                if (save.courseId && (save.lockSeats || save.seatsFloor !== undefined)) {
                    await lockCourseSeats(t, save.courseId);
                }

                // Vagas antes do conflito, na ordem das validações (decisão 008, item 6.1).
                if (save.courseId && save.seatsFloor !== undefined) {
                    const enrolled = await t.courseUserRegistration.count({ where: { courseId: save.courseId,
                        isDeleted: false } });
                    if (enrolled > save.seatsFloor) {
                        return { seatsShort: { enrolled,
                            seats: save.seatsFloor } };
                    }
                }

                if (roomIds.length) {
                    const occupants = new Map<string, RoomOccupant[]>();
                    for (const roomId of roomIds) {
                        const entries = byRoom.get(roomId)!;
                        const from = new Date(Math.min(...entries.map(e => e.startTime.getTime())));
                        const to = new Date(Math.max(...entries.map(e => e.endTime.getTime())));
                        occupants.set(roomId, await findRoomOccupants(t, roomId, from, to, save.courseId ? { courseId: save.courseId } : undefined));
                    }
                    const conflicts = save.guard(occupants);
                    if (conflicts.length) return { conflicts };
                }

                const course: { id: string } = save.courseId
                    ? await t.course.update({ where: { id: save.courseId,
                        isDeleted: false },
                        data: save.data,
                        select: { id: true } })
                    : await t.course.create({ data: save.data as CourseCreateData,
                        select: { id: true } });

                if (schedule) {
                    const now = new Date();
                    if (schedule.removeIds.length) {
                        await t.courseSession.updateMany({
                            where: { id: { in: schedule.removeIds },
                                courseId: course.id,
                                isDeleted: false },
                            data: { isDeleted: true,
                                deletedAt: now },
                        });
                    }
                    const place = (s: SessionWrite) => ({ startTime: s.startTime,
                        endTime: s.endTime,
                        roomId: s.roomId,
                        externalPlaceId: s.externalPlaceId });
                    for (const s of schedule.sessions) {
                        if (s.id && s.changed) await t.courseSession.update({ where: { id: s.id },
                            data: place(s) });
                    }
                    const created = schedule.sessions.filter(s => !s.id).map(s => ({ courseId: course.id,
                        ...place(s) }));
                    if (created.length) await t.courseSession.createMany({ data: created });
                    for (const p of schedule.placeDescriptions) {
                        await t.externalPlace.update({ where: { id: p.id },
                            data: { description: p.description } });
                    }
                }
                return { result: course };
            }, {
                // Um curso convertido de 60 dias com o "Começa em" mudado faz uns 60
                // UPDATEs; o padrão (5 s) é curto. maxWait: espera por uma conexão livre.
                maxWait: 5000,
                timeout: 15000,
            });
        } catch (e) {
            // Curso que sumiu no meio (P2025): 404. O resto sobe.
            semRegistro(e, null);
            return { notFound: true };
        }
    }
}
