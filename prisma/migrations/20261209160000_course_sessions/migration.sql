-- Programação dos cursos (decisão 008, ida 1, passo 1): as tabelas novas.
--
-- "CourseSession" é um horário da programação: um dia, início, término e um
-- lugar (uma sala do Sindicato ou um local externo). "ExternalPlace" é o lugar
-- fora do Sindicato (sítio, fazenda, escola), com uma descrição só por lugar.
--
-- Só cria tabelas, índices, CHECKs e um trigger: nenhuma tabela existente é
-- alterada e nenhuma linha é escrita. Quem preenche os horários dos cursos que
-- já existem é a migration seguinte (…_course_sessions_fill).
--
-- Horários como os do curso e da reserva: hora de parede de Brasília escrita
-- com Z (decisão 004). As FKs são RESTRICT: excluir é soft-delete, e nenhum
-- DELETE físico apaga horário em cascata.

CREATE TABLE IF NOT EXISTS "ExternalPlace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- Minúsculo e sem acento, preenchido pelo trigger abaixo; a aplicação nunca grava.
    "nameSearch" TEXT,
    "description" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalPlace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CourseSession" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "startTime" TIMESTAMP(3) NOT NULL,
    "endTime" TIMESTAMP(3) NOT NULL,
    "roomId" TEXT,
    "externalPlaceId" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseSession_pkey" PRIMARY KEY ("id"),
    -- Término sempre depois do início.
    CONSTRAINT "CourseSession_time_order" CHECK ("endTime" > "startTime"),
    -- O horário pertence ao dia em que começa e pode terminar à meia-noite,
    -- que a tela mostra como "24:00" (decisão 004, item 1).
    CONSTRAINT "CourseSession_same_day" CHECK ("endTime" <= date_trunc('day', "startTime") + interval '1 day'),
    -- Exatamente um lugar: uma sala do Sindicato ou um local externo.
    CONSTRAINT "CourseSession_one_place" CHECK (("roomId" IS NULL) <> ("externalPlaceId" IS NULL))
);

-- A ocupação de uma sala num período e a programação de um curso, por ordem de início.
CREATE INDEX IF NOT EXISTS "CourseSession_roomId_startTime_idx" ON "CourseSession"("roomId", "startTime");
CREATE INDEX IF NOT EXISTS "CourseSession_courseId_startTime_idx" ON "CourseSession"("courseId", "startTime");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSession_courseId_fkey') THEN
        ALTER TABLE "CourseSession" ADD CONSTRAINT "CourseSession_courseId_fkey"
            FOREIGN KEY ("courseId") REFERENCES "course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    -- Sala excluída é soft-delete: os horários antigos continuam apontando para ela.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSession_roomId_fkey') THEN
        ALTER TABLE "CourseSession" ADD CONSTRAINT "CourseSession_roomId_fkey"
            FOREIGN KEY ("roomId") REFERENCES "room"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CourseSession_externalPlaceId_fkey') THEN
        ALTER TABLE "CourseSession" ADD CONSTRAINT "CourseSession_externalPlaceId_fkey"
            FOREIGN KEY ("externalPlaceId") REFERENCES "ExternalPlace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

-- Busca e "mesmo nome" do local externo sem acento nem maiúscula, no desenho de
-- 20260929120000_course_booking_search: coluna preenchida por trigger com
-- immutable_unaccent_lower() (de 20260919100000_search_normalized). Trigger em
-- vez de coluna GENERATED para o `migrate diff` não acusar diferença com o schema.
CREATE OR REPLACE FUNCTION "ExternalPlace_fill_search"() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT
AS $$
BEGIN
    NEW."nameSearch" := immutable_unaccent_lower(NEW."name");
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "ExternalPlace_fill_search" ON "ExternalPlace";
CREATE TRIGGER "ExternalPlace_fill_search"
BEFORE INSERT OR UPDATE ON "ExternalPlace"
FOR EACH ROW EXECUTE FUNCTION "ExternalPlace_fill_search"();

-- "Sítio São João" e "sitio sao joao" são o mesmo lugar: nome único entre os
-- lugares ATIVOS, pela coluna de busca. Índice parcial, como o da
-- sala (20260929090000_room_soft_delete), que não se escreve no schema.prisma.
-- Os espaços das pontas e os repetidos a API tira antes de gravar (decisão 008, item 1).
CREATE UNIQUE INDEX IF NOT EXISTS "ExternalPlace_nameSearch_active_key"
    ON "ExternalPlace" ("nameSearch") WHERE "isDeleted" = false;
