import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { createPublicDocumentAdapter } from '../../adapter/database/public-document-adapter.js';
import {
    PUBLIC_DOCUMENT_LIMITS,
    PUBLIC_DOCUMENT_MESSAGES,
    PublicDocumentUseCase,
} from '../../usecase/public-document-usecases.js';
import { DOCUMENT_CATEGORIES, DOCUMENT_CATEGORY_LABELS } from '../../lib/document-categories.js';
import { etagMatches, PUBLIC_DOCUMENT_STATUSES } from '../../lib/public-documents.js';
import { PDF_UPLOAD_MESSAGES } from '../../lib/pdf-upload.js';
import { setAuditLabel } from '../audit-hooks.js';
import { errorToStatus } from '../lib/require-permission.js';
import { adminOf, publicRoute, requires, requiresAny } from '../lib/route-auth.js';
import { errorResponse } from '../lib/swagger-schemas.js';
import { publicDownloadRateLimit } from '../lib/public-rate-limit.js';

// Documentos do site (decisão 012, parte A): os PDFs públicos da página
// /documentos (convenções, estatuto, demarcação, institucional) e a tela
// "Documentos do site" do painel. O PDF fica no banco. As permissões são as de
// banner: documento do site é conteúdo do site, e a tela não busca pessoas.

const tags = ['Documentos do site'];
const str = { type: 'string' };
const nstr = { type: 'string',
    nullable: true };
const day = { type: 'string',
    nullable: true,
    description: 'AAAA-MM-DD (data pura, decisão 004), ou null.' };
const categoryProp = {
    type: 'string',
    enum: [...DOCUMENT_CATEGORIES],
    description: `Categoria: ${DOCUMENT_CATEGORIES.map(c => `${c} (${DOCUMENT_CATEGORY_LABELS[c]})`).join(', ')}.`,
};

const adminDocumentSchema = {
    type: 'object',
    properties: {
        id: str,
        category: categoryProp,
        title: str,
        description: nstr,
        validFrom: day,
        validUntil: day,
        registrationNumber: nstr,
        protocolDate: day,
        isPublished: { type: 'boolean' },
        status: { type: 'string',
            enum: [...PUBLIC_DOCUMENT_STATUSES],
            description: 'PUBLISHED (no site), DRAFT (rascunho com PDF), NO_FILE (rascunho sem PDF).' },
        isCurrent: { type: 'boolean',
            description: 'Tem as duas datas e hoje está entre elas.' },
        validityEnded: { type: 'boolean',
            description: 'O fim da vigência é antes de hoje (só informa).' },
        file: {
            type: 'object',
            nullable: true,
            properties: { originalName: str,
                size: { type: 'integer' },
                uploadedAt: { type: 'string',
                    format: 'date-time' } },
        },
        createdById: nstr,
        updatedById: nstr,
        createdAt: { type: 'string',
            format: 'date-time' },
        updatedAt: { type: 'string',
            format: 'date-time' },
    },
};

// O site recebe só isto: o Fastify corta o resto (quem enviou, o nome original…).
const publicSchema = {
    type: 'object',
    properties: {
        groups: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    category: categoryProp,
                    label: str,
                    documents: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: str,
                                title: str,
                                description: nstr,
                                validFrom: day,
                                validUntil: day,
                                isCurrent: { type: 'boolean' },
                                registrationNumber: nstr,
                                protocolDate: day,
                                file: {
                                    type: 'object',
                                    properties: {
                                        name: str,
                                        size: { type: 'integer' },
                                        url: { type: 'string',
                                            description: 'Caminho na API (o site põe o prefixo /api); `v` muda quando o PDF é trocado.' },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
    },
};

const documentBody = {
    category: categoryProp,
    title: { type: 'string',
        description: `Título como aparece no site, de ${PUBLIC_DOCUMENT_LIMITS.titleMin} a ${PUBLIC_DOCUMENT_LIMITS.titleMax} letras.` },
    description: { type: 'string',
        nullable: true,
        description: `Até ${PUBLIC_DOCUMENT_LIMITS.descriptionMax} letras; "" ou null = sem descrição.` },
    validFrom: { type: 'string',
        nullable: true,
        description: 'Início da vigência (convenções) ou data do documento, AAAA-MM-DD; null limpa.' },
    validUntil: { type: 'string',
        nullable: true,
        description: 'Fim da vigência (convenções), AAAA-MM-DD; null limpa.' },
    registrationNumber: { type: 'string',
        nullable: true,
        description: `Nº de registro no Mediador ("MR002811/2025"), até ${PUBLIC_DOCUMENT_LIMITS.registrationNumberMax} letras; "" ou null = não tem.` },
    protocolDate: { type: 'string',
        nullable: true,
        description: 'Data do protocolo no Mediador, AAAA-MM-DD; null limpa.' },
    isPublished: { type: 'boolean',
        description: 'true = no site (exige o PDF). Ao criar, ausente = false (rascunho).' },
};

const idParams = { type: 'object',
    required: ['id'],
    properties: { id: str } };

const errs = { 400: errorResponse,
    401: errorResponse,
    403: errorResponse,
    404: errorResponse };

const fieldErrors = `- 400: "${PUBLIC_DOCUMENT_MESSAGES.title}", "${PUBLIC_DOCUMENT_MESSAGES.description}", "${PUBLIC_DOCUMENT_MESSAGES.registrationNumber}", "${PUBLIC_DOCUMENT_MESSAGES.date}", "${PUBLIC_DOCUMENT_MESSAGES.validity}", "${PUBLIC_DOCUMENT_MESSAGES.publishWithoutFile}", \`Valor não aceito em "category".\`.`;

type IdParams = { id: string };

function sendError(reply: FastifyReply, error: Error) {
    return reply.status(errorToStatus(error)).send({ error: error.message });
}

/** Os cabeçalhos do PDF (site e painel). */
function pdfHeaders(reply: FastifyReply, fileName: string) {
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="${fileName}"`);
    reply.header('X-Content-Type-Options', 'nosniff');
}

export async function publicDocumentRouter(fastify: FastifyInstance, prisma: PrismaClient) {
    const documents = new PublicDocumentUseCase(createPublicDocumentAdapter(prisma));

    // ---- Site ----

    fastify.get('/public-documents', {
        config: { auth: publicRoute() },
        schema: {
            tags,
            summary: 'Documentos publicados do site, por categoria',
            description: 'Só os publicados com PDF, por categoria, na ordem do site; nada publicado → `{ groups: [] }`. Sem o conteúdo, sem quem enviou e sem o nome original do arquivo.',
            response: { 200: publicSchema },
        },
    }, async (_req, reply) => reply.send(await documents.publicList()));

    fastify.get('/public-documents/:id/file', {
        config: { auth: publicRoute(),
            ...publicDownloadRateLimit },
        schema: {
            tags,
            summary: 'O PDF de um documento publicado',
            description: `200 com \`application/pdf\`, \`Content-Disposition: inline\`, \`Cache-Control: public, max-age=3600\` e \`ETag\` (o SHA-256). \`If-None-Match\` com a ETag → 304 sem corpo. Rascunho, excluído, sem PDF ou inexistente → 404 "Documento não encontrado.". 60 por minuto por IP → 429. O \`?v=\` só muda o link.`,
            params: idParams,
            querystring: { type: 'object',
                properties: { v: { type: 'string' } } },
            response: { 404: errorResponse,
                429: errorResponse },
        },
    }, async (req: FastifyRequest<{ Params: IdParams }>, reply) => {
        const meta = await documents.publishedFile(req.params.id);
        if (!meta) return reply.status(404).send({ error: 'Documento não encontrado.' });
        reply.header('ETag', `"${meta.sha256}"`);
        reply.header('Cache-Control', 'public, max-age=3600');
        // Quem já tem esta versão não faz o PDF ser lido do banco.
        if (etagMatches(req.headers['if-none-match'], meta.sha256)) return reply.status(304).send();
        const data = await documents.fileData(req.params.id);
        if (!data) return reply.status(404).send({ error: 'Documento não encontrado.' });
        pdfHeaders(reply, meta.fileName);
        return reply.send(data);
    });

    // ---- Painel ----

    fastify.get('/admin/public-documents', {
        config: { auth: requires('READ_BANNER') },
        schema: {
            tags,
            summary: 'Todos os documentos do site (com os rascunhos)',
            description: 'Os não excluídos, na ordem do site, sem o conteúdo do PDF; sem paginação (no máximo 200).',
            response: { 200: { type: 'array',
                items: adminDocumentSchema },
            401: errorResponse,
            403: errorResponse },
        },
    }, async (_req, reply) => reply.send(await documents.adminList()));

    fastify.get('/admin/public-documents/:id/file', {
        config: { auth: requires('READ_BANNER') },
        schema: {
            tags,
            summary: 'O PDF para conferir, mesmo em rascunho',
            description: '`Cache-Control: no-store`, sem ETag. Inexistente ou excluído → 404 "Documento não encontrado."; sem PDF → 404 "O documento ainda não tem PDF.".',
            params: idParams,
            response: { 401: errorResponse,
                403: errorResponse,
                404: errorResponse },
        },
    }, async (req: FastifyRequest<{ Params: IdParams }>, reply) => {
        const r = await documents.adminFile(req.params.id);
        if (r.error) return sendError(reply, r.error);
        pdfHeaders(reply, r.fileName!);
        reply.header('Cache-Control', 'no-store');
        return reply.send(r.data);
    });

    fastify.post('/admin/public-documents', {
        config: { auth: requires('CREATE_BANNER') },
        schema: {
            tags,
            summary: 'Criar um documento (ainda sem PDF)',
            description: `O PDF vai depois, em POST /admin/public-documents/:id/file.\n${fieldErrors}\n- 400: "${PUBLIC_DOCUMENT_MESSAGES.tooMany}".`,
            body: { type: 'object',
                required: ['category', 'title'],
                properties: documentBody },
            response: { 201: adminDocumentSchema,
                ...errs },
        },
    }, async (req, reply) => {
        const r = await documents.create(req.body, adminOf(req).id);
        if (r.error) return sendError(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.status(201).send(r.document);
    });

    // Quem só cria (CREATE_BANNER) também envia o primeiro PDF do documento
    // (SR-200): o diálogo do painel cria e envia em seguida. Trocar um PDF que
    // já existe pede UPDATE_BANNER: conferido antes de ler o arquivo e, de
    // novo, dentro da trava do saveFile.
    fastify.post('/admin/public-documents/:id/file', {
        config: { auth: requiresAny('CREATE_BANNER', 'UPDATE_BANNER') },
        schema: {
            tags,
            summary: 'Enviar ou trocar o PDF (multipart, campo `file`)',
            description: `Até 10 MB; a assinatura do arquivo decide se é PDF.\n- 400: "Nenhum arquivo enviado.", "${PDF_UPLOAD_MESSAGES.empty}", "${PDF_UPLOAD_MESSAGES.tooBig}", "${PDF_UPLOAD_MESSAGES.notPdf}", "${PDF_UPLOAD_MESSAGES.truncated}".\n- 403: "${PUBLIC_DOCUMENT_MESSAGES.replaceForbidden}" (o documento já tem PDF e falta UPDATE_BANNER).\n- 409: "${PUBLIC_DOCUMENT_MESSAGES.noSpace}".`,
            consumes: ['multipart/form-data'],
            params: idParams,
            response: { 200: adminDocumentSchema,
                ...errs,
                409: errorResponse },
        },
    }, async (req: FastifyRequest<{ Params: IdParams }>, reply) => {
        const admin = adminOf(req);
        const canReplace = admin.has('UPDATE_BANNER');
        // Antes de ler o arquivo: não recebe 15 MB só para recusar.
        const denied = await documents.checkUpload(req.params.id, canReplace);
        if (denied) return sendError(reply, denied);
        const file = await req.file();
        if (!file) return reply.status(400).send({ error: 'Nenhum arquivo enviado.' });
        // Acima de 15 MB o @fastify/multipart para a leitura com 413.
        const data = await file.toBuffer();
        const r = await documents.uploadFile(req.params.id, data, file.filename, admin.id, canReplace);
        if (r.error) return sendError(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.send(r.document);
    });

    fastify.patch('/admin/public-documents/:id', {
        config: { auth: requires('UPDATE_BANNER') },
        schema: {
            tags,
            summary: 'Editar um documento',
            description: `Muda só o que vier; null limpa os opcionais; corpo vazio → 200 sem mudança.\n${fieldErrors}`,
            params: idParams,
            body: { type: 'object',
                properties: documentBody },
            response: { 200: adminDocumentSchema,
                ...errs },
        },
    }, async (req: FastifyRequest<{ Params: IdParams }>, reply) => {
        const r = await documents.update(req.params.id, req.body, adminOf(req).id);
        if (r.error) return sendError(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.send(r.document);
    });

    fastify.delete('/admin/public-documents/:id', {
        config: { auth: requires('DELETE_BANNER') },
        schema: {
            tags,
            summary: 'Excluir um documento (soft)',
            description: 'O documento sai do site e do painel; o PDF fica no banco. Nada barra a exclusão.',
            params: idParams,
            response: { 204: { type: 'null' },
                ...errs },
        },
    }, async (req: FastifyRequest<{ Params: IdParams }>, reply) => {
        const r = await documents.remove(req.params.id, adminOf(req).id);
        if (r.error) return sendError(reply, r.error);
        setAuditLabel(req, r.auditLabel ?? null);
        return reply.status(204).send();
    });
}
