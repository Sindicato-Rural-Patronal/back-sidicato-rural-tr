-- Programação dos cursos (decisão 008, ida 1, passo 2): cada curso ativo ganha
-- os horários equivalentes ao bloco que tem hoje, na mesma sala.
-- Só INSERT na tabela nova; nenhuma coluna de "course" é tocada.
-- Pode rodar de novo: só pega curso ativo sem nenhum horário ativo.
--
-- CRIA DADO EM PRODUÇÃO (regra 7): só vai para a main com a aprovação explícita
-- do usuário e o backup conferido.
--
-- A regra (opção B, escolhida pelo usuário em 09/12; decisão 008, item 4):
--   - um horário por dia, do dia do início ao dia do término, com a hora de
--     início e a de término do curso, na sala do curso;
--   - término com hora menor ou igual à do início em outro dia (19:00 → 17:00,
--     ou término 00:00): o bloco contínuo cortado na meia-noite, sem pedaço de
--     duração zero. A ocupação fica exatamente a de hoje;
--   - término antes ou igual ao início (dado inválido antigo) e curso excluído:
--     nenhum horário.
-- A série é de inteiros (data + inteiro = data): a série de "date" do Postgres
-- devolve timestamptz, e o dia passaria a depender do fuso da sessão.
WITH alvo AS (
  SELECT c.id, c."roomId", c."startTime" AS ini, c."endTime" AS fim,
         (c."endTime"::date - c."startTime"::date) AS dias,
         (c."endTime"::time > c."startTime"::time) AS mesmo_horario
  FROM "course" c
  WHERE c."isDeleted" = false
    AND c."endTime" > c."startTime"
    AND NOT EXISTS (SELECT 1 FROM "CourseSession" s
                    WHERE s."courseId" = c.id AND s."isDeleted" = false)
), horarios AS (
  SELECT a.id AS "courseId", a."roomId",
         CASE WHEN a.mesmo_horario THEN (a.ini::date + g.n) + a.ini::time
              ELSE GREATEST(a.ini, (a.ini::date + g.n)::timestamp) END AS s,
         CASE WHEN a.mesmo_horario THEN (a.ini::date + g.n) + a.fim::time
              ELSE LEAST(a.fim, (a.ini::date + g.n + 1)::timestamp) END AS e
  FROM alvo a
  CROSS JOIN LATERAL generate_series(0, a.dias) AS g(n)
)
INSERT INTO "CourseSession" ("id", "courseId", "roomId", "startTime", "endTime", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, "courseId", "roomId", s, e,
       now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
FROM horarios
WHERE e > s;
