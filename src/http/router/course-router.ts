import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { CreateCourseController } from '../controllers/create-course.js';
import { CreateCourseUseCase } from '../../usecase/create-course.js';
import { createCourseAdapter } from '../../adapter/database/course-adapter.js';
import { createRoomAdapter } from '../../adapter/database/room-adapter.js';
import { UploadBannerCourseController } from '../controllers/upload-banner-course.js';
import { UploadCourseBannerUseCase } from '../../usecase/upload-banner-course.js';
import { createStorageAdapter } from '../../adapter/storage/factory.js';
import { GetCourseDetailController } from '../controllers/get-course-detail.js';
import { GetCourseDetailUseCase } from '../../usecase/get-course-detail.js';
import { ListCoursesController } from '../controllers/list-courses.js';
import { ListCoursesUseCase } from '../../usecase/list-courses.js';
import { ListAllCoursesController } from '../controllers/list-all-courses.js';
import { ListAllCoursesUseCase } from '../../usecase/list-all-courses.js';
import { UpdateCourseController } from '../controllers/update-course.js';
import { UpdateCourseUseCase } from '../../usecase/update-course.js';
import { DeleteCourseController } from '../controllers/delete-course.js';
import { DeleteCourseUseCase } from '../../usecase/delete-course.js';
import { AddCoursePhotoController } from '../controllers/add-course-photo.js';
import { AddCoursePhotoUseCase } from '../../usecase/add-course-photo.js';
import { DeleteCoursePhotoController } from '../controllers/delete-course-photo.js';
import { DeleteCoursePhotoUseCase } from '../../usecase/delete-course-photo.js';
import { GetAdminCourseDetailController } from '../controllers/get-admin-course-detail.js';
import { GetAdminCourseDetailUseCase } from '../../usecase/get-admin-course-detail.js';
import { CopyCourseExtrasUseCase } from '../../usecase/copy-course-extras.js';
import { createInstructorAdapter } from '../../adapter/database/instructor-adapter.js';
import { downloadImage } from '../../lib/download-image.js';
import { errorResponse, paginationQuerystring, pagedResponse } from '../lib/swagger-schemas.js';
import { publicRoute, requires } from '../lib/route-auth.js';
import { errorToStatus } from '../lib/require-permission.js';
import { createExternalPlaceAdapter } from '../../adapter/database/external-place-adapter.js';
import { ListExternalPlacesUseCase } from '../../usecase/list-external-places.js';

const courseDetailProperties = {
    id: { type: 'string',
example: '550e8400-e29b-41d4-a716-446655440000' },
    status: { type: 'string',
enum: ['PUBLIC', 'PRIVATE', 'UNPUBLISHED', 'IN_PROGRESS', 'COMPLETED'],
example: 'PUBLIC' },
    title: { type: 'string',
example: 'Manejo de Pastagem' },
    description: { type: 'string',
example: 'Técnicas modernas de manejo de pastagem para bovinos.' },
    maxStudents: { type: 'integer',
description: 'As vagas que valem: `seats` ou, sem ele, a capacidade da sala principal (decisão 008, item 6.8)',
example: 30 },
    seats: { type: 'integer',
nullable: true,
description: 'Vagas do próprio curso; null = capacidade da sala principal',
example: null },
    roomId: { type: 'string',
nullable: true,
description: 'Sala principal (a do primeiro horário em sala); null = curso sem horário em sala',
example: '550e8400-e29b-41d4-a716-446655440010' },
    minStudents: { type: 'integer',
example: 5 },
    enrolled: { type: 'integer',
example: 12 },
    preEnrolled: { type: 'integer',
example: 0 },
    waitlist: { type: 'integer',
example: 0 },
    coverImage: { type: 'string',
nullable: true,
example: 'https://storage.example.com/banners/curso-01.jpg' },
    coverImageThumb: { type: 'string',
nullable: true,
description: 'WebP ~640px for cards; null → use coverImage',
example: 'https://storage.example.com/banners/curso-01-thumb.webp' },
    price: { type: 'number',
example: 150.00 },
    startDate: { type: 'string',
example: '2026-08-10' },
    endDate: { type: 'string',
example: '2026-08-12' },
    startTime: { type: 'string',
description: 'HH:MM do início do primeiro horário (hora de Brasília)',
example: '09:00' },
    endTime: { type: 'string',
description: 'HH:MM do término do último horário (hora de Brasília; "00:00" = meia-noite)',
example: '17:00' },
    workloadHours: { type: 'integer',
example: 16 },
    location: { type: 'string',
description: 'O lugar de todos os horários; `Vários locais` quando há mais de um; sem horário, a sala principal',
example: 'AUDITORIO' },
    scheduleKind: { type: 'string',
enum: ['DAILY', 'CONTINUOUS', 'BY_DAY'],
description: 'DAILY e CONTINUOUS: o resumo (período, horário, local) diz a verdade. BY_DAY: mostrar a lista dia a dia',
example: 'DAILY' },
    scheduleHours: { type: 'number',
description: 'Soma dos horários em horas, uma casa decimal',
example: 16 },
    schedule: {
        type: 'array',
        description: 'Horários ativos, por início. Hora de Brasília escrita com Z (decisão 004)',
        items: {
            type: 'object',
            properties: {
                id: { type: 'string' },
                startTime: { type: 'string',
example: '2026-08-10T09:00:00.000Z' },
                endTime: { type: 'string',
example: '2026-08-10T17:00:00.000Z' },
                place: {
                    type: 'object',
                    properties: {
                        kind: { type: 'string',
enum: ['ROOM', 'EXTERNAL'] },
                        id: { type: 'string' },
                        name: { type: 'string',
example: 'AUDITORIO' },
                        description: { type: 'string',
nullable: true,
description: 'Só no local externo (texto livre, aparece no site); null na sala' },
                    },
                },
            },
        },
    },
    instructorName: { type: 'string',
example: 'Dr. Carlos Mendes' },
    instructors: {
        type: 'array',
        items: {
            type: 'object',
            properties: {
                id: { type: 'string' },
                userDataId: { type: 'string' },
                title: { type: 'string',
nullable: true,
example: 'Engenheiro Agrônomo' },
                category: { type: 'string',
nullable: true,
example: 'Técnico' },
                name: { type: 'string',
example: 'Dr. Carlos Mendes' },
                bio: { type: 'string',
nullable: true,
example: 'Especialista em pecuária com 10 anos de experiência.' },
                avatar: { type: 'string',
nullable: true },
                linkedin: { type: 'string',
nullable: true,
example: 'https://linkedin.com/in/joao-silva' },
                instagram: { type: 'string',
nullable: true,
example: 'https://instagram.com/joao.silva' },
                facebook: { type: 'string',
nullable: true,
example: 'https://facebook.com/joao.silva' },
            },
        },
    },
    registrationDeadline: { type: 'string',
nullable: true,
description: 'Deadline day (YYYY-MM-DD, Brasília)',
example: '2026-08-05' },
    registrationDeadlineTime: { type: 'string',
nullable: true,
description: 'Deadline time (HH:MM, Brasília) when set; null → open through the whole deadline day',
example: '18:00' },
    observations: { type: 'string',
nullable: true,
example: 'Trazer botas e protetor solar.' },
    eventNumber: { type: 'string',
nullable: true,
example: 'EVT-2026-042' },
    photoGallery: {
        type: 'array',
        items: {
            type: 'object',
            properties: {
                id: { type: 'string' },
                url: { type: 'string' },
                caption: { type: 'string' },
            },
        },
    },
};

/** Um horário da programação no corpo do POST e do PATCH (decisão 008, item 6.1). */
const sessionInput = {
    type: 'object',
    required: ['startTime', 'endTime'],
    properties: {
        id: { type: 'string',
nullable: true,
description: 'Só no PATCH: horário que já existe (mantém o id). Sem id = novo' },
        startTime: { type: 'string',
description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado',
example: '2026-08-10T09:00:00.000Z' },
        endTime: { type: 'string',
description: 'No mesmo dia; meia-noite = 00:00 do dia seguinte',
example: '2026-08-10T17:00:00.000Z' },
        roomId: { type: 'string',
nullable: true,
description: 'Sala do Sindicato, ou...' },
        externalPlace: {
            type: 'object',
            nullable: true,
            description: '...local externo. Procurado pelo nome (sem acento nem maiúscula); não achou, é criado. Descrição com texto substitui a do lugar; vazia ou ausente não apaga',
            required: ['name'],
            properties: {
                name: { type: 'string',
example: 'Sítio São João' },
                description: { type: 'string',
nullable: true,
example: 'Estrada da Lagoa, km 4, porteira azul.' },
            },
        },
    },
};

const scheduleBody = {
    type: 'array',
    items: sessionInput,
    description: 'A programação inteira (até 500 horários). No PATCH: horário com id é atualizado, sem id é criado, e o que não veio é excluído',
};

const seatsBody = {
    type: 'number',
    nullable: true,
    description: 'Vagas do curso, inteiro de 1 a 10.000. null/ausente = capacidade da sala principal; obrigatório no curso sem horário em sala. No PATCH, null volta para a capacidade da sala',
    example: 25,
};

/** Erro de gravação do curso: `conflicts` só no conflito de sala (decisão 008, item 5). */
const courseWriteError = {
    type: 'object',
    properties: {
        error: { type: 'string' },
        conflicts: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    index: { type: 'integer',
description: 'Posição do horário no `schedule` enviado' },
                    startTime: { type: 'string' },
                    endTime: { type: 'string' },
                    roomId: { type: 'string' },
                    roomName: { type: 'string' },
                    occupant: {
                        type: 'object',
                        properties: {
                            kind: { type: 'string',
enum: ['COURSE', 'EVENT', 'MEETING'] },
                            id: { type: 'string' },
                            title: { type: 'string' },
                            startTime: { type: 'string' },
                            endTime: { type: 'string' },
                        },
                    },
                },
            },
        },
    },
};

export async function courseRouter(fastify: FastifyInstance, prisma: PrismaClient) {
    const courseRepository = createCourseAdapter(prisma);
    const roomRepository = createRoomAdapter(prisma);
    const externalPlaceRepository = createExternalPlaceAdapter(prisma);
    const storage = createStorageAdapter();

    const uploadBannerUseCase = new UploadCourseBannerUseCase(storage, courseRepository);
    const createCourseController = new CreateCourseController(
        new CreateCourseUseCase(courseRepository, roomRepository, externalPlaceRepository),
        new CopyCourseExtrasUseCase(
            courseRepository,
            createInstructorAdapter(prisma),
            uploadBannerUseCase,
            downloadImage,
        ),
    );
    const uploadBannerController = new UploadBannerCourseController(
        uploadBannerUseCase,
    );
    const getCourseDetailController = new GetCourseDetailController(
        new GetCourseDetailUseCase(courseRepository),
    );
    const listCoursesController = new ListCoursesController(
        new ListCoursesUseCase(courseRepository),
    );
    const listAllCoursesController = new ListAllCoursesController(
        new ListAllCoursesUseCase(courseRepository),
    );
    const updateCourseController = new UpdateCourseController(
        new UpdateCourseUseCase(courseRepository, roomRepository, externalPlaceRepository),
    );
    const deleteCourseController = new DeleteCourseController(
        new DeleteCourseUseCase(courseRepository),
    );
    const addCoursePhotoController = new AddCoursePhotoController(
        new AddCoursePhotoUseCase(courseRepository, storage),
    );
    const deleteCoursePhotoController = new DeleteCoursePhotoController(
        new DeleteCoursePhotoUseCase(courseRepository),
    );
    const getAdminCourseDetailController = new GetAdminCourseDetailController(
        new GetAdminCourseDetailUseCase(courseRepository),
    );
    const listExternalPlaces = new ListExternalPlacesUseCase(externalPlaceRepository);

    // Sugestões de local externo do formulário do curso (decisão 008, item 6.5).
    fastify.get(
        '/admin/external-places',
        {
            config: { auth: requires('READ_COURSE') },
            schema: {
                tags: ['Admin — Courses'],
                summary: 'Locais externos em uso (sugestões do formulário do curso)',
                description: 'Lugares com pelo menos um horário ativo de curso não excluído, do uso mais recente (`lastUsedAt`, o maior início de horário) para o mais antigo. `search` compara sem acento nem maiúscula com o nome; vazio = os mais recentes. `limit` de 1 a 20 (padrão 10); fora disso → 400 "O limite vai de 1 a 20.".',
                querystring: {
                    type: 'object',
                    properties: {
                        search: { type: 'string',
description: 'Parte do nome' },
                        limit: { type: 'integer',
description: 'De 1 a 20, padrão 10' },
                    },
                },
                response: {
                    200: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string' },
                                name: { type: 'string',
example: 'Sítio São João' },
                                description: { type: 'string',
nullable: true },
                                courseCount: { type: 'integer' },
                                lastUsedAt: { type: 'string',
description: 'Hora de parede (decisão 004)',
example: '2026-10-06T08:00:00.000Z' },
                            },
                        },
                    },
                    400: errorResponse,
                    401: errorResponse,
                    403: errorResponse,
                },
            },
        },
        async (req: FastifyRequest<{
 Querystring: {
 search?: string;
limit?: number 
} 
}>, res: FastifyReply) => {
            const r = await listExternalPlaces.execute(req.query ?? {});
            if (r.error) return res.status(errorToStatus(r.error)).send({ error: r.error.message });
            return res.status(200).send(r.places);
        },
    );

    fastify.get(
        '/admin/courses',
        {
            config: { auth: requires('READ_COURSE') },
            schema: {
                tags: ['Admin — Courses'],
                summary: 'List all courses (card listing)',
                description: `Returns **all** courses with minimal card data. Requires JWT token with \`READ_COURSE\` permission. Use \`GET /admin/courses/:courseId\` for full detail.`,
                querystring: {
                    type: 'object',
                    properties: {
                        page: { type: 'integer',
minimum: 1,
default: 1 },
                        limit: { type: 'integer',
minimum: 1,
maximum: 1000,
default: 20 },
                        status: { type: 'string',
enum: ['PUBLIC', 'PRIVATE', 'UNPUBLISHED', 'IN_PROGRESS', 'COMPLETED'],
description: 'Filtrar por status' },
                        search: { type: 'string',
description: 'Busca por nome do curso ou nº do evento' },
                        year: { type: 'integer',
minimum: 1990,
maximum: 2100,
description: 'Só os cursos que começam neste ano (filtro separado da busca)' },
                        view: { type: 'string',
enum: ['upcoming', 'stored'],
description: 'Aba do painel. `upcoming` = o dia do início ainda não chegou (mais próximo primeiro). `stored` = Armazenados: o dia do início é hoje ou já passou, no relógio de Brasília, de qualquer status (o concluído vem marcado por `status`); o mais recente primeiro. Sem `view`, a lista é a de sempre. Combina com status, search e year.' },
                    },
                },
                response: {
                    200: pagedResponse({
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            status: {
                                type: 'string',
                                enum: ['PUBLIC', 'PRIVATE', 'UNPUBLISHED', 'IN_PROGRESS', 'COMPLETED'],
                            },
                            title: { type: 'string' },
                            eventNumber: { type: 'string',
nullable: true },
                            startDate: { type: 'string' },
                            enrolled: { type: 'integer' },
                            maxStudents: { type: 'integer' },
                            price: { type: 'number' },
                            coverImage: { type: 'string',
nullable: true },
                            coverImageThumb: { type: 'string',
nullable: true },
                            photoCount: { type: 'integer' },
                        },
                    }),
                    401: errorResponse,
                    403: errorResponse,
                },
            },
        },
        (req: FastifyRequest, res: FastifyReply) => listAllCoursesController.handle(req, res),
    );

    // Os anos que o filtro da tela oferece: so os que tem curso, para a lista
    // nao ter ano vazio nem faltar o mais antigo.
    fastify.get(
        '/admin/courses/years',
        {
            config: { auth: requires('READ_COURSE') },
            schema: {
                tags: ['Admin — Courses'],
                summary: 'Anos com curso cadastrado (admin)',
                description: 'Anos de inicio dos cursos, do mais recente para o mais antigo. Requer `READ_COURSE`.',
                response: {
                    200: { type: 'array',
items: { type: 'integer' } },
                    401: errorResponse,
                    403: errorResponse,
                },
            },
        },
        async (req: FastifyRequest, res: FastifyReply) => {
            return res.status(200).send(await courseRepository.years());
        },
    );

    fastify.get(
        '/admin/courses/:courseId',
        {
            config: { auth: requires('READ_COURSE') },
            schema: {
                tags: ['Admin — Courses'],
                summary: 'Get course full detail (admin)',
                description: `Returns all fields of a course. Requires JWT token with \`READ_COURSE\` permission. Use this when opening the edit/view dialog.`,
                params: {
                    type: 'object',
                    required: ['courseId'],
                    properties: { courseId: { type: 'string' } },
                },
                response: {
                    200: { type: 'object',
properties: courseDetailProperties },
                    401: errorResponse,
                    403: errorResponse,
                    404: errorResponse,
                },
            },
        },
        (req: FastifyRequest<{ Params: { courseId: string } }>, res: FastifyReply) =>
            getAdminCourseDetailController.handle(req, res),
    );

    fastify.get(
        '/courses',
        {
            config: { auth: publicRoute() },
            schema: {
                tags: ['Courses'],
                summary: 'List courses',
                description: `Cursos **públicos** (\`status: PUBLIC\`) do site, paginados.

**Ordem:** primeiro os que ainda não terminaram (em andamento e próximos), do início mais cedo para o mais tarde; depois os terminados, do mais recente para o mais antigo. "Terminou" = o dia do fim já passou em Brasília (no último dia ainda não terminou), a mesma regra da inscrição. A página atravessa os dois grupos e \`total\` conta os dois.

**\`ended\`:** \`include\` (padrão) traz os terminados no fim; \`exclude\` deixa só os que não terminaram (é o que a home do site precisa).`,
                querystring: {
                    type: 'object',
                    properties: {
                        ...paginationQuerystring.properties,
                        ended: { type: 'string',
enum: ['include', 'exclude'],
default: 'include',
description: 'Cursos que já terminaram: no fim da lista (include) ou fora dela (exclude).' },
                    },
                },
                response: {
                    200: pagedResponse({
                        type: 'object',
                        properties: courseDetailProperties,
                    }),
                },
            },
        },
        (req: FastifyRequest, res: FastifyReply) => listCoursesController.handle(req, res),
    );

    fastify.get(
        '/courses/:courseId',
        {
            config: { auth: publicRoute() },
            schema: {
                tags: ['Courses'],
                summary: 'Course detail',
                description: `Returns the full detail of a course by its ID.

**Business rules:**
- Returns **any** status (\`PUBLIC\`, \`PRIVATE\`, \`UNPUBLISHED\`) — ideal for detail pages with direct links
- The \`status\` field indicates visibility: \`PUBLIC\` appears in listings, others only via direct URL
- \`maxStudents\` = as vagas que valem (\`seats\` ou a capacidade da sala principal); \`enrolled\` = current number of registrations
- \`schedule\` traz os horários (com a descrição do local externo, que é pública); \`scheduleKind\` diz se o resumo vale (DAILY, CONTINUOUS) ou se a lista dia a dia deve aparecer (BY_DAY)
- Returns 404 if the course does not exist`,
                params: {
                    type: 'object',
                    required: ['courseId'],
                    properties: { courseId: { type: 'string' } },
                },
                response: {
                    200: { type: 'object',
properties: courseDetailProperties },
                    404: errorResponse,
                },
            },
        },
        (req: FastifyRequest<{ Params: { courseId: string } }>, res: FastifyReply) =>
            getCourseDetailController.handle(req, res),
    );

    fastify.post(
        '/courses',
        {
            config: { auth: requires('CREATE_COURSE') },
            schema: {
                tags: ['Courses'],
                summary: 'Create course',
                description: `Creates a new course. Requires JWT token with \`CREATE_COURSE\` permission.

**Programação (decisão 008):**
- \`schedule\`: os horários do curso, cada um num dia, numa sala (\`roomId\`) **ou** num local externo (\`externalPlace\`). Com ele, \`roomId\`, \`startTime\` e \`endTime\` do corpo são ignorados e calculados dos horários (sala principal = a do primeiro horário em sala), e \`workloadHours\` ausente vira a soma dos horários, arredondada.
- Sem \`schedule\`, vale o corpo antigo (\`roomId\`, \`startTime\`, \`endTime\`), e os horários saem do bloco pela regra da conversão (um por dia).
- Nenhum dos dois → 400 "Informe a programação do curso."; as outras validações, na ordem da decisão 008, item 6.1.
- **Conflito de sala** (só horário em sala; local externo não confere): 400 com a mensagem do primeiro (até três) e \`conflicts\` com todos, cada um com o \`index\` do horário.
- **Vagas:** \`seats\` (1 a 10.000); vazio = capacidade da sala principal; obrigatório quando nenhum horário é em sala.
- Horários em hora de Brasília escrita com Z (decisão 004); com fuso é recusado.
- \`status\` controls visibility:
  - \`UNPUBLISHED\` (default) — draft, does not appear in listings
  - \`PRIVATE\` — accessible via direct link, not in the public listing
  - \`PUBLIC\` — appears in \`GET /courses\`
- \`registrationDeadline\` optional — enrollment cutoff (hora de Brasília escrita com Z, decisão 004)
- \`price\` in BRL (float); \`workloadHours\` in whole hours

**Duplicar curso (opcional):**
- \`copyCoverFromCourseId\` — copia a capa desse curso para um arquivo próprio do curso novo (não reaproveita a URL: trocar a capa de um mudaria a do outro). Resposta traz \`coverCopied\` (false = enviar a capa pela edição)
- \`copyInstructorsFromCourseId\` — copia os instrutores (título e categoria); \`instructorAssignmentIds\` limita a esses vínculos. Resposta traz \`instructorsCopied\`
- A galeria não é copiada; se a cópia falhar o curso continua criado`,
                body: {
                    type: 'object',
                    required: ['name', 'description'],
                    properties: {
                        name: { type: 'string',
example: 'Manejo de Pastagem' },
                        description: { type: 'string',
example: 'Técnicas modernas de manejo de pastagem para bovinos.' },
                        roomId: { type: 'string',
format: 'uuid',
example: '550e8400-e29b-41d4-a716-446655440010' },
                        status: { type: 'string',
enum: ['PUBLIC', 'PRIVATE', 'UNPUBLISHED', 'IN_PROGRESS', 'COMPLETED'],
example: 'UNPUBLISHED' },
                        startTime: { type: 'string',
format: 'date-time',
description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado. Ignorado com `schedule`',
example: '2026-08-10T09:00:00.000Z' },
                        endTime: { type: 'string',
format: 'date-time',
description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado. Ignorado com `schedule`',
example: '2026-08-12T17:00:00.000Z' },
                        price: { type: 'number',
minimum: 0,
example: 150.00 },
                        workloadHours: { type: 'integer',
minimum: 0,
example: 16 },
                        registrationDeadline: { type: 'string',
format: 'date-time',
description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado',
example: '2026-08-05T23:59:00.000Z' },
                        observations: { type: 'string',
example: 'Trazer botas e protetor solar.' },
                        eventNumber: { type: 'string',
example: 'EVT-2026-042' },
                        minStudents: { type: 'integer',
minimum: 0,
example: 5 },
                        schedule: scheduleBody,
                        seats: seatsBody,
                        copyCoverFromCourseId: { type: 'string' },
                        copyInstructorsFromCourseId: { type: 'string' },
                        instructorAssignmentIds: { type: 'array',
items: { type: 'string' } },
                    },
                },
                response: {
                    201: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            coverCopied: { type: 'boolean' },
                            instructorsCopied: { type: 'integer' },
                        },
                    },
                    400: courseWriteError,
                    401: errorResponse,
                    403: errorResponse,
                },
            },
        },
        (req: FastifyRequest, res: FastifyReply) => createCourseController.handle(req, res),
    );

    fastify.post(
        '/courses/:courseId/banner',
        {
            config: { auth: requires('UPDATE_COURSE') },
            schema: {
                tags: ['Courses'],
                summary: 'Upload course banner',
                description: `Uploads an image as the course banner/cover. Requires JWT token with \`UPDATE_COURSE\` permission.

**Business rules:**
- Send as \`multipart/form-data\` with the file in the \`file\` field
- The file is stored in the public Supabase Storage bucket (\`course-banners\`), which must already exist
- The URL returned in \`url\` is saved to the course \`coverImage\` field and should be used directly in \`<img>\`
- A ~640px WebP thumbnail is generated too (\`thumbUrl\`, saved as \`coverImageThumb\`, used by the cards); \`null\` if it could not be generated
- Uploading a new banner overwrites the previous one (and its thumbnail)
- \`courseId\` must be an existing course ID`,
                consumes: ['multipart/form-data'],
                params: {
                    type: 'object',
                    required: ['courseId'],
                    properties: { courseId: { type: 'string' } },
                },
                response: {
                    200: { type: 'object',
properties: { url: { type: 'string' },
thumbUrl: { type: 'string',
nullable: true } } },
                    400: errorResponse,
                    401: errorResponse,
                    403: errorResponse,
                    404: errorResponse,
                },
            },
        },
        (req: FastifyRequest<{ Params: { courseId: string } }>, res: FastifyReply) =>
            uploadBannerController.handle(req, res),
    );

    fastify.patch(
        '/courses/:courseId',
        {
            config: { auth: requires('UPDATE_COURSE') },
            schema: {
                tags: ['Courses'],
                summary: 'Edit course',
                description: `Updates fields of an existing course. Requires JWT token with \`UPDATE_COURSE\` permission.

**Business rules:**
- All fields are optional — only the fields sent are updated
- Para limpar um campo, mande \`null\` (texto vazio também vale nos de texto): \`registrationDeadline\`, \`observations\` e \`eventNumber\` ficam sem valor; \`price\`, \`workloadHours\`, \`minStudents\`, \`preEnrolled\` e \`waitlist\` voltam a 0 (colunas sem null)
- **Programação (decisão 008):** \`schedule\` é a lista inteira: horário com \`id\` do curso é atualizado, sem \`id\` é criado, e o horário ativo que não veio é excluído. Só os novos ou mudados passam pela checagem de sala; conflito → **409** com \`conflicts\`. Sem \`schedule\`, a programação não muda.
- **Duas gravações do mesmo curso** (duas abas) passam uma de cada vez: se a programação mudou depois que esta gravação a leu → **409** "A programação deste curso foi alterada em outra tela enquanto você editava. Recarregue a página (F5) e confira os horários antes de salvar de novo.", sem gravar nada. Curso excluído no meio → 404.
- **Corpo antigo** (\`roomId\`, \`startTime\`, \`endTime\`, sem \`schedule\`): iguais aos do curso → nada muda; diferentes num curso DAILY ou CONTINUOUS → a programação é refeita pelo bloco; num curso BY_DAY → 409 "Este curso tem programação por dia. Recarregue a página (Ctrl+F5) para editar a programação."
- \`seats\`: número de 1 a 10.000; \`null\` volta para a capacidade da sala principal; ausente não muda. As vagas que valem não podem ficar abaixo das inscrições ativas (400).
- \`workloadHours\` não é recalculado pela programação.
- The \`status\` field controls course visibility`,
                params: {
                    type: 'object',
                    required: ['courseId'],
                    properties: { courseId: { type: 'string' } },
                },
                body: {
                    type: 'object',
                    properties: {
                        name: { type: 'string',
example: 'Manejo de Pastagem' },
                        description: { type: 'string',
example: 'Técnicas modernas de manejo de pastagem para bovinos.' },
                        roomId: { type: 'string',
format: 'uuid',
example: '550e8400-e29b-41d4-a716-446655440010' },
                        status: { type: 'string',
enum: ['PUBLIC', 'PRIVATE', 'UNPUBLISHED', 'IN_PROGRESS', 'COMPLETED'],
example: 'PUBLIC' },
                        startTime: { type: 'string',
format: 'date-time',
description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado. Ignorado com `schedule`',
example: '2026-08-10T09:00:00.000Z' },
                        endTime: { type: 'string',
format: 'date-time',
description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado. Ignorado com `schedule`',
example: '2026-08-12T17:00:00.000Z' },
                        price: { type: 'number',
nullable: true,
minimum: 0,
description: 'null = 0 (a coluna não aceita vazio)',
example: 150.00 },
                        workloadHours: { type: 'integer',
nullable: true,
minimum: 0,
description: 'null = 0',
example: 16 },
                        registrationDeadline: {
                            type: 'string',
                            format: 'date-time',
                            nullable: true,
                            description: 'Hora de Brasília escrita com Z (decisão 004); com fuso é recusado',
                            example: '2026-08-05T23:59:00.000Z',
                        },
                        observations: { type: 'string',
nullable: true,
description: 'null ou vazio limpa',
example: 'Trazer botas e protetor solar.' },
                        eventNumber: { type: 'string',
nullable: true,
description: 'null ou vazio limpa',
example: 'EVT-2026-042' },
                        minStudents: { type: 'integer',
nullable: true,
minimum: 0,
description: 'null = 0',
example: 5 },
                        preEnrolled: { type: 'integer',
nullable: true,
minimum: 0,
example: 0 },
                        waitlist: { type: 'integer',
nullable: true,
minimum: 0,
example: 0 },
                        schedule: scheduleBody,
                        seats: seatsBody,
                    },
                },
                response: {
                    200: { type: 'object',
properties: { message: { type: 'string' } } },
                    400: errorResponse,
                    401: errorResponse,
                    403: errorResponse,
                    404: errorResponse,
                    409: courseWriteError,
                },
            },
        },
        (req: FastifyRequest<{ Params: { courseId: string } }>, res: FastifyReply) =>
            updateCourseController.handle(req, res),
    );

    fastify.delete(
        '/courses/:courseId',
        {
            config: { auth: requires('DELETE_COURSE') },
            schema: {
                tags: ['Courses'],
                summary: 'Delete course',
                description: `Removes a course and all its associated data (photos, registrations). Requires JWT token with \`DELETE_COURSE\` permission.

**Business rules:**
- This operation is irreversible
- Also removes registrations (\`courseUserRegistration\`) and gallery photos (\`CoursePhoto\`) linked to the course
- The banner in storage is **not** removed automatically`,
                params: {
                    type: 'object',
                    required: ['courseId'],
                    properties: { courseId: { type: 'string' } },
                },
                response: {
                    204: { type: 'null',
description: 'Course deleted successfully' },
                    401: errorResponse,
                    403: errorResponse,
                    404: errorResponse,
                },
            },
        },
        (req: FastifyRequest<{ Params: { courseId: string } }>, res: FastifyReply) =>
            deleteCourseController.handle(req, res),
    );

    fastify.post(
        '/courses/:courseId/gallery',
        {
            config: { auth: requires('UPDATE_COURSE') },
            schema: {
                tags: ['Courses'],
                summary: 'Upload photo to course gallery',
                description: `Adds a photo to the course gallery. Requires JWT token with \`UPDATE_COURSE\` permission.

**Business rules:**
- Send as \`multipart/form-data\` with the file in the \`file\` field
- Optional \`caption\` field for the photo caption
- Returns the \`photoId\` needed to remove the photo via \`DELETE /courses/:courseId/gallery/:photoId\``,
                consumes: ['multipart/form-data'],
                params: {
                    type: 'object',
                    required: ['courseId'],
                    properties: { courseId: { type: 'string' } },
                },
                response: {
                    201: {
                        type: 'object',
                        properties: {
                            url: { type: 'string' },
                            photoId: { type: 'string' },
                        },
                    },
                    400: errorResponse,
                    401: errorResponse,
                    403: errorResponse,
                },
            },
        },
        (req: FastifyRequest<{ Params: { courseId: string } }>, res: FastifyReply) =>
            addCoursePhotoController.handle(req, res),
    );

    fastify.delete(
        '/courses/:courseId/gallery/:photoId',
        {
            config: { auth: requires('UPDATE_COURSE') },
            schema: {
                tags: ['Courses'],
                summary: 'Remove photo from course gallery',
                description: `Removes a specific photo from the course gallery. Requires JWT token with \`UPDATE_COURSE\` permission.

**Business rules:**
- Use the \`photoId\` returned by \`POST /courses/:courseId/gallery\`
- The file in storage is **not** removed, only the database record`,
                params: {
                    type: 'object',
                    required: ['courseId', 'photoId'],
                    properties: {
                        courseId: { type: 'string' },
                        photoId: { type: 'string' },
                    },
                },
                response: {
                    204: { type: 'null',
description: 'Photo removed successfully' },
                    401: errorResponse,
                    403: errorResponse,
                    404: errorResponse,
                },
            },
        },
        (
            req: FastifyRequest<{
                Params: {
                    courseId: string;
                    photoId: string;
                };
            }>,
            res: FastifyReply,
        ) => deleteCoursePhotoController.handle(req, res),
    );
}
