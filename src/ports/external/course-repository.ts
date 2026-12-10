import type { courseModel, CoursePhotoModel } from '../../generated/prisma/models.js';
import { CourseStatus } from '../../generated/prisma/enums.js';
import type { RoomOccupant } from './room-booking-repository.js';

export { CourseStatus };

export type CourseCreateData = {
    name: string;
    description: string;
    /** Sala principal, derivada da programação; null = nenhum horário em sala. */
    roomId: string | null;
    startTime: Date;
    endTime: Date;
    status?: CourseStatus;
    price?: number;
    workloadHours?: number;
    registrationDeadline?: Date;
    observations?: string;
    eventNumber?: string;
    minStudents?: number;
    /** Vagas do curso; null = capacidade da sala principal. */
    seats?: number | null;
};

export type CourseUpdateData = {
    name?: string;
    description?: string;
    roomId?: string | null;
    startTime?: Date;
    endTime?: Date;
    status?: CourseStatus;
    bannerUrl?: string;
    /** Miniatura da capa (cards); null quando não deu para gerar. */
    bannerThumbUrl?: string | null;
    price?: number;
    workloadHours?: number;
    registrationDeadline?: Date | null;
    observations?: string | null;
    eventNumber?: string | null;
    minStudents?: number;
    preEnrolled?: number;
    waitlist?: number;
    seats?: number | null;
};

/** Horário ativo da programação, com o lugar (decisão 008). */
export type CourseSessionDetail = {
    id: string;
    /** Hora de parede (decisão 004). */
    startTime: Date;
    endTime: Date;
    roomId: string | null;
    room: {
        id: string;
        name: string;
    } | null;
    externalPlace: {
        id: string;
        name: string;
        description: string | null;
    } | null;
};

export type CourseWithDetails = courseModel & {
    /** Sala principal (decisão 008); null = curso sem horário em sala. */
    room: {
        name: string;
        maxCapacity: number;
    } | null;
    photos: CoursePhotoModel[];
    /** Horários ativos, por início. */
    sessions: CourseSessionDetail[];
    _count: { courseUserRegistration: number };
    instructors: Array<{
        id: string;
        title: string | null;
        category: string | null;
        instructor: {
            id: string;
            bio: string | null;
            linkedin: string | null;
            instagram: string | null;
            facebook: string | null;
            userData: {
 id: string;
name: string;
avatar: string | null 
};
        };
    }>;
};

export type CourseListFilters = {
    status?: CourseStatus;
    /** Titulo ou numero do evento. */
    search?: string;
    /** Ano de inicio do curso. Filtro proprio, separado da busca por texto. */
    year?: number;
    /** So os que comecam neste instante (hora de parede) ou depois: `startTime >= startsFrom`. */
    startsFrom?: Date;
    /** So os que comecam antes deste instante: `startTime < startsBefore`. */
    startsBefore?: Date;
    /** So os que ainda nao terminaram neste instante (hora de parede): `endTime >= endsFrom`. */
    endsFrom?: Date;
    /** So os que ja terminaram: `endTime < endedBefore`. */
    endedBefore?: Date;
};

/** Um horário da programação a gravar (decisão 008). */
export type SessionWrite = {
    /** Horário que já existe; null = criar. */
    id: string | null;
    startTime: Date;
    endTime: Date;
    roomId: string | null;
    externalPlaceId: string | null;
    /** Novo ou mudou. Horário com id que não mudou não é regravado. */
    changed: boolean;
};

/** Um horário ativo do curso como o plano o leu (para ver se mudou no meio). */
export type SessionSnapshot = {
    id: string;
    startTime: Date;
    endTime: Date;
    roomId: string | null;
    externalPlaceId: string | null;
};

/** Horário em sala a conferir contra a ocupação da sala. */
export type SessionToCheck = {
    index: number;
    startTime: Date;
    endTime: Date;
    roomId: string;
};

export type ScheduleWrite = {
    sessions: SessionWrite[];
    /** Horários ativos do curso que saíram: marcados como excluídos. */
    removeIds: string[];
    /** Descrições novas de locais externos que já existiam. */
    placeDescriptions: {
        id: string;
        description: string;
    }[];
    /** Os horários novos ou mudados em sala. */
    check: SessionToCheck[];
};

/**
 * Recebe os ocupantes de cada sala conferida (sem os horários do próprio
 * curso) e devolve os conflitos; vazio = pode gravar. Chamado dentro da
 * transação, com as salas travadas.
 */
export type ScheduleGuard<C> = (occupantsByRoom: Map<string, RoomOccupant[]>) => C[];

export type CourseScheduleSave<C> = {
    /** null = criar o curso. */
    courseId: string | null;
    data: CourseCreateData | CourseUpdateData;
    /** null = a programação não muda. */
    schedule: ScheduleWrite | null;
    guard: ScheduleGuard<C>;
    /**
     * Trava as vagas do curso (`lockCourseSeats`, a mesma das inscrições): o
     * PATCH que muda `seats`, ou a sala principal de um curso com `seats` nulo.
     */
    lockSeats?: boolean;
    /**
     * As vagas que valem depois da gravação, quando mudam: contadas com a trava,
     * as inscrições ativas não podem passar delas.
     */
    seatsFloor?: number;
    /**
     * Os horários ativos do curso que o plano leu, fora da transação. Com a
     * trava do curso, o adapter confere que ainda são os mesmos (id, início,
     * fim, sala e lugar externo); se não forem, devolve `{ stale: true }` e não
     * grava nada. Só no PATCH que grava a programação.
     */
    expectedSessions?: SessionSnapshot[];
};

export type CourseScheduleSaved<C> =
    | { result: { id: string } }
    | { conflicts: C[] }
    | {
 seatsShort: {
        enrolled: number;
        seats: number;
    } 
}
    | { notFound: true }
    /** A programação mudou depois de lida (outra aba gravou antes). */
    | { stale: true };

/** Ordem pelo inicio do curso: `asc` = mais cedo primeiro (padrao). */
export type CourseListOrder = 'asc' | 'desc';

export interface CourseRepository {
    findById(id: string): Promise<CourseWithDetails | null>;
    findAll(filters?: CourseListFilters, skip?: number, take?: number, order?: CourseListOrder): Promise<CourseWithDetails[]>;
    count(filters?: CourseListFilters): Promise<number>;
    /** Anos que tem curso cadastrado, do mais recente para o mais antigo. */
    years(): Promise<number[]>;
    update(id: string, data: CourseUpdateData): Promise<courseModel | null>;
    delete(id: string): Promise<boolean>;
    /**
     * Grava o curso e a programação numa transação (decisão 008, item 5). As
     * travas vão sempre na mesma ordem: a linha do curso (PATCH; curso excluído
     * → `notFound`; programação diferente da lida → `stale`), cada sala dos
     * horários a conferir, em ordem crescente de id, e as vagas. Lê os
     * ocupantes de cada sala no intervalo dos horários dela (sem o próprio
     * curso); passa pelo `guard`; trava as vagas quando `seatsFloor` vem; e só
     * então grava o curso (com o bloco e a sala principal derivados), os
     * horários (cria, atualiza, marca excluídos) e as descrições dos lugares.
     */
    saveWithSchedule<C>(save: CourseScheduleSave<C>): Promise<CourseScheduleSaved<C>>;
    addPhoto(courseId: string, url: string, caption?: string): Promise<CoursePhotoModel>;
    deletePhoto(photoId: string): Promise<boolean>;
}
