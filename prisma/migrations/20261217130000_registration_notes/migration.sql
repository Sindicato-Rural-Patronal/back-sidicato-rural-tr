-- Observação da equipe na inscrição (SR-197). Só acrescenta uma coluna que aceita
-- null: não muda nem apaga dado, e as inscrições que já existem ficam com null.
ALTER TABLE "courseUserRegistration" ADD COLUMN "notes" TEXT;
