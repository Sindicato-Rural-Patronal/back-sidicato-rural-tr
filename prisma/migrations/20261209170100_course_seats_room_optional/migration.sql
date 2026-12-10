-- Vagas no próprio curso e curso sem sala (decisão 008, item 6.8).
-- Só acrescenta e afrouxa: nenhuma linha é escrita.
-- - "seats" nasce nula em todos os cursos: as vagas continuam sendo a
--   capacidade da sala do curso, como sempre.
-- - DROP NOT NULL em "roomId" só afrouxa (curso todo em local externo); a FK
--   "course_roomId_fkey" (ON DELETE RESTRICT) fica como está.
-- - Os dois CHECK leem a tabela para validar e não escrevem nada. Hoje todos os
--   cursos passam (seats nula e roomId preenchido).
ALTER TABLE "course" ADD COLUMN IF NOT EXISTS "seats" INTEGER;
ALTER TABLE "course" ALTER COLUMN "roomId" DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'course_seats_positive') THEN
        ALTER TABLE "course" ADD CONSTRAINT "course_seats_positive" CHECK ("seats" IS NULL OR "seats" > 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'course_seats_or_room') THEN
        ALTER TABLE "course" ADD CONSTRAINT "course_seats_or_room" CHECK ("seats" IS NOT NULL OR "roomId" IS NOT NULL);
    END IF;
END $$;
