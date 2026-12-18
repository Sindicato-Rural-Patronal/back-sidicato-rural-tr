-- Documentos do site (decisão 012, parte A; SR-191).
-- Só cria: duas tabelas novas, com a FK, os índices e o CHECK. Não altera
-- tabela que já existe, não faz UPDATE nem DELETE e não escreve nenhuma linha.
-- Para desfazer, basta voltar o commit: as tabelas ficam sem uso.

-- O documento. As datas são datas puras (decisão 004), gravadas como T00:00:00.000Z.
CREATE TABLE "PublicDocument" (
    "id" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
    "registrationNumber" TEXT,
    "protocolDate" TIMESTAMP(3),
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "updatedById" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicDocument_pkey" PRIMARY KEY ("id"),
    -- O fim da vigência não vem antes do início (quando as duas existem).
    CONSTRAINT "PublicDocument_validity" CHECK ("validUntil" IS NULL OR "validFrom" IS NULL OR "validUntil" >= "validFrom")
);

-- O PDF (1:1), em tabela à parte para nenhuma lista carregar os bytes.
CREATE TABLE "PublicDocumentFile" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicDocumentFile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PublicDocumentFile_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "PublicDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "PublicDocument_isPublished_category_idx" ON "PublicDocument"("isPublished", "category");

CREATE UNIQUE INDEX "PublicDocumentFile_documentId_key" ON "PublicDocumentFile"("documentId");
