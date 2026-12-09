import type { PrismaClient } from '../../generated/prisma/client.js';
import type {
    ExternalPlaceRef,
    ExternalPlaceRepository,
    ExternalPlaceSuggestion,
} from '../../ports/external/external-place-repository.js';
import { uniqueViolationTarget } from '../../lib/prisma-errors.js';
import { normalizePlaceName } from '../../lib/course-schedule.js';

export function createExternalPlaceAdapter(prisma: PrismaClient): ExternalPlaceRepository {
    return new ExternalPlaceAdapter(prisma);
}

type PlaceRow = {
    id: string;
    name: string;
    description: string | null;
};

/** `%` e `_` digitados são letras, não curingas do LIKE. */
const likeEscape = (value: string) => value.replace(/[\\%_]/g, c => `\\${c}`);

/** O nome vem normalizado (normalizePlaceName); o banco compara pela mesma função do trigger. */
export async function findActivePlaceByName(prisma: PrismaClient, name: string): Promise<PlaceRow | null> {
    const rows: PlaceRow[] = await prisma.$queryRaw`
        SELECT id, name, description FROM "ExternalPlace"
        WHERE "isDeleted" = false AND "nameSearch" = immutable_unaccent_lower(${name})
        LIMIT 1`;
    return rows[0] ?? null;
}

class ExternalPlaceAdapter implements ExternalPlaceRepository {
    constructor(private prisma: PrismaClient) {}

    async suggestions(search: string | undefined, limit: number): Promise<ExternalPlaceSuggestion[]> {
        const term = search ? normalizePlaceName(search) : '';
        const pattern = term ? likeEscape(term) : null;
        const rows: (PlaceRow & {
            courseCount: number;
            lastUsedAt: Date;
        })[] = await this.prisma.$queryRaw`
            SELECT p.id, p.name, p.description,
                   count(DISTINCT s."courseId")::int AS "courseCount",
                   max(s."startTime") AS "lastUsedAt"
            FROM "ExternalPlace" p
            JOIN "CourseSession" s ON s."externalPlaceId" = p.id AND s."isDeleted" = false
            JOIN "course" c ON c.id = s."courseId" AND c."isDeleted" = false
            WHERE p."isDeleted" = false
              AND (${pattern}::text IS NULL
                   OR p."nameSearch" LIKE '%' || immutable_unaccent_lower(${pattern}::text) || '%')
            GROUP BY p.id
            ORDER BY max(s."startTime") DESC, p.name ASC
            LIMIT ${limit}`;
        return rows;
    }

    async findOrCreate(name: string, description: string | null): Promise<ExternalPlaceRef> {
        const clean = normalizePlaceName(name);
        const found = await findActivePlaceByName(this.prisma, clean);
        if (found) {
            return { ...found,
                created: false };
        }
        try {
            const created: PlaceRow = await this.prisma.externalPlace.create({
                data: { name: clean,
                    description },
                select: { id: true,
                    name: true,
                    description: true },
            });
            return { ...created,
                created: true };
        } catch (e) {
            // Outro pedido criou o mesmo nome agora: usa o dele.
            if (uniqueViolationTarget(e).some(t => t.includes('nameSearch'))) {
                const again = await findActivePlaceByName(this.prisma, clean);
                if (again) {
                    return { ...again,
                        created: false };
                }
            }
            throw e;
        }
    }
}
