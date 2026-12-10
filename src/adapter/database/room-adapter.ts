import type { PrismaClient } from '../../generated/prisma/client.js';
import type { RoomRepository } from '../../ports/external/room-repository.js';
import type { roomModel } from '../../generated/prisma/models/room.js';

export function createRoomAdapter(prisma: PrismaClient): RoomRepository {
    return new RoomAdapter(prisma);
}

/** Sala excluída não existe para nenhuma tela: some das listas e dos selects. */
const ATIVA = { isDeleted: false } as const;

export class RoomAdapter implements RoomRepository {
    constructor(private prisma: PrismaClient) {}

    create(data: {
 name: string;
description: string;
maxCapacity: number 
}): Promise<roomModel> {
        return this.prisma.room.create({ data });
    }

    findById(id: string): Promise<roomModel | null> {
        return this.prisma.room.findFirst({ where: { id,
...ATIVA } });
    }

    findByIds(ids: string[]): Promise<roomModel[]> {
        if (!ids.length) return Promise.resolve([]);
        return this.prisma.room.findMany({ where: { id: { in: ids } } });
    }

    findByName(name: string): Promise<roomModel | null> {
        return this.prisma.room.findFirst({ where: { name,
...ATIVA } });
    }

    findAll(skip?: number, take?: number): Promise<roomModel[]> {
        return this.prisma.room.findMany({ where: ATIVA,
orderBy: { name: 'asc' },
skip,
take });
    }

    count(): Promise<number> {
        return this.prisma.room.count({ where: ATIVA });
    }

    update(
        id: string,
        data: {
 name: string;
description: string;
maxCapacity: number 
},
    ): Promise<roomModel> {
        return this.prisma.room.update({ where: { id },
data });
    }

    // Soft-delete: o curso antigo e os horários continuam apontando para a
    // sala, então o histórico e a agenda de anos atrás continuam inteiros — a
    // sala só some das listas.
    async delete(id: string): Promise<boolean> {
        const { count } = await this.prisma.room.updateMany({
            where: { id,
...ATIVA },
            data: { isDeleted: true,
deletedAt: new Date() },
        });
        return count > 0;
    }

    // Cursos ainda por acontecer (ou em andamento) seguram a sala; os que já
    // terminaram, e os excluídos, não — é justamente por eles que a sala
    // ficava presa para sempre.
    countFutureCourses(roomId: string, from: Date): Promise<number> {
        return this.prisma.course.count({
            where: {
                isDeleted: false,
                endTime: { gte: from },
                // Sala principal, ou um horário da programação na sala (decisão 008).
                OR: [{ roomId }, { sessions: { some: { roomId,
                    isDeleted: false } } }],
            },
        });
    }

    // Reservas passadas ou excluídas também não impedem.
    countFutureBookings(roomId: string, from: Date): Promise<number> {
        return this.prisma.roomBooking.count({ where: { roomId,
isDeleted: false,
endTime: { gte: from } } });
    }
}
