import type { PrismaClient } from '../../generated/prisma/client.js';
import { semRegistro } from './prisma-errors.js';
import { courseSeats } from '../../lib/course-registration-rules.js';
import type { courseUserRegistrationModel } from '../../generated/prisma/models/courseUserRegistration.js';
import type {
    CourseRegistrationFilters,
    RegistrationRepository,
    RegistrationWithUserData,
    RegistrationFichaFile,
} from '../../ports/external/registration-repository.js';

/**
 * Trava as vagas do curso até o fim da transação (pg_advisory_xact_lock). Toda
 * gravação que conta as inscrições e insere (`createWithCapacity` e o
 * `register-full`) pega esta trava ANTES de contar, em READ COMMITTED: cada
 * consulta depois dela já vê o que a anterior gravou. Antes era Serializable
 * com nova tentativa, mas o conflito do driver adapter não era reconhecido
 * (nova tentativa nunca rodava) e, mesmo reconhecido, várias inscrições ao
 * mesmo tempo esgotavam as tentativas e quem perdia levava 500.
 */
export async function lockCourseSeats(tx: PrismaClient, courseId: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`course-seats:${courseId}`}))`;
}

/**
 * As vagas que valem do curso (`courseSeats`), lidas na transação. Chame
 * DEPOIS de `lockCourseSeats`: a edição do curso que muda as vagas pega a mesma
 * trava (decisão 008, item 6.8), então a inscrição e a edição não se cruzam.
 * Curso inexistente → 0 (nenhuma vaga).
 */
export async function readCourseSeats(tx: PrismaClient, courseId: string): Promise<number> {
    const course: {
        seats: number | null;
        room: { maxCapacity: number } | null;
    } | null = await tx.course.findFirst({
        where: { id: courseId },
        select: {
            seats: true,
            room: { select: { maxCapacity: true } },
        },
    });
    return course ? courseSeats(course) : 0;
}

const userDataSelect = {
    id: true,
    name: true,
    // Apelido: as etiquetas e os crachás dos inscritos (SR-190).
    nickname: true,
    email: true,
    phone: true,
    cpf: true,
    avatar: true,
    birthDate: true,
    boardMember: true,
    boardPosition: true,
    // Selo "Associado" na lista de inscritos.
    memberStatus: true,
    membershipValidUntil: true,
    publicContact: { select: { title: true } },
    // Selo "Parceira": empresas parceiras às quais a pessoa está vinculada.
    companyMemberships: {
        where: { company: { isPartner: true,
isDeleted: false } },
        select: { company: { select: { name: true,
tradeName: true } } },
    },
} as const;

// Só metadados da ficha — nunca os bytes (`data`) na listagem.
const fichaMetaSelect = { select: { id: true,
filename: true,
createdAt: true } } as const;

const registrationInclude = { userData: { select: userDataSelect },
ficha: fichaMetaSelect } as const;

/**
 * As inscrições ativas do curso, com o filtro de confirmação da lista do
 * painel (SR-157). A página e a contagem usam o mesmo `where`, para o `total`
 * bater com a lista. Sem filtro, o `where` é o de sempre.
 */
function courseRegistrationsWhere(courseId: string, filters?: CourseRegistrationFilters) {
    return {
        courseId,
        isDeleted: false,
        ...(filters?.confirmed !== undefined && { confirmed: filters.confirmed }),
    };
}

export function createRegistrationAdapter(prisma: PrismaClient): RegistrationRepository {
    return new RegistrationAdapter(prisma);
}

class RegistrationAdapter implements RegistrationRepository {
    constructor(private prisma: PrismaClient) {}

    create(courseId: string, userDataId: string): Promise<courseUserRegistrationModel> {
        return this.prisma.courseUserRegistration.create({
            data: { courseId,
userDataId },
        });
    }

    async createWithCapacity(
        courseId: string,
        userDataId: string,
        options?: { confirmed?: boolean },
    ): Promise<courseUserRegistrationModel | 'FULL'> {
        // Conta e insere com as vagas do curso travadas: as inscrições do mesmo
        // curso entram uma de cada vez e ninguém estoura a lotação. As vagas
        // são lidas depois da trava, com a edição do curso fora do caminho.
        return this.prisma.$transaction(async (tx: unknown) => {
            const t = tx as PrismaClient;
            await lockCourseSeats(t, courseId);
            const maxCapacity = await readCourseSeats(t, courseId);
            const count = await t.courseUserRegistration.count({
                where: { courseId,
isDeleted: false },
            });
            if (count >= maxCapacity) return 'FULL' as const;
            return await t.courseUserRegistration.create({
                data: { courseId,
userDataId,
confirmed: options?.confirmed ?? false },
            });
        });
    }

    findById(id: string): Promise<RegistrationWithUserData | null> {
        return this.prisma.courseUserRegistration.findFirst({
            where: { id,
isDeleted: false },
            include: registrationInclude,
        });
    }

    findByCourseId(
        courseId: string,
        skip?: number,
        take?: number,
        filters?: CourseRegistrationFilters,
    ): Promise<RegistrationWithUserData[]> {
        return this.prisma.courseUserRegistration.findMany({
            where: courseRegistrationsWhere(courseId, filters),
            include: registrationInclude,
            // Ordem de chegada: a inscrição mais antiga primeiro (o `id` desempata
            // as que entraram no mesmo instante, para a paginação não repetir linha).
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            skip,
            take,
        });
    }

    countByCourseId(courseId: string, filters?: CourseRegistrationFilters): Promise<number> {
        return this.prisma.courseUserRegistration.count({ where: courseRegistrationsWhere(courseId, filters) });
    }

    findByUserDataAndCourse(
        userDataId: string,
        courseId: string,
    ): Promise<courseUserRegistrationModel | null> {
        return this.prisma.courseUserRegistration.findFirst({
            where: { userDataId,
courseId,
isDeleted: false },
        });
    }

    count(filter?: { since?: Date }): Promise<number> {
        return this.prisma.courseUserRegistration.count({
            where: {
                isDeleted: false,
                ...(filter?.since && { createdAt: { gte: filter.since } }),
            },
        });
    }

    setConfirmed(id: string, confirmed: boolean): Promise<courseUserRegistrationModel | null> {
        return this.prisma.courseUserRegistration.update({ where: { id },
data: { confirmed } });
    }

    setAttended(id: string, attended: boolean | null): Promise<courseUserRegistrationModel> {
        return this.prisma.courseUserRegistration.update({ where: { id },
data: { attended } });
    }

    async setNotes(id: string, notes: string | null): Promise<courseUserRegistrationModel | null> {
        try {
            return await this.prisma.courseUserRegistration.update({ where: { id,
isDeleted: false },
data: { notes } });
        } catch (e) {
            return semRegistro(e, null);
        }
    }

    async setAttendedForUnmarked(courseId: string, attended: boolean): Promise<number> {
        const { count } = await this.prisma.courseUserRegistration.updateMany({
            where: { courseId,
isDeleted: false,
confirmed: true,
attended: null },
            data: { attended },
        });
        return count;
    }

    async confirmAll(courseId: string): Promise<number> {
        const { count } = await this.prisma.courseUserRegistration.updateMany({
            where: { courseId,
isDeleted: false,
confirmed: false },
            data: { confirmed: true },
        });
        return count;
    }

    async delete(id: string): Promise<boolean> {
        try {
            await this.prisma.courseUserRegistration.update({
                where: { id },
                data: { isDeleted: true,
deletedAt: new Date() },
            });
            return true;
        } catch (e) {
            return semRegistro(e, false);
        }
    }

    async setFicha(
        registrationId: string,
        data: Buffer,
        filename: string,
        mimeType: string,
    ): Promise<void> {
        await this.prisma.registrationFicha.upsert({
            where: { registrationId },
            // Buffer e um Uint8Array no runtime; so o generico do ArrayBuffer
            // difere. Copiar o anexo inteiro so para agradar o tipo seria caro.
            create: { registrationId,
data: data as Uint8Array<ArrayBuffer>,
filename,
mimeType },
            update: { data: data as Uint8Array<ArrayBuffer>,
filename,
mimeType },
        });
    }

    async getFicha(registrationId: string): Promise<RegistrationFichaFile | null> {
        const row = await this.prisma.registrationFicha.findUnique({ where: { registrationId } });
        if (!row) return null;
        return { data: Buffer.from(row.data),
filename: row.filename,
mimeType: row.mimeType };
    }

    async deleteFicha(registrationId: string): Promise<boolean> {
        try {
            await this.prisma.registrationFicha.delete({ where: { registrationId } });
            return true;
        } catch (e) {
            return semRegistro(e, false);
        }
    }
}
