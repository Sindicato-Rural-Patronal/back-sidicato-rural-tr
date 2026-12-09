import type { roomModel } from '../../generated/prisma/models/room.js';

export type { roomModel };

export interface RoomRepository {
    create(data: {
 name: string;
description: string;
maxCapacity: number
}): Promise<roomModel>;
    findById(id: string): Promise<roomModel | null>;
    /**
     * As salas pelos ids, **inclusive as excluídas** (a programação diz "não
     * existe ou foi excluída" só para o horário novo ou mudado).
     */
    findByIds(ids: string[]): Promise<roomModel[]>;
    findByName(name: string): Promise<roomModel | null>;
    findAll(skip?: number, take?: number): Promise<roomModel[]>;
    count(): Promise<number>;
    update(
        id: string,
        data: {
 name: string;
description: string;
maxCapacity: number 
},
    ): Promise<roomModel>;
    /** Soft-delete: os cursos antigos seguem apontando para a sala. */
    delete(id: string): Promise<boolean>;
    /**
     * Cursos não excluídos que terminam em `from` ou depois e usam a sala: como
     * sala principal ou num horário ativo da programação (decisão 008).
     */
    countFutureCourses(roomId: string, from: Date): Promise<number>;
    /** Reservas (eventos/reuniões) não excluídas que terminam em `from` ou depois. */
    countFutureBookings(roomId: string, from: Date): Promise<number>;
}
