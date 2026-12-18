-- Diretoria no site (decisão 009, SR-176): as gestões (mandatos) da diretoria e
-- as pessoas de cada gestão, com grupo, cargo e ordem. O site mostra a gestão
-- atual na página "Sobre nós".
--
-- SÓ CRIA: duas tabelas novas, os índices, as FKs (declaradas dentro do CREATE
-- TABLE), um CHECK e um índice único parcial. Nenhuma tabela existente é
-- alterada e nenhuma linha é escrita (regra 7). A relação
-- UserData.boardMemberships existe só no Prisma: a coluna fica em "BoardMember".
--
-- As FKs são RESTRICT: excluir é soft-delete ("isDeleted" + "deletedAt"), e
-- nenhum DELETE físico apaga membro em cascata.
--
-- Como desfazer: voltar o commit deixa as tabelas sem uso, sem quebrar nada.

-- Gestão: startDate e endDate são data pura (decisão 004), gravadas como
-- T00:00:00.000Z. "isPublished" = false é rascunho, que não aparece no site.
CREATE TABLE "BoardTerm" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoardTerm_pkey" PRIMARY KEY ("id"),
    -- O fim do mandato é no mesmo dia do início ou depois.
    CONSTRAINT "BoardTerm_dates" CHECK ("endDate" >= "startDate")
);

-- Membro: uma pessoa do cadastro numa gestão. "section" é a lista fixa do
-- código (lib/board-sections.ts), sem enum nem CHECK: grupo novo não pede migration.
CREATE TABLE "BoardMember" (
    "id" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "userDataId" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "position" TEXT,
    "isSubstitute" BOOLEAN NOT NULL DEFAULT false,
    "showPhoto" BOOLEAN NOT NULL DEFAULT false,
    "order" INTEGER NOT NULL DEFAULT 0,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoardMember_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BoardMember_termId_fkey" FOREIGN KEY ("termId")
        REFERENCES "BoardTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "BoardMember_userDataId_fkey" FOREIGN KEY ("userDataId")
        REFERENCES "UserData"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Os do schema.prisma: a gestão atual (publicadas pelo início), os membros de
-- uma gestão pela ordem e os membros de uma pessoa (exclusão e junção de cadastros).
CREATE INDEX "BoardTerm_isPublished_startDate_idx" ON "BoardTerm"("isPublished", "startDate");
CREATE INDEX "BoardMember_termId_order_idx" ON "BoardMember"("termId", "order");
CREATE INDEX "BoardMember_userDataId_idx" ON "BoardMember"("userDataId");

-- A mesma pessoa pode estar em dois grupos da mesma gestão (o presidente costuma
-- ser também delegado), mas não duas vezes no mesmo grupo. Só entre os membros
-- ATIVOS: tirar alguém da gestão libera a vaga. Índice parcial, no padrão de
-- "ExternalPlace_nameSearch_active_key", que não se escreve no schema.prisma.
CREATE UNIQUE INDEX "BoardMember_term_section_person_active_key"
    ON "BoardMember" ("termId", "section", "userDataId") WHERE "isDeleted" = false;
