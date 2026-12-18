import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { createBoardAdapter } from '../../adapter/database/board-adapter.js';
import { createUserDataAdapter } from '../../adapter/database/user-data.js';
import { BoardUseCase, BOARD_LIMITS, BOARD_MESSAGES } from '../../usecase/board-usecases.js';
import { BOARD_SECTIONS, BOARD_SECTION_LABELS } from '../../lib/board-sections.js';
import { BOARD_TERM_STATUSES } from '../../lib/board.js';
import { setAuditLabel } from '../audit-hooks.js';
import { errorToStatus } from '../lib/require-permission.js';
import { publicRoute, requires } from '../lib/route-auth.js';
import { errorResponse } from '../lib/swagger-schemas.js';

// Diretoria no site (decisão 009): a gestão atual na página "Sobre nós" e as
// gestões no painel (Configurações › Diretoria). As permissões são as de
// usuários, como "Contatos públicos": quem põe pessoas do cadastro no site é
// quem gere cadastros, e a busca de pessoa da tela já pede READ_USER.

const tags = ['Diretoria'];
const str = { type: 'string' };
const nstr = { type: 'string',
    nullable: true };
const bool = { type: 'boolean' };
const day = { type: 'string',
    description: 'AAAA-MM-DD (data pura, decisão 004).' };
const sectionProp = { type: 'string',
    enum: [...BOARD_SECTIONS],
    description: `Grupo: ${BOARD_SECTIONS.map(s => `${s} (${BOARD_SECTION_LABELS[s]})`).join(', ')}.` };

const memberSchema = {
    type: 'object',
    properties: {
        id: str,
        userDataId: str,
        section: sectionProp,
        position: nstr,
        isSubstitute: bool,
        showPhoto: bool,
        order: { type: 'integer' },
        person: { type: 'object',
            properties: { id: str,
                name: str,
                avatar: nstr } },
    },
};

const termSchema = {
    type: 'object',
    properties: {
        id: str,
        name: str,
        startDate: day,
        endDate: day,
        isPublished: bool,
        status: { type: 'string',
            enum: [...BOARD_TERM_STATUSES],
            description: 'CURRENT (no site agora), UPCOMING (publicada, começa depois de hoje), PAST (substituída por uma mais nova que já começou), DRAFT (rascunho).' },
        mandateEnded: { type: 'boolean',
            description: 'O fim do mandato é antes de hoje (só informa; não tira a gestão do site).' },
        members: { type: 'array',
            items: memberSchema },
        createdAt: { type: 'string',
            format: 'date-time' },
        updatedAt: { type: 'string',
            format: 'date-time' },
    },
};

// O site recebe só isto de cada pessoa: o Fastify corta o resto.
const publicSchema = {
    type: 'object',
    properties: {
        term: { type: 'object',
            nullable: true,
            properties: { name: str,
                startDate: day,
                endDate: day } },
        groups: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    section: sectionProp,
                    label: str,
                    members: {
                        type: 'array',
                        items: { type: 'object',
                            properties: { name: str,
                                position: nstr,
                                isSubstitute: bool,
                                photo: nstr } },
                    },
                },
            },
        },
    },
};

const termBody = {
    name: { type: 'string',
        description: `Nome da gestão, de ${BOARD_LIMITS.nameMin} a ${BOARD_LIMITS.nameMax} letras (os espaços das pontas saem e os do meio se juntam).` },
    startDate: { type: 'string',
        description: 'Primeiro dia do mandato, AAAA-MM-DD.' },
    endDate: { type: 'string',
        description: 'Último dia do mandato, AAAA-MM-DD. Só informa: não tira a gestão do site.' },
    isPublished: { type: 'boolean',
        description: 'false = rascunho (não aparece no site). Ao criar, ausente = false.' },
};

const memberBody = {
    section: sectionProp,
    position: { type: 'string',
        nullable: true,
        description: `Cargo como aparece no site, até ${BOARD_LIMITS.positionMax} letras; "" ou null = sem cargo.` },
    isSubstitute: { type: 'boolean',
        description: 'Suplente (false = titular).' },
    showPhoto: { type: 'boolean',
        description: 'Mostrar no site a foto do cadastro (só com a autorização de uso de imagem).' },
};

const termParams = { type: 'object',
    required: ['id'],
    properties: { id: str } };
const memberParams = { type: 'object',
    required: ['id', 'memberId'],
    properties: { id: str,
        memberId: str } };

const errs = { 400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse };

const termErrors = `- 400: "${BOARD_MESSAGES.name}", "${BOARD_MESSAGES.date}", "${BOARD_MESSAGES.endBeforeStart}", "${BOARD_MESSAGES.tooLong}".`;
const memberErrors = `- 400: "${BOARD_MESSAGES.position}", "${BOARD_MESSAGES.tooMany}", \`Valor não aceito em "section".\`.
- 404: "Gestão não encontrada.", "Membro não encontrado.", "Invalid userDataId: user not found".
- 409: "Esta pessoa já está neste grupo da gestão." (também com dois pedidos ao mesmo tempo).`;

type TermParams = { id: string };
type MemberParams = {
 id: string;
    memberId: string 
};

export async function boardRouter(fastify: FastifyInstance, prisma: PrismaClient) {
    const board = new BoardUseCase(createBoardAdapter(prisma), createUserDataAdapter(prisma));

    const fail = (reply: FastifyReply, error: Error) =>
        reply.status(errorToStatus(error)).send({ error: error.message });

    fastify.get('/board', {
        config: { auth: publicRoute() },
        schema: {
            tags,
            summary: 'Diretoria atual (página Sobre)',
            description: `A gestão atual: entre as publicadas cujo início já chegou (dia de Brasília), a de início mais recente; no empate, a criada por último. O fim do mandato não a tira do site.

- Sem gestão atual → \`{ term: null, groups: [] }\` (sempre 200).
- Grupos na ordem da lista fixa; grupo sem membro não vem. Em cada grupo, os titulares e depois os suplentes, pela ordem.
- De cada pessoa saem só \`name\`, \`position\`, \`isSubstitute\` e \`photo\` (a foto do cadastro só com "Mostrar a foto no site" ligado; senão null). Nunca id, CPF, e-mail ou telefone.`,
            response: { 200: publicSchema },
        },
    }, async (_req: FastifyRequest, reply: FastifyReply) => reply.send(await board.publicBoard()));

    fastify.get('/admin/board-terms', {
        config: { auth: requires('READ_USER') },
        schema: {
            tags,
            summary: 'Gestões da diretoria (painel)',
            description: 'Todas as gestões não excluídas, do início mais recente para o mais antigo, cada uma com os membros ativos pela ordem, a situação (`status`) e `mandateEnded`. Sem paginação.',
            response: { 200: { type: 'array',
                items: termSchema },
            401: errorResponse,
            403: errorResponse },
        },
    }, async (_req: FastifyRequest, reply: FastifyReply) => reply.send(await board.listTerms()));

    fastify.post('/admin/board-terms', {
        config: { auth: requires('UPDATE_USER') },
        schema: {
            tags,
            summary: 'Criar uma gestão da diretoria',
            description: `→ 201 com a gestão (\`members: []\`). Ao criar, \`isPublished\` ausente = rascunho.\n${termErrors}`,
            body: { type: 'object',
                required: ['name', 'startDate', 'endDate'],
                properties: termBody },
            response: { 201: termSchema,
                ...errs },
        },
    }, async (req: FastifyRequest, reply: FastifyReply) => {
        const r = await board.createTerm(req.body);
        if (r.error || !r.term) return fail(reply, r.error ?? new Error('Dados inválidos.'));
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.status(201).send(r.term);
    });

    fastify.patch('/admin/board-terms/:id', {
        config: { auth: requires('UPDATE_USER') },
        schema: {
            tags,
            summary: 'Editar ou publicar uma gestão da diretoria',
            description: `Muda só o que vier → 200 com a gestão; corpo vazio → 200 sem mudança. Publicar e tirar do site é \`isPublished\`. As datas são conferidas juntas, mesmo quando só uma muda.\n${termErrors}\n- 404: "Gestão não encontrada.".`,
            params: termParams,
            body: { type: 'object',
                properties: termBody },
            response: { 200: termSchema,
                ...errs },
        },
    }, async (req: FastifyRequest<{ Params: TermParams }>, reply: FastifyReply) => {
        const r = await board.updateTerm(req.params.id, req.body);
        if (r.error || !r.term) return fail(reply, r.error ?? new Error('Dados inválidos.'));
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.send(r.term);
    });

    fastify.delete('/admin/board-terms/:id', {
        config: { auth: requires('DELETE_USER') },
        schema: {
            tags,
            summary: 'Excluir uma gestão da diretoria',
            description: 'Exclusão lógica da gestão e dos membros dela → 204. Se for a gestão atual, a diretoria some da página Sobre (ou entra a anterior). 404: "Gestão não encontrada.".',
            params: termParams,
            response: { 204: { description: 'Excluída.',
                type: 'null' },
            ...errs },
        },
    }, async (req: FastifyRequest<{ Params: TermParams }>, reply: FastifyReply) => {
        const r = await board.deleteTerm(req.params.id);
        if (r.error) return fail(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.status(204).send();
    });

    fastify.post('/admin/board-terms/:id/members', {
        config: { auth: requires('UPDATE_USER') },
        schema: {
            tags,
            summary: 'Pôr uma pessoa na gestão',
            description: `→ 201 com o membro; entra no fim da ordem. A mesma pessoa pode estar em dois grupos da gestão, mas não duas vezes no mesmo.\n${memberErrors}`,
            params: termParams,
            body: { type: 'object',
                required: ['userDataId', 'section'],
                properties: { userDataId: { type: 'string',
                    description: 'A pessoa do cadastro (UserData.id).' },
                ...memberBody } },
            response: { 201: memberSchema,
                ...errs,
                409: errorResponse },
        },
    }, async (req: FastifyRequest<{ Params: TermParams }>, reply: FastifyReply) => {
        const r = await board.addMember(req.params.id, req.body);
        if (r.error || !r.member) return fail(reply, r.error ?? new Error('Dados inválidos.'));
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.status(201).send(r.member);
    });

    // Antes de /:memberId, para "reorder" não ser lido como id.
    fastify.patch('/admin/board-terms/:id/members/reorder', {
        config: { auth: requires('UPDATE_USER') },
        schema: {
            tags,
            summary: 'Reordenar os membros da gestão',
            description: `\`order\`: os ids de todos os membros ativos da gestão, uma vez cada; a posição na lista vira a ordem → 200 \`{ message: 'ok' }\`.
- 400: "${BOARD_MESSAGES.order}".
- 404: "Gestão não encontrada.".`,
            params: termParams,
            body: { type: 'object',
                required: ['order'],
                properties: { order: { type: 'array',
                    items: str } } },
            response: { 200: { type: 'object',
                properties: { message: str } },
            ...errs },
        },
    }, async (req: FastifyRequest<{ Params: TermParams }>, reply: FastifyReply) => {
        const r = await board.reorderMembers(req.params.id, req.body);
        if (r.error) return fail(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.send({ message: 'ok' });
    });

    fastify.patch('/admin/board-terms/:id/members/:memberId', {
        config: { auth: requires('UPDATE_USER') },
        schema: {
            tags,
            summary: 'Editar um membro da gestão',
            description: `Muda só o que vier → 200 com o membro; corpo vazio → 200 sem mudança. A pessoa não muda: para trocar, tira e põe de novo. Trocar o grupo leva o membro para o fim da ordem.\n${memberErrors}`,
            params: memberParams,
            body: { type: 'object',
                properties: memberBody },
            response: { 200: memberSchema,
                ...errs,
                409: errorResponse },
        },
    }, async (req: FastifyRequest<{ Params: MemberParams }>, reply: FastifyReply) => {
        const r = await board.updateMember(req.params.id, req.params.memberId, req.body);
        if (r.error || !r.member) return fail(reply, r.error ?? new Error('Dados inválidos.'));
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.send(r.member);
    });

    fastify.delete('/admin/board-terms/:id/members/:memberId', {
        config: { auth: requires('UPDATE_USER') },
        schema: {
            tags,
            summary: 'Tirar uma pessoa da gestão',
            description: 'Exclusão lógica do membro → 204. O cadastro da pessoa continua. 404: "Gestão não encontrada.", "Membro não encontrado.".',
            params: memberParams,
            response: { 204: { description: 'Tirado da gestão.',
                type: 'null' },
            ...errs },
        },
    }, async (req: FastifyRequest<{ Params: MemberParams }>, reply: FastifyReply) => {
        const r = await board.removeMember(req.params.id, req.params.memberId);
        if (r.error) return fail(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.status(204).send();
    });
}
