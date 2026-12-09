-- Programação dos cursos (decisão 008, ida 2, passo 1): reconcilia os horários
-- com os cursos criados ou editados pela tela entre a ida 1 e a ida 2 (o código
-- antigo não gravava horários). Três passos, todos só na tabela nova
-- "CourseSession"; nenhuma coluna de "course" é tocada. Rodar de novo não muda
-- nada: depois do passo (c) todo curso ativo bate com os seus horários.

-- (a) Horário ativo de curso excluído passa a excluído.
UPDATE "CourseSession" s
SET "isDeleted" = true,
    "deletedAt" = now() AT TIME ZONE 'UTC',
    "updatedAt" = now() AT TIME ZONE 'UTC'
FROM "course" c
WHERE c.id = s."courseId"
  AND c."isDeleted" = true
  AND s."isDeleted" = false;

-- (b) Curso ativo que falha na consulta 6 (primeiro início diferente de
-- startTime, último término diferente de endTime, ou horário fora da sala do
-- curso): os horários dele passam a excluídos, e o passo (c) os refaz. Curso
-- sem horário nenhum não tem o que excluir e vai direto para o (c).
UPDATE "CourseSession" s
SET "isDeleted" = true,
    "deletedAt" = now() AT TIME ZONE 'UTC',
    "updatedAt" = now() AT TIME ZONE 'UTC'
FROM (
  SELECT c.id
  FROM "course" c
  JOIN "CourseSession" x ON x."courseId" = c.id AND x."isDeleted" = false
  WHERE c."isDeleted" = false
  GROUP BY c.id
  HAVING min(x."startTime") <> min(c."startTime")
      OR max(x."endTime") <> max(c."endTime")
      OR count(*) FILTER (WHERE x."roomId" IS DISTINCT FROM c."roomId") > 0
) falha
WHERE s."courseId" = falha.id
  AND s."isDeleted" = false;

-- (c) O mesmo INSERT da ida 1 (20261209160100_course_sessions_fill), só para
-- curso com sala: cada curso ativo sem horário ativo ganha os horários
-- equivalentes ao bloco que tem hoje.
WITH alvo AS (
  SELECT c.id, c."roomId", c."startTime" AS ini, c."endTime" AS fim,
         (c."endTime"::date - c."startTime"::date) AS dias,
         (c."endTime"::time > c."startTime"::time) AS mesmo_horario
  FROM "course" c
  WHERE c."isDeleted" = false
    AND c."roomId" IS NOT NULL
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
