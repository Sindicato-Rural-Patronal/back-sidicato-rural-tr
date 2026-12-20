# CLAUDE.md — back-sindicato-rural-tr

API do **Sindicato Rural de Terra Roxa**: cadastro de pessoas e empresas, administradores e regras de permissão, cursos e inscrições, salas e reservas, notícias, banners, galerias, cotações, Unimed e convênios, financeiro, auditoria e notificações do painel.

**Este arquivo é o contrato que o front usa (regra 3 do `../CLAUDE.md`): rota, permissão, corpo, resposta e erro descritos aqui têm de bater com o código.** Mudou uma rota? Atualize a linha dela no mesmo commit.

- O *porquê* de cada regra, migrations de dados e mudanças passadas ficam no `HISTORICO.md`.
- O detalhe de cada campo está no Swagger (`/docs`).

## Stack

- Node.js 22 + TypeScript, ESM (`"type": "module"`; import interno com extensão `.js`).
- Fastify 5: `@fastify/multipart` (upload), `@fastify/rate-limit`, `@fastify/cors`, `@fastify/swagger(-ui)`.
- Prisma 7 com `@prisma/adapter-pg` (PostgreSQL). Client gerado em `src/generated/prisma/` (não editar, não versionado).
- JWT (`jsonwebtoken`) + bcrypt; Zod para validação e env; sharp para imagens; Supabase Storage para arquivos públicos.
- Vitest: unitários em `src/**/__tests__/*_test.ts`, E2E em `src/e2e/*.e2e_test.ts`.

## Variáveis de ambiente

Validadas com Zod em `src/config/env.ts`; faltando obrigatória, o servidor não sobe.

```
DATABASE_URL=            # obrigatória
JWT_SECRET=              # obrigatória, mínimo 32 caracteres
PORT=3000
NODE_ENV=development     # development | production | test
CORS_ORIGIN=*            # lista separada por vírgula; "*" = qualquer origem, sem credentials
SUPABASE_URL=            # opcional no Zod, mas sem ela os uploads falham
SUPABASE_SECRET_KEY=     # idem (sb_secret_..., acesso total, só no servidor)
STORAGE_BUCKET=avatars
BANNER_BUCKET=course-banners
NEWS_BANNER_BUCKET=news-banners
```

Fora do Zod, lidas direto do `process.env`:
- `ENABLE_DOCS=true`: liga o Swagger em produção (`index.ts`; fora de produção ele sempre sobe).
- `GEOIP_DISABLED=1`: não consulta o local do IP na auditoria (`lib/geoip.ts`; com `NODE_ENV=test` também não consulta).

Os buckets precisam existir no Supabase e ser públicos.

## Arquitetura (hexagonal)

```
src/
  index.ts                 servidor: plugins, parser JSON, CORS, rate limit global, Swagger, rotas
  config/env.ts            env validado
  http/
    register-routers.ts    todas as rotas (usado pelo servidor e pelo app dos E2E)
    audit-hooks.ts         trilha de auditoria (hooks globais)
    error-handler.ts       apiErrorHandler
    router/                um plugin Fastify por módulo (schema Swagger + handler)
    controllers/           leem a request, checam permissão, chamam o use case
    lib/                   route-auth.ts (acesso por rota), require-permission.ts (errorToStatus), public-rate-limit.ts, swagger-schemas.ts,
                           request-parsing.ts (parser de JSON, opções do Ajv, limites dos números),
                           export-reply.ts (resposta, auditoria e limite das exportações)
  usecase/                 regras de negócio (sem Fastify; Prisma só pelos ports)
    export/                montador de relatórios (decisão 006): catálogo de campos por fonte, motor e modelos da equipe
  ports/external/          interfaces dos repositórios
  adapter/database/        implementações Prisma dos ports; list-filters.ts; prisma-errors.ts
  adapter/storage/         Supabase Storage (createStorageAdapter)
  lib/                     utilitários puros (datas, CPF, CSV, Excel, auditoria, imagens, listas fixas…)
  errors/                  erros tipados
  scripts/                 scripts avulsos (seed local, normalização antiga)
  e2e/                     testes E2E + helpers
```

Exceções conhecidas à regra "Prisma só no adapter":
- `http/router/audit-router.ts`, `http/audit-hooks.ts` e `adapter/database/audit-cleanup.ts` falam com `AuditLog` direto, sem port.
- `usecase/register-for-course-full.ts` recebe o `PrismaClient` e monta os adapters dentro da transação.

## Convenções que valem para tudo

**Horário "de parede" — data e hora (decisão 004).**
- Datas de curso, horário da programação, reserva de sala e agendamento/data de notícia são a hora de Brasília rotulada em UTC: `2026-10-05T08:00:00.000Z` = 08:00 em Terra Roxa.
- O painel monta a string; o backend não converte fuso. Com fuso (`-03:00`) é recusado (`wallDateTime(campo)`: "<campo> inválido: use data e hora no formato AAAA-MM-DDTHH:MM:00.000Z (hora de Brasília).").
- As funções ficam em `lib/brasilia-time.ts` (SR-163), pelo `Intl` com `America/Sao_Paulo`, sem −3 h fixo: `nowWallClock()` ("agora" nesse formato; `usecase/news-visibility.ts` e `room-availability.ts` reexportam), `todayWallDay()`, `wallDay(d)` (o dia, `iso.slice(0, 10)`), `wallHm(d)` ("HH:MM"), `wallDayLabel(d)` ("DD/MM"), `wallEndLabel(fim)` ("24:00" quando o término é a meia-noite seguinte), `wallFromParts(dia, hm)` e `addWallDays(dia, n)`.
- "Hoje" das listas ainda é `todayInBrazil()` (`lib/quote-products.ts`, 00:00 do dia de Brasília com Z), e `isRegistrationDeadlinePassed` ainda tem o seu −3 h: ficam para a I2 da decisão 004.
- Instantes de verdade, como criado em, banners (`-03:00` explícito) e auditoria, são UTC normal.

**Soft-delete — as duas regras.**
1. *Antes de excluir*, barra só o que ainda está vivo e vai acontecer: sala presa por curso/reserva que não terminou, regra presa por administrador ativo. Registro já excluído ou coisa que já passou nunca barra.
2. *Ao excluir*, o que só existe por causa do registro cai junto, na mesma transação. Ex.: excluir pessoa leva login, convite não usado, inscrições ativas, escala de instrutor, Unimed, propriedades, relações, contato público, vínculos com empresas e os lugares dela na diretoria; excluir a gestão da diretoria leva os membros.

Nada disso é apagado de verdade; só sai das telas. Têm `isDeleted`: UserAdmin, UserData, UserInstructor, CourseInstructor, course, CoursePhoto, CourseSession, ExternalPlace, room, RoomBooking, News, courseUserRegistration, Property, Banner, ContactMessage, UserRelation, UnimedBeneficiario, Company, ReportTemplate, BoardTerm, BoardMember, PublicDocument e os modelos de categoria, caixa, lançamento, recorrência e forma de pagamento do financeiro. Todos esses têm `isDeleted` + `deletedAt`.

**Valor único + soft-delete.** Um `@unique` cheio conta as linhas excluídas e prende o valor para sempre. Há duas saídas:
- **Índice parcial** `WHERE "isDeleted" = false`, quando o valor deve voltar a ficar livre: CPF de pessoa, inscrição ativa no curso, `UserAdmin.username`, nome da sala, CNPJ de empresa, nome do modelo de relatório da equipe (por conjunto, sem diferenciar maiúsculas), nome do local externo (pelo `nameSearch`, sem acento nem maiúscula), membro da diretoria por (gestão, grupo, pessoa). Vai na migration (não dá para escrever no schema).
- **Upsert que revive a linha**, quando é o mesmo registro voltando: `UnimedBeneficiario` por pessoa, `UserInstructor`, `CourseInstructor` por (instrutor, curso), forma de pagamento por nome.

Conferência de conflito em use case enxerga só os ativos; sem uma das duas saídas o `create` estoura P2002.

**Erro do banco não vira "não encontrado".** O adapter devolve `null`/`false` só quando o registro não existe: `catch (e) { return semRegistro(e, null) }` (`adapter/database/prisma-errors.ts`) reconhece P2025/P2001/P2016/P2018 e **relança** o resto. Nada de `catch {}` mudo.

**Tipos do Prisma.**
- O `PrismaClient` vem de `src/generated/prisma/client.js`, nunca de `@prisma/client/extension`, que é `any` e desliga a conferência.
- Campo inexistente dentro de um `where` não é pego na compilação (estoura em execução), e filtro faltando (o `isDeleted` esquecido) só o teste pega.
- Coluna enum vai tipada com o enum do Prisma nos ports (`gender`, `maritalStatus`, `ethnicity`, `educationLevel`, `memberStatus`, `AddressType`, `QuotePeriod`…).

**Texto e links.**
- Nomes de cadastro (pessoa, sala, títulos de vínculo) são normalizados com `lib/text.ts` (`upperNoAccents`).
- Título de curso, de reserva e de notícia vão como digitados, porque aparecem no site.
- Links salvos aceitam só `http(s)` (`httpUrl` em `usecase/company-schema.ts`). Botão do banner também aceita caminho do site.

**Busca sem acento** (`adapter/database/list-filters.ts`, usada nas listas e nas exportações).
- **Texto:** "joao" acha "João". Os nomes são comparados nas colunas `*Search` com `searchKey(termo)`. São elas: `UserData.nameSearch`, `Company.nameSearch`/`tradeNameSearch`, `course.nameSearch`, `RoomBooking.titleSearch`, `ExternalPlace.nameSearch` (decisão 008: as sugestões de `GET /admin/external-places` e a procura do lugar pelo nome na gravação do curso). Um trigger as preenche (`*_fill_search`, função `immutable_unaccent_lower`); a aplicação nunca grava nelas.
- **CPF e CNPJ:** só entram quando o termo parece documento (números e `.-/()+`), comparando os dígitos.
- **Telefone:** mesma regra, a partir de 3 dígitos, em `phone`/`phone2`/`phone3`. Procura pelos dígitos e pelo termo digitado, porque cadastros antigos têm máscara.

**Imagens e arquivos.**
- Imagem pública passa por `validateImageUpload` (JPG, PNG, WEBP ou GIF, até 15 MB) e é regravada pelo sharp antes do bucket. Vale para capa de curso, notícia, banner, galeria da home e logo de convênio.
- O logo de parceiro também passa pelo sharp, mas com lista própria: só JPG, PNG e WEBP.
- Exceções, que ainda vão como chegaram (só validadas): o avatar e a foto da galeria do curso.
- PDF de ficha de inscrição, comprovante do financeiro e PDF dos documentos do site ficam **no banco** (`Bytes`, em tabela à parte do registro), nunca em bucket. O do documento do site é o único servido sem login: só publicado, com ETag e limite por IP (decisão 012), e passa por `validatePdfUpload` (`lib/pdf-upload.ts`: a assinatura `%PDF-`, o `%%EOF` e o tamanho).

## Autenticação e permissões

**Token.**
- `POST /auth/login` devolve um JWT de 8 h (`ADMIN_TOKEN_TTL`) com `{ userId (= UserAdmin.id), username, role, authTime }`.
- `POST /auth/refresh` troca um token ainda válido por outro de 8 h, enquanto o admin existir (não excluído, com regra) e o login tiver sido há no máximo 24 h (`ADMIN_SESSION_MAX_SECONDS`). Fora disso → 401.
- O painel renova sozinho. O header é `Authorization: Bearer <token>`.

**Acesso declarado na rota** (`http/lib/route-auth.ts`, decisão 001 da Arquitetura). Toda rota diz o que exige em `config.auth`:
- `publicRoute()`: qualquer um.
- `loggedIn()`: qualquer admin com login válido ("Minha conta", o sino, o Painel Geral, `/auth/refresh`, CEP).
- `requires('X', 'Y')`: todas as permissões listadas (a junção de cadastros pede duas).
- `requiresAny('X', 'Y')`: basta uma das permissões listadas (SR-200). Só o envio do PDF do documento do site usa (`CREATE_BANNER` ou `UPDATE_BANNER`); o Swagger diz "Exige uma destas: X ou Y.".
- `requiresFrom(req => [...] | null)`: calculada por params/query, nunca pelo corpo; `null` = só o login. Só a exportação usa (`cadastros` pede duas), o registro dos documentos do navegador (a permissão do `:kind`) e os modelos de relatório da equipe (a do conjunto, `datasetPermissions`).

Um hook `onRequest`, num plugin que envolve todos os routers (`registerRouters`), confere antes de ler o corpo. As respostas são as mesmas em todas as rotas:
- sem token ou token inválido → 401 `{ error: "Unauthorized" }`; admin excluído/sem regra → 401 `{ error: "Admin not found" }`; sem a permissão → 403 `{ error: "Forbidden" }`;
- rota **sem** declaração → 500 `{ error: "Rota sem regra de acesso." }`: fica fechada, não aberta;
- como a checagem vem antes da validação, sem token ou sem permissão o 401/403 aparece antes de qualquer 400/404.

O hook preenche `request.admin` (`{ id, permissions, has(p) }`), lido uma vez por request. Os controllers pegam quem chamou com `adminOf(request)`. Fica no handler só o que depende do registro (as travas de "Anti-escalonamento") ou do corpo (criar curso copiando capa/instrutores pede também `UPDATE_COURSE`, com `request.admin.has`).

O teste de inventário (`http/__tests__/route-auth-inventory_test.ts`) monta todas as rotas e reprova rota sem declaração, rota pública fora de `ROTAS_PUBLICAS`, rota com `requiresAny` fora de `UMA_DAS_PERMISSOES` e rota pública que grava ou recebe CPF sem limite próprio. **Rota pública nova entra em `ROTAS_PUBLICAS`, e rota que aceita uma das permissões entra em `UMA_DAS_PERMISSOES`, as duas com o motivo.**

**Permissões.**
- Não são hierárquicas: `READ_USER_ADMIN` não inclui `READ_USER`.
- O enum `Permission` (`prisma/schema.prisma`) tem 40: `CREATE_/UPDATE_/DELETE_/READ_` × `USER`, `COURSE`, `RULE`, `USER_ADMIN`, `NEWS`, `BANNER`, `MARKET_QUOTE`, `FINANCE` e `CONVENIO`, mais `READ_CONTACT`, `UPDATE_CONTACT`, `READ_AUDIT` e `UPDATE_AUDIT`.
- `CREATE_MARKET_QUOTE` e `DELETE_MARKET_QUOTE` existem mas nenhuma rota usa.
- As regras aceitam qualquer valor do enum (`Object.values(Permission)` em `rule-router.ts`).

**Permissão nova só chega a uma regra por migration.**
- Nada no servidor cria nem atualiza regra ao subir (não existe mais inicialização automática, ver `HISTORICO.md`).
- Ao criar uma permissão, a migration que a põe no enum também a concede às regras que fizer sentido. Exemplos: `*_CONVENIO` para quem tinha `UPDATE_BANNER`, `UPDATE_AUDIT` para quem tinha `READ_AUDIT`.
- Sem isso, ninguém, nem o super admin, consegue usar a rota nova.

**Banco novo não tem admin.**
- O primeiro precisa ser inserido à mão: uma `Rule` com todas as permissões, um `UserData` e um `UserAdmin` com hash bcrypt.
- Em desenvolvimento, `npx tsx src/scripts/seed-local-e2e.ts` (só com `DATABASE_URL` local) cria regra, admin e pessoas de exemplo.
- `prisma/limpeza-inicial.sql` zera um banco mantendo um admin escolhido.

**Anti-escalonamento** (`usecase/admin-guards.ts`). "Mais forte" = tem alguma permissão que quem pede não tem (`exceedsActor`).
- Criar, convidar, editar ou excluir admin exige que a regra dele, a atual **e** a nova, caiba nas permissões de quem pede. Senão → 403.
- Editar regra exige que ela caiba nas permissões de quem pede, mesmo só para renomear ou tirar permissões → senão 403.
- Excluir admin, ou a pessoa dele (que leva o login junto), passa por `checkAdminRemoval`:
  - não a si mesmo → 400;
  - não quem é mais forte → 403;
  - nunca o último admin ativo → 400.

**Limites por IP** (`@fastify/rate-limit`, contado por `request.ip`).
- **Global:** 600/min. O IP real vem do proxy por `trustProxy` em `index.ts`; a decisão 002 da Arquitetura trata da topologia.
- **Login e refresh:** 10 a cada 5 min.
- **`PATCH /admin/me`:** 10 a cada 5 min.
- **Exportação** (`GET`/`POST /admin/export/:dataset`): 30/min, cada rota e método contando separado. O excesso responde 429 `{ error: "Muitas exportações seguidas. Aguarde um minuto e tente de novo." }`. O catálogo não tem limite próprio.
- **Documentos do navegador** (`POST /admin/export/documents/:kind`): 30/min, contando à parte das exportações → 429 `{ error: "Muitos documentos seguidos. Aguarde um minuto e tente de novo." }`.
- **Rotas públicas** (`http/lib/public-rate-limit.ts`): inscrição (`register-by-cpf`, `register-full`) e `POST /contacts/message` com 10/min; `POST /users/lookup-cpf` com 20/min; o download do PDF de documento do site (`GET /public-documents/:id/file`) com 60/min → 429 `Muitos downloads seguidos. Aguarde um minuto e tente de novo.`.
- Cada rota conta separado. O excesso nas rotas públicas responde 429 `{ error: "Muitas tentativas seguidas. Aguarde um minuto e tente de novo." }`; no login, a mensagem padrão do plugin.
- **Por CPF** (`lib/cpf-attempt-limiter.ts`, na memória do processo): 5 erros na última hora para o mesmo CPF, somando a consulta, o `register-by-cpf` e o `register-full`, → 429 "Muitas tentativas com este CPF. Aguarde uma hora ou procure o Sindicato.", até com o par certo. Conta erro também para CPF sem cadastro, para o 429 não revelar quem tem. Ver Inscrições.

## Erros

Use case devolve `{ error?: Error; ...resultado }`; sem `error` = sucesso. O controller responde `reply.status(errorToStatus(error)).send({ error: error.message })` e nunca chama `send` duas vezes. Toda resposta de erro é `{ error: string }`.

`errorToStatus` (`http/lib/require-permission.ts`):

```
NotFoundError      → 404
ConflictError      → 409
BusinessRuleError  → 409
ForbiddenError     → 403
AuthError          → 401
TooManyAttemptsError → 429
qualquer outro     → 400   (ValidationError, Error, e também error ausente)
```

O que o use case **lança** (em vez de devolver) cai no `apiErrorHandler` (`http/error-handler.ts`):
- validação do JSON schema (Ajv) → 400 com a mensagem do Ajv em português (`http/validation-message.ts`), ex.: `Valor maior que o máximo em "amountCents": 2147483647.`;
- `ZodError` de um `.parse` → 400 com a mensagem do primeiro problema e o campo (`Campo "amountCents": …`). A regra continua sendo `safeParse` ou `parseQuery`; isto é a rede;
- P2002 → 409 "Registro já existe (dados únicos em conflito).". Para saber **qual** índice foi, use `uniqueViolationTarget` (`lib/prisma-errors.ts`), a única leitura que existe: com o `@prisma/adapter-pg` o `meta.target` não vem, e o nome do índice está em `meta.driverAdapterError.cause.constraint.index` (ela lê os dois, `meta.target` primeiro). Quem depende do índice: o `register-full` (CPF × inscrição), o cadastro de administrador (usuário × pessoa) e a recorrência/Nº do Financeiro. `register-by-cpf` e a inscrição pela equipe só gravam uma linha de `courseUserRegistration`, então qualquer P2002 neles já é a inscrição repetida;
- P2003 → 409 "Registro em uso e não pode ser removido.";
- valor que o banco recusa → **400**: P2020 ou SQLSTATE 22003 "Número fora do limite permitido."; P2000 ou 22001 "Texto longo demais para o campo."; SQLSTATE 22007/22008/22009 "Data fora do intervalo aceito." (ano 0 ou antes de 4713 a.C., que o JavaScript aceita); P2007 e o resto da classe 22 do Postgres (ex.: caractere nulo `\u0000` no texto) "Valor inválido.". O SQLSTATE vem de `postgresSqlState` (`lib/prisma-errors.ts`), porque o driver adapter entrega esses erros como P2039 com o código em `meta.driverAdapterError.cause`;
- erro com `statusCode` < 500 (ex.: 429 do rate limit) → esse status com a mensagem;
- o resto → 500 "Erro interno do servidor." e `request.log.error`.
- `ValidationError` lançado tem `statusCode = 400` → 400 com a mensagem. Filtro de consulta validado com `parseQuery` (`errors/validation.ts`) sai assim: "Parâmetro inválido: <campo>".

**Entrada que não chega a ser 500** (SR-055, `http/lib/request-parsing.ts`, o mesmo no servidor e no app dos E2E):
- **JSON malformado** no corpo → 400 "O corpo da requisição não é um JSON válido." (`parseJsonBody`). Corpo vazio com `content-type: application/json` continua valendo `{}`.
- **Números com limite:** um hook `onRoute` (`limitNumberInputs`, registrado em `registerRouters`) põe em toda propriedade `integer` do corpo, da query e dos parâmetros os limites do int4 do Postgres (−2.147.483.648 a 2.147.483.647) e em toda `number` os do número finito, sem afrouxar o que a rota já declarou. Fora disso, 400 do Ajv citando o campo. Rota nova ganha isso sozinha.
- **`strictNumbers: false`** no Ajv (`AJV_CUSTOM_OPTIONS`): com o padrão do Ajv 8, `?page=1e400` (Infinity depois da coerção) passava sem conferir nem o `maximum`.

**Regra das listagens:** sempre 200, com lista vazia ou página zerada. 404 só em detalhe ou ação sobre id inexistente.

Classes (`src/errors/`; as bases aceitam mensagem opcional e são usadas direto com texto em vários use cases):

| Base (arquivo) | Filhas |
|---|---|
| `AuthError` (`auth.ts`) | `InvalidCredentialsError` "Invalid username or password" |
| `ForbiddenError` (`auth.ts`, estende `Error`) | mensagem por parâmetro (padrão "Sem permissão para esta ação.") |
| `BusinessRuleError` (`business-rule.ts`) | `RoomAlreadyBookedError` (mensagem por parâmetro: "Sala ocupada: …" na reserva, "No dia …, a sala … está ocupada: …" no curso), `RegistrationsUnavailableError` "Inscrições indisponíveis para este curso.", `RegistrationDeadlinePassedError` "Prazo de inscrição encerrado.", `CourseFullError` "Curso lotado — sem vagas disponíveis.", `IdentityNotConfirmedError` "Não foi possível confirmar seu cadastro pelo site. Procure o Sindicato para fazer a inscrição.", `ClosedMonthError` "O mês MM/AAAA está fechado no caixa "X". Reabra o mês para mudar lançamentos dele." (ver Financeiro) |
| `ConflictError` (`conflict.ts`, 20 filhas) | `CpfAlreadyInUseError` "CPF já cadastrado para outra pessoa.", `RgAlreadyInUseError`, `RuleInUseError`, `RoomNameAlreadyExistsError`, `RoomHasCoursesError`, `RoomHasBookingsError`, `UsernameAlreadyExistsError`, `AdminAccountAlreadyExistsError`, `CourseRegistrationAlreadyExistsError` "Esta pessoa já está inscrita neste curso." (as duas inscrições públicas), `InstructorAlreadyExistsError`, `InstructorAlreadyAssignedError`, `UnimedBeneficiarioAlreadyExistsError`, `ConvenioSlugAlreadyExistsError`, `CompanyCnpjAlreadyExistsError`, `PublicContactAlreadyExistsError`, `CompanyMemberAlreadyExistsError`, `MergeDifferentCpfError`, `MergeBothHaveLoginError`, `FinanceNumberInUseError` "O número 123 já é de outro lançamento." / "… de um lançamento excluído.", `BoardMemberAlreadyExistsError` "Esta pessoa já está neste grupo da gestão." |
| `NotFoundError` (`not-found.ts`, 33 filhas) | `CourseNotFoundError` "Course not found", `UserNotFoundError`, `UserDataNotFoundError` "Invalid userDataId: user not found", `AdminNotFoundError`, `NewsNotFoundError`, `RoomNotFoundError`, `RuleNotFoundError`, `RoleNotFoundError`, `PermissionRuleNotFoundError`, `RegistrationNotFoundError`, `PhotoNotFoundError`, `UserRelationNotFoundError`, `PropertyNotFoundError`, `AddressNotFoundError` "CEP not found", `InstructorNotFoundError`, `ContactMessageNotFoundError`, `BannerNotFoundError`, `MarketQuoteNotFoundError`, `AdminInviteInvalidError` "Convite inválido, expirado ou já utilizado.", `FinanceCategoryNotFoundError`, `FinanceTransactionNotFoundError`, `UnimedBeneficiarioNotFoundError`, `GalleryAlbumNotFoundError`, `GalleryPhotoNotFoundError`, `ConvenioNotFoundError`, `CompanyNotFoundError`, `PublicContactNotFoundError`, `CompanyMemberNotFoundError`, `RoomBookingNotFoundError`, `CpfPhoneNotFoundError` "Não encontramos cadastro com este CPF e telefone.", `BoardTermNotFoundError` "Gestão não encontrada.", `BoardMemberNotFoundError` "Membro não encontrado.", `PublicDocumentNotFoundError` "Documento não encontrado." |
| `TooManyAttemptsError` (`too-many-attempts.ts`, estende `Error`, `statusCode = 429`) | "Muitas tentativas com este CPF. Aguarde uma hora ou procure o Sindicato." |
| `ValidationError` (`validation.ts`, estende `Error`) | mensagem obrigatória → 400 |

Fora de `src/errors/`:
- `CourseEndedError` (BusinessRule, `lib/course-registration-rules.ts`): "Este curso já terminou e não aceita mais inscrições.";
- `CourseNotInProgressError` (BusinessRule, `usecase/complete-course.ts`);
- `PersonAlreadyRegisteredError` (Conflict, `usecase/admin-course-registrations.ts`): "Pessoa já inscrita neste curso".

## Paginação e filtros

Listas paginadas aceitam `?page=1&limit=20` e respondem `{ data, total, page, limit, totalPages }`. O schema aceita `limit` até 1000, mas vários controllers cortam em 100.

| Rota | Filtros |
|---|---|
| `GET /admin/users` | `search` (nome/e-mail sem acento; CPF e telefone com ou sem máscara), `memberType`, `memberClassification`, `gender`, `ethnicity`, `educationLevel`, `incompleteRegistration` (true = falta foto, propriedade, CPF, nascimento ou sexo; RG não conta), `activeMember` (true = `memberStatus ACTIVE` com validade vazia ou ≥ hoje) |
| `GET /admin/users/admins` | `search` (usuário), `rulesId` |
| `GET /admin/companies` | `search`, `type`, `isPartner` |
| `GET /admin/unimed` | `search` (nome/CPF/telefone da pessoa), `userDataId` |
| `GET /admin/courses` | `status` (os 5), `search` (nome ou nº do evento), `year` (ano do início), `view` (`upcoming` \| `stored`, ver Cursos) |
| `GET /admin/courses/:courseId/registrations` | `confirmed` (SR-157): `true` = só as confirmadas, `false` = só as a confirmar, ausente ou vazio = todas; vale para `total`/`totalPages`; outro valor → 400 "Parâmetro inválido: confirmed" |
| `GET /admin/news` | `status` = PUBLISHED (no ar) / SCHEDULED (agendada) / UNPUBLISHED (rascunho), `search` (título) |
| `GET /admin/contacts/messages` | `read`, `search` |
| `GET /admin/audit-logs` | ver Auditoria |
| `GET /admin/finance/transactions` | ver Financeiro |

## Rotas

Autenticação na última coluna: **Pública**, **Login** (qualquer admin) ou a permissão exigida.

### Saúde e endereço
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/` | `{ status: 'ok', uptime }` | Pública |
| `GET` | `/health` | `{ status: 'ok' }`, leve: não consulta o banco nem o storage (healthcheck; o do Coolify ainda usa `/site-settings`) | Pública |
| `GET` | `/address/cep/:cep` | `FetchAddressByCepUseCase`, endereço pelo CEP; CEP inexistente → 404 "CEP not found". Só o painel usa: aberta, emprestava o IP do servidor para consultas ao ViaCEP | Login |

### Login
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `POST` | `/auth/login` | `{ username, password }` → `{ token }`; errado → 401; 10 por 5 min | Pública |
| `POST` | `/auth/refresh` | token válido → token novo (ver Autenticação) | Login (o próprio token) |

### Minha conta
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/me` | `{ userId, userDataId, username, name, avatar, rulesId, ruleName, permissions[], dashboardPrefs }` (`userId` = UserAdmin.id) | Login |
| `PATCH` | `/admin/me` | `UpdateMeUseCase`: `{ name?, username?, password?, currentPassword? }` → `{ message: 'ok' }` | Login |
| `PATCH` | `/admin/me/preferences` | `{ dashboardPrefs: {...} }` → `{ dashboardPrefs }` | Login |
| `POST` | `/admin/me/avatar` | multipart → `{ avatarUrl }`; troca a foto do `UserData` do próprio admin | Login |

**`PATCH /admin/me`:**
- Trocar a senha exige `currentPassword` junto com `password` (a nova, com 8+ caracteres).
- Sem `currentPassword` → 400 "Informe a senha atual para trocar a senha.". Errada → 400 "Senha atual incorreta.". É 400 e não 401 porque o painel trata 401 como sessão vencida.
- Com erro, nada do pedido é gravado.
- Nome e usuário (3+ caracteres) sozinhos não pedem a senha. Usuário de outro admin → 409.
- 10 pedidos por 5 min por IP.
- Os tokens já emitidos continuam valendo depois da troca: não há versão de token.

**Preferências:**
- O conteúdo é livre e **substitui o objeto inteiro**.
- Tem de ser objeto simples (null, array ou outro tipo → 400) de no máximo 4 KB em JSON (`MAX_PREFS_BYTES`).
- `null` em `GET /admin/me` enquanto nunca salvou.

**Avatar:** imagem até 15 MB, gravada **como veio** no bucket `avatars` (o back não reduz; a foto antiga e a nova têm o tamanho que foi enviado).

### Pessoas (UserData)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `POST` | `/users` | `CreateUserUseCase` — formulário do painel; `{ name, phone, cpf, email? }` → 201 | `CREATE_USER` |
| `GET` | `/admin/users` | `ListUsersUseCase` (paginada, filtros acima). Cada pessoa traz `memberStatus` e `membershipValidUntil`: é a lista e também a busca de pessoa dos formulários. Selo "Sócio" = `memberStatus ACTIVE` com validade vazia ou de hoje em diante | `READ_USER` |
| `GET` | `/admin/users/:id` | `GetUserDetailUseCase` (ficha completa) | `READ_USER` |
| `PATCH` | `/users/:id` | `UpdateUserDataUseCase` | `UPDATE_USER` |
| `DELETE` | `/users/:id` | `DeleteUserDataUseCase` → 204 (soft, leva junto o que depende da pessoa) | `DELETE_USER` (+ `DELETE_USER_ADMIN` se a pessoa tem login) |
| `POST` | `/admin/users/:id/avatar` | multipart → `{ avatarUrl }` | `UPDATE_USER` |
| `GET` · `POST` | `/admin/users/:id/relations` | listar · criar relação `{ targetId, label? }` (a inversa, B→A, é criada sozinha, sem rótulo) | `READ_USER` · `UPDATE_USER` |
| `DELETE` | `/admin/users/:id/relations/:relationId` | remover relação | `UPDATE_USER` |
| `GET` · `POST` | `/admin/users/:id/properties` | listar · criar propriedade da pessoa | `READ_USER` · `UPDATE_USER` |
| `PATCH` · `DELETE` | `/admin/users/:id/properties/:propertyId` | editar · excluir (dono errado → 404) | `UPDATE_USER` |
| `GET` | `/admin/users/duplicates?limit=50` | cadastros repetidos | `READ_USER` |
| `GET` | `/admin/users/merge-preview?ids=a,b` | os dois lado a lado | `READ_USER` |
| `POST` | `/admin/users/merge` | `{ keepId, removeId }` | `DELETE_USER` **e** `UPDATE_USER` |

> Atenção: `GET /admin/users/:id` é a ficha da **pessoa**; `PATCH`/`DELETE /admin/users/:id` são do **administrador** (UserAdmin).

**Cadastro e edição:**
- Nome, telefone e CPF são obrigatórios no cadastro. E-mail é opcional: vazio ou null = sem e-mail; preenchido, tem de ser válido (`lib/person-email.ts`).
- E-mail e telefone podem repetir entre pessoas.
- CPF de outra pessoa ativa → 409 "CPF já cadastrado para outra pessoa."; RG repetido → 409.
- `UserDataAdapter` grava CPF só com dígitos e e-mail normalizado.
- `memberType` vem da lista fixa (`lib/member-types.ts`); fora dela → 400.
- `cadPro` aceita até 5 itens.
- O endereço da pessoa é o de uma propriedade, a principal em `primaryPropertyId`. Não há endereço direto na pessoa.

**Excluir pessoa:**
- Sem login no painel, basta `DELETE_USER`.
- Com login, exige também `DELETE_USER_ADMIN` → senão 403 "Esta pessoa tem acesso ao painel: excluí-la exige também a permissão de excluir administradores.".
- Com login, passa também por `checkAdminRemoval`:
  - o próprio cadastro → 400;
  - administrador mais forte → 403;
  - último admin ativo → 400.

**Cadastros repetidos** (`usecase/merge-users.ts`, `adapter/database/user-merge-adapter.ts`). A inscrição pública acha a pessoa só pelo CPF, então quem estava sem CPF ganha um segundo cadastro.
- **`duplicates`** → `{ groups: [{ key, reason: NOME|TELEFONE|EMAIL, people: [{ id, name, cpf, email, phone, createdAt, hasLogin, counts: { registrations, companies, properties, relations } }] }] }`.
  - Junta pessoas ativas com o mesmo `nameSearch`, telefone (dígitos) ou e-mail, desde que **ao menos uma esteja sem CPF**.
  - O mesmo par sai uma vez só.
  - `hasLogin` = existe `UserAdmin` (mesmo excluído).
- **`merge`** → `{ keepId, removedId, movedRegistrations, movedCompanies, movedProperties, movedRelations, filledFields[] }`. Numa transação, passam de `removeId` para `keepId`:
  - inscrições: as duplicadas no mesmo curso → fica a de `keepId`;
  - vínculos com empresa: o repetido → fica o título de `keepId`;
  - propriedades e relações nos dois sentidos;
  - Unimed (e `titularId`), contato público e instrutor, só quando `keepId` não tem o seu;
  - `UserAdmin`, `AdminInvite` e `RoomBooking.responsibleUserDataId`;
  - membros da diretoria: o do removido no mesmo grupo da mesma gestão em que `keepId` já está é marcado como excluído; os outros passam.
  - Depois, os campos **vazios** de `keepId` são preenchidos com os do removido, que vira `isDeleted`. O removido é excluído **antes** de o CPF passar.
  - Recusa: mesmo id ou cadastro já excluído → 400; CPFs diferentes → 409; os dois com login → 409.

### Empresas e parceiros (`company-router.ts`, `usecase/company-usecases.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/companies` | lista (search, type, isPartner) | `READ_USER` |
| `GET` | `/admin/companies/titles` | títulos já usados nos vínculos | `READ_USER` |
| `GET` | `/admin/companies/:id` | detalhe com membros e propriedades | `READ_USER` |
| `POST` | `/admin/companies` | criar (aceita `tradeName` e `address` da sede) | `CREATE_USER` |
| `PATCH` | `/admin/companies/:id` | editar dados, parceria, `primaryPropertyId`; `address` null/vazio remove | `UPDATE_USER` |
| `DELETE` | `/admin/companies/:id` | soft | `DELETE_USER` |
| `POST` · `PATCH` · `DELETE` | `/admin/companies/:id/members[/:memberId]` | vínculo pessoa × empresa `{ userDataId, title }` (repetido → 409) | `UPDATE_USER` |
| `POST` · `PATCH` · `DELETE` | `/admin/companies/:id/properties[/:propertyId]` | propriedades da empresa | `UPDATE_USER` |
| `POST` | `/admin/companies/:id/partner-logo` | logo de parceiro (multipart) | `UPDATE_USER` |
| `GET` | `/partners` | empresas parceiras ativas, na ordem | Pública |
| `PATCH` | `/admin/partners/reorder` | `{ order: companyId[] }` | `UPDATE_USER` |

CNPJ é gravado só com dígitos e é único entre as empresas ativas → 409 "Já existe uma empresa ativa com este CNPJ.". `Property` tem exatamente um dono, pessoa **ou** empresa (CHECK `Property_single_owner`).

### Administradores e convites
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/users/admins` | lista (search, rulesId) | `READ_USER_ADMIN` |
| `POST` | `/admin/users` | `CreateUserAdminUseCase`: `{ username, password, userDataId, userRole }` → 201 | `CREATE_USER_ADMIN` |
| `PATCH` | `/admin/users/:id` | `UpdateUserAdminUseCase`: `{ username?, password?, rulesId? }` | `UPDATE_USER_ADMIN` |
| `DELETE` | `/admin/users/:id` | `DeleteUserAdminUseCase` → 204 | `DELETE_USER_ADMIN` |
| `POST` | `/admin/invites` | `{ userDataId, rulesId }` → 201 `{ token, expiresAt }` (7 dias) | `CREATE_USER_ADMIN` |
| `GET` | `/admin/invites` | pendentes (sem uso, inclusive vencidos) → `[{ id, userName, ruleName, expiresAt, createdAt, expired }]`; nunca mostra o token | `READ_USER_ADMIN` |
| `DELETE` | `/admin/invites/:id` | revogar (apaga) → 204; inexistente → 404 | `CREATE_USER_ADMIN` |
| `GET` | `/invites/:token` | `{ userName, ruleName }`; inválido, vencido ou usado → 404 "Convite inválido, expirado ou já utilizado." | Pública |
| `POST` | `/invites/:token/accept` | `{ username, password }` → `{ message: 'ok' }` (não loga; a pessoa entra depois) | Pública |

**Cadastro de admin:**
- Senha com 8+ caracteres → 400 "A senha deve ter ao menos 8 caracteres.".
- Usuário não vazio, gravado sem os espaços das pontas → 400 "Informe o usuário.".
- Usuário de outro admin ativo → 409 "Username already exists". A pessoa já ser admin ativa → 409 "This user already has an admin account", inclusive quando a conta dela é criada ao mesmo tempo por outra requisição (o P2002 do índice `UserAdmin_userDataId_key` não é mais confundido com o do usuário).
- Admin excluído da mesma pessoa é **reativado** na mesma linha.
- Regra mais forte que a de quem pede → 403.

**Edição:** recusa (403) mexer em admin mais forte que quem pede, e dar a ele regra mais forte.

**Exclusão:** passa por `checkAdminRemoval`.

**Convite:**
- 32 bytes base64url, uso único: o consumo é atômico e só pega convite não usado.
- O aceite cria (ou reativa) o `UserAdmin`, exige usuário com 3+ caracteres e senha com 8+, e publica `INVITE_ACCEPTED`.
- Fica fora da auditoria.
- Convidar com regra mais forte → 403. Pessoa que já é admin ativa → 409.

### Regras
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/rules` | lista paginada | `READ_RULE` |
| `POST` | `/rules` | `{ name, permissions[] (1+), description? }`; permissão além das de quem pede → 403 | `CREATE_RULE` |
| `PATCH` | `/rules/:ruleId` | editar; regra mais forte que a de quem pede, ou permissão além das dele → 403 | `UPDATE_RULE` |
| `DELETE` | `/rules/:ruleId` | apaga de verdade → 204 | `DELETE_RULE` |

**Excluir regra:**
- Admin ativo usando a regra → 409 "Regra em uso por um ou mais administradores — não pode ser removida.".
- Só admin excluído usando → 409 genérico da FK ("Registro em uso…").
- Não confere se a regra é mais forte que a de quem pede.

### Contatos públicos ("Nossa equipe") (`public-contact-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/contacts` | `[{ publicTitle, userData: { name, email, phone, avatar } }]`, na ordem | Pública |
| `GET` | `/admin/public-contacts` | lista | `READ_USER` |
| `POST` | `/admin/public-contacts` | `{ userDataId, title }`; entra no fim; pessoa inexistente → 404, repetida → 409 | `UPDATE_USER` |
| `PATCH` | `/admin/public-contacts/reorder` | `{ order: id[] }` com todos os ids | `UPDATE_USER` |
| `PATCH` · `DELETE` | `/admin/public-contacts/:id` | editar cargo · remover | `UPDATE_USER` |

### Diretoria (`board-router.ts`, decisão 009)
A diretoria atual na página "Sobre nós" do site, configurada no painel (Configurações › Diretoria). Uma **gestão** (`BoardTerm`) é um mandato; um **membro** (`BoardMember`) é uma pessoa do cadastro numa gestão, com grupo, cargo, titular ou suplente, foto e ordem. As permissões são as de usuários, como em "Contatos públicos": nenhuma permissão nova.

| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/board` | a gestão atual para o site (abaixo); sem gestão atual → `{ term: null, groups: [] }`, sempre 200. Só o limite global (não recebe nem devolve CPF) | Pública |
| `GET` | `/admin/board-terms` | todas as gestões não excluídas, do início mais recente para o mais antigo (no empate, a criada por último primeiro), cada uma com os membros; sem paginação | `READ_USER` |
| `POST` | `/admin/board-terms` | `{ name, startDate, endDate, isPublished? }` → 201 com a gestão (`members: []`); `isPublished` ausente = `false` (rascunho) | `UPDATE_USER` |
| `PATCH` | `/admin/board-terms/:id` | `{ name?, startDate?, endDate?, isPublished? }` → 200 com a gestão; muda só o que vier; corpo vazio → 200 sem mudança | `UPDATE_USER` |
| `DELETE` | `/admin/board-terms/:id` | soft, leva os membros → 204 | `DELETE_USER` |
| `POST` | `/admin/board-terms/:id/members` | `{ userDataId, section, position?, isSubstitute?, showPhoto? }` → 201 com o membro; entra no fim da ordem | `UPDATE_USER` |
| `PATCH` | `/admin/board-terms/:id/members/reorder` | `{ order: memberId[] }`, com todos os membros ativos da gestão, uma vez cada → 200 `{ message: 'ok' }` (`order` = a posição na lista). Registrada antes de `/:memberId` | `UPDATE_USER` |
| `PATCH` | `/admin/board-terms/:id/members/:memberId` | `{ section?, position?, isSubstitute?, showPhoto? }` → 200 com o membro; corpo vazio → 200 sem mudança. A pessoa não muda: para trocar, tira e põe de novo. Trocar o grupo leva o membro para o fim da ordem | `UPDATE_USER` |
| `DELETE` | `/admin/board-terms/:id/members/:memberId` | tira da gestão (soft) → 204. O cadastro da pessoa continua | `UPDATE_USER` |

**Grupos** (`section`; lista fixa em `lib/board-sections.ts`, `enum` no Swagger), na ordem em que aparecem no site: `DIRETORIA` "Diretoria executiva", `CONSELHO_FISCAL` "Conselho fiscal", `DELEGADOS` "Delegados representantes". Acrescentar um grupo é uma linha no código, sem migration. Suplente é um campo do membro (`isSubstitute`), não um grupo: o suplente continua no grupo dele. A mesma pessoa pode estar em dois grupos da mesma gestão, mas não duas vezes no mesmo grupo.

**Gestão atual** (`currentTerm` em `lib/board.ts`; é o que o site mostra):
- entre as gestões não excluídas e **publicadas** (`isPublished`) cujo início já chegou (`startDate <= hoje`, o dia de Brasília, `todayWallDay()`), vale a de **início mais recente**; no empate, a criada por último. Nenhuma → o site não mostra a seção.
- **O fim do mandato não tira a gestão do site** (mandato prorrogado). O painel avisa por `mandateEnded`.
- Publicada com início no futuro, a gestão entra no site sozinha no dia. Rascunho nunca aparece. Gestões sobrepostas não dão erro.

**`status`** de cada gestão, calculado com a mesma regra: `CURRENT` (a gestão atual), `UPCOMING` (publicada, início depois de hoje), `PAST` (publicada, já começou, mas foi substituída por uma mais nova que já começou), `DRAFT` (não publicada). **`mandateEnded`** = o fim do mandato é antes de hoje (só informa).

**`GET /board`** (público):

```json
{
  "term": { "name": "Gestão 2024–2027", "startDate": "2024-01-01", "endDate": "2027-12-31" },
  "groups": [
    {
      "section": "DIRETORIA",
      "label": "Diretoria executiva",
      "members": [
        { "name": "JOAO DA SILVA", "position": "Presidente", "isSubstitute": false, "photo": "https://…/avatars/….jpg" },
        { "name": "MARIA SOUZA", "position": null, "isSubstitute": true, "photo": null }
      ]
    }
  ]
}
```

- Grupos na ordem da lista fixa; grupo sem membro não vem. Gestão atual sem nenhum membro → a gestão com `groups: []` (o site esconde a seção).
- Membros de cada grupo: primeiro os titulares, depois os suplentes, cada parte pela `order`.
- `photo` = a foto do cadastro (`UserData.avatar`) só quando o membro tem `showPhoto` **e** a pessoa tem foto; senão `null` (o site mostra as iniciais).
- **Nada mais sai da pessoa:** nem `id`, `userDataId`, CPF, e-mail, telefone, endereço ou nascimento. Cada membro tem exatamente `name`, `position`, `isSubstitute` e `photo` (o schema da resposta lista só esses, e o Fastify corta o resto).
- `startDate`/`endDate` em `AAAA-MM-DD` (data pura, decisão 004).

**A gestão no painel** (resposta de `GET`, `POST` e `PATCH` das gestões):

```json
{
  "id": "…", "name": "Gestão 2024–2027", "startDate": "2024-01-01", "endDate": "2027-12-31",
  "isPublished": true, "status": "CURRENT", "mandateEnded": false,
  "members": [
    { "id": "…", "userDataId": "…", "section": "DIRETORIA", "position": "Presidente",
      "isSubstitute": false, "showPhoto": true, "order": 0,
      "person": { "id": "…", "name": "JOAO DA SILVA", "avatar": "https://…" } }
  ],
  "createdAt": "…", "updatedAt": "…"
}
```

- `members` vem pela `order` (no empate, o mais antigo primeiro), sem os excluídos e sem os de pessoa excluída. O painel agrupa.
- As rotas de membro (`POST` e `PATCH`) respondem o membro sozinho, no formato de um item de `members`.

**Validações** (use case com Zod e `safeParse`; o que o schema do Ajv pega antes responde com a mensagem do Ajv: campo obrigatório ausente → `Informe o campo "name".`, tipo errado):

| Regra | Resposta |
|---|---|
| Obrigatórios: `name`, `startDate` e `endDate` no `POST` da gestão; `userDataId` e `section` no `POST` do membro; `order` no `reorder` | 400 do Ajv (`Informe o campo "startDate".`) |
| Nome da gestão: espaços das pontas tirados e os do meio juntados; de 2 a 80 letras | 400 `Dê um nome à gestão (de 2 a 80 letras).` |
| `startDate`/`endDate` em `AAAA-MM-DD` (dia que existe), ano de 1900 a 2999; gravadas como `T00:00:00.000Z` | 400 `Data inválida: use AAAA-MM-DD, com ano entre 1900 e 2999.` |
| Fim antes do início (também no `PATCH` que muda só uma das duas, comparando com a gravada) | 400 `O fim do mandato precisa ser no mesmo dia do início ou depois.` |
| Fim depois de 10 anos do início (o mesmo dia 10 anos depois ainda vale) | 400 `O mandato passa de 10 anos. Confira as datas.` |
| `section` fora da lista | 400 do Ajv `Valor não aceito em "section".` |
| Cargo (`position`): espaços das pontas tirados e os do meio juntados; `""` ou só espaços → `null`; até 80 letras | 400 `O cargo pode ter até 80 letras.` |
| Mais de 80 membros ativos na gestão (ao pôr) | 400 `A gestão aceita até 80 membros.` |
| `order` sem todos os membros ativos da gestão, com repetido ou com id de fora | 400 `A ordem precisa conter todos os membros da gestão, uma vez cada.` |
| Gestão inexistente ou excluída (em todas as rotas com `:id`) | 404 `Gestão não encontrada.` |
| Membro inexistente, excluído, de pessoa excluída ou de outra gestão | 404 `Membro não encontrado.` |
| Pessoa inexistente ou excluída | 404 `Invalid userDataId: user not found` |
| Pessoa já está neste grupo da gestão (ao pôr, ou ao trocar o grupo) | 409 `Esta pessoa já está neste grupo da gestão.` Dois pedidos ao mesmo tempo: o índice parcial `BoardMember_term_section_person_active_key` segura, e a resposta é a mesma |

401 sem token e 403 sem a permissão, como em toda rota (excluir a gestão com só `UPDATE_USER` → 403).

**Exclusão e junção** (item 1 da decisão): excluir a gestão marca como excluídos os membros dela, na mesma transação. Excluir a pessoa marca como excluídos os membros dela em todas as gestões. Juntar cadastros passa os membros do removido para o que fica; se o que fica já está no mesmo grupo da mesma gestão, o do removido é marcado como excluído (a resposta do `merge` não muda).

**Auditoria:** entidade "Diretoria" (`gestão da diretoria`, feminino).
- Gestão: `Criou a gestão da diretoria "Gestão 2024–2027"`, `Editou a gestão da diretoria "…"` (o nome de depois), `Excluiu a gestão da diretoria "…"`. Alvo = o nome da gestão.
- Membros: `Adicionou "JOAO DA SILVA — Presidente (Gestão 2024–2027)" à diretoria`, `Editou "…" na diretoria`, `Tirou "…" da diretoria`, `Reordenou a diretoria "Gestão 2024–2027"`. Alvo do membro = `<PESSOA> — <cargo, ou "Suplente", ou "Sem cargo"> (<gestão>)`, com o cargo de depois na edição.
- `changes` da gestão (`PATCH`/`DELETE`): `name`, `startDate`, `endDate` (`AAAA-MM-DD`), `isPublished` e `members` ("Membros": uma linha por membro ativo, na ordem do site, `Diretoria executiva: Presidente JOAO DA SILVA`, juntas por ", " e cortadas em 300 caracteres). Na exclusão, mostra quem estava na gestão.
- `changes` do membro (`PATCH`/`DELETE`): `section` (o rótulo do grupo), `position`, `isSubstitute`, `showPhoto`, `order`, `person` (nome) e `term` (nome da gestão).

### Mensagens do formulário de contato
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `POST` | `/contacts/message` | `{ name, email, phone?, subject?, message }` → 201; publica `CONTACT_MESSAGE`; 10/min por IP | Pública |
| `GET` | `/admin/contacts/messages` | paginada (read, search) | `READ_CONTACT` |
| `PATCH` | `/admin/contacts/messages/:messageId` | marca como lida | `UPDATE_CONTACT` |
| `PATCH` | `/admin/contacts/messages/:messageId/unread` | marca como não lida (rota própria para a auditoria saber qual foi) | `UPDATE_CONTACT` |
| `DELETE` | `/admin/contacts/messages/:messageId` | excluir | `UPDATE_CONTACT` |

### Configurações do site (`site-settings-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/site-settings` | todas as chaves (ausente = `''`) | Pública |
| `GET` · `PATCH` | `/admin/site-settings` | ler · gravar só o que veio (valida URLs, e-mail, UF) | `READ_BANNER` · `UPDATE_BANNER` |

Chaves: `social.*`, `org.*` (telefone, e-mail, endereço, horário, busca do mapa), `about.text`, `quotes.source` e `audit.retentionDays`.

### Unimed (`unimed-router.ts`)
Beneficiário 1:1 com a pessoa; aqui ficam só os campos do plano.

| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/unimed` | paginada; `search`; `userDataId` = os cadastros da pessoa **e** aqueles em que ela é titular | `READ_USER` |
| `GET` | `/admin/unimed/:id` | detalhe | `READ_USER` |
| `POST` | `/admin/unimed` | criar; segundo cadastro ativo da mesma pessoa → 409 | `CREATE_USER` |
| `PATCH` | `/admin/unimed/:id` | editar | `UPDATE_USER` |
| `DELETE` | `/admin/unimed/:id` | soft | `DELETE_USER` |

- **Listas fixas** (`lib/unimed-options.ts`):
  - `tipoMovimento`: INCLUSAO DE TITULAR/DEPENDENTE, EXCLUSAO DE TITULAR/DEPENDENTE, ALTERACAO CADASTRAL, REATIVACAO.
  - `grauDependencia`: TITULAR, CONJUGE, FILHO(A), ENTEADO(A), PAI/MAE, OUTRO.
  - Fora da lista → 400, **menos** quando é o valor que já estava gravado no registro (legado). `plano` e `tipoDependente` são texto livre.
- **CNS:** gravado só com dígitos, 15 dígitos, com a mesma folga para o valor antigo.
- **Filtro inválido:** `userDataId` que não é UUID → 400 "Parâmetro inválido: userDataId".

### Convênios (`convenio-router.ts`, `usecase/convenio-usecases.ts`)
Páginas públicas de convênio (ex.: Unimed: tabela de preços, documentos, destaques).

| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/convenios` | menu: ativos `[{ id, slug, name, subtitle, logoUrl, order }]`, por `order` e nome | Pública |
| `GET` | `/convenios/:slug` | convênio completo; inexistente **ou inativo** → 404 "Convênio não encontrado" | Pública |
| `GET` | `/admin/convenios` · `/admin/convenios/:id` | todos (inclusive inativos) · um | `READ_CONVENIO` |
| `POST` | `/admin/convenios` | criar → 201 | `CREATE_CONVENIO` |
| `PATCH` | `/admin/convenios/:id` | editar (tudo opcional; `logoUrl: null` remove o logo) | `UPDATE_CONVENIO` |
| `DELETE` | `/admin/convenios/:id` | apaga de verdade → 204 (não há soft-delete) | `DELETE_CONVENIO` |
| `POST` | `/admin/convenios/:id/logo` | multipart → `{ logoUrl }`; sharp → PNG até 480×240 | `UPDATE_CONVENIO` |

- **Objeto:** `id, slug, name, title, subtitle, intro, logoUrl, priceLabelHeader, priceValueHeader, priceRows, priceNote, documentsTitle, documents, highlightsTitle, highlights, aboutTitle, aboutText, isActive, order, createdAt, updatedAt`.
- **Obrigatórios na criação:** `slug`, `name` (1–60) e `title` (1–120).
- **`slug`:** minúsculas, números e hífens (`^[a-z0-9]+(?:-[a-z0-9]+)*$`), até 60 caracteres, único. Repetido → 409 "Já existe um convênio com este endereço de página.".
- **`priceRows`:** `[{ label (1–60), priceCents (0–100.000.000) }]`, no máximo 60 linhas.
- **`documents` e `highlights`:** `string[]` de itens com 1 a 160 caracteres, no máximo 40.
- **Textos opcionais:** `""` vira null.

### Documentos do site (`public-document-router.ts`, decisão 012, parte A)
Os PDFs públicos da página `/documentos` do site (convenções trabalhistas, estatuto, demarcação de terras e o folder institucional), cadastrados no painel em "Documentos do site". O PDF fica **no banco** (`PublicDocumentFile.data`, tabela à parte do documento), então entra no backup, e rascunho ou documento excluído dão 404 de verdade. As permissões são as de banner: nenhuma permissão nova.

| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/public-documents` | os publicados, por categoria, sem o conteúdo (abaixo); nada publicado → `{ groups: [] }`, sempre 200 | Pública |
| `GET` | `/public-documents/:id/file` | o PDF publicado (cabeçalhos abaixo); 60/min por IP | Pública |
| `GET` | `/admin/public-documents` | todos os não excluídos (com os rascunhos), sem o conteúdo, na ordem do site; sem paginação (no máximo 200) | `READ_BANNER` |
| `GET` | `/admin/public-documents/:id/file` | o PDF para conferir, mesmo em rascunho; `Cache-Control: no-store` | `READ_BANNER` |
| `POST` | `/admin/public-documents` | JSON `{ category, title, description?, validFrom?, validUntil?, registrationNumber?, protocolDate?, isPublished? }` → 201 com o documento, ainda sem PDF (`status: NO_FILE`); `isPublished` ausente = `false` | `CREATE_BANNER` |
| `POST` | `/admin/public-documents/:id/file` | multipart, campo `file`: envia ou troca o PDF → 200 com o documento | `CREATE_BANNER` **ou** `UPDATE_BANNER` (basta uma, SR-200); **trocar** um PDF que já existe pede `UPDATE_BANNER` |
| `PATCH` | `/admin/public-documents/:id` | os mesmos campos, todos opcionais; `null` limpa os opcionais (descrição, datas e nº de registro); corpo vazio → 200 sem mudança | `UPDATE_BANNER` |
| `DELETE` | `/admin/public-documents/:id` | soft → 204 (o PDF fica no banco); nada barra a exclusão | `DELETE_BANNER` |

- **O PDF vai numa segunda chamada**, como o logo do convênio e as fotos da galeria: o diálogo do painel cria o documento e depois envia o arquivo. Se o envio falhar, o documento fica sem PDF (`NO_FILE`). Por isso o envio aceita `CREATE_BANNER` além de `UPDATE_BANNER` (SR-200): quem só cria envia o **primeiro** PDF. Trocar o PDF de um documento que já tem arquivo, publicado ou não, pede `UPDATE_BANNER` → senão 403 `Trocar o PDF exige a permissão de editar banners.`, sem gravar. A conferência roda antes de ler o arquivo e de novo dentro da trava do envio (`saveFile`): dois primeiros envios ao mesmo tempo, de quem só tem `CREATE_BANNER`, gravam um e o outro leva o 403. Publicar e editar continuam pedindo `UPDATE_BANNER`.
- **Trocar o PDF regrava a linha** de `PublicDocumentFile`: o PDF antigo não fica guardado (é documento público, com o original fora do sistema). A troca aparece na Auditoria.
- **Ordem** (site e painel): as categorias na ordem da lista fixa; dentro da categoria, `validFrom` do mais novo para o mais antigo (sem data por último), depois o título, depois o mais antigo cadastrado. Não há rota de ordenar.

**Categorias** (`category`; lista fixa em `lib/document-categories.ts`, `enum` no Swagger), na ordem do site: `CONVENCOES` "Convenções trabalhistas", `ESTATUTO` "Estatuto", `DEMARCACAO` "Demarcação de terras", `INSTITUCIONAL` "Institucional". Acrescentar uma categoria é uma linha no código, sem migration (a eleição da decisão 011 vai acrescentar `EDITAIS`). A API aceita todos os campos opcionais em qualquer categoria; é o painel que mostra a vigência, o nº de registro e o protocolo só nas convenções.

**`GET /public-documents`** (público):

```json
{ "groups": [ { "category": "CONVENCOES", "label": "Convenções trabalhistas", "documents": [
  { "id": "…", "title": "Convenção coletiva 2026/2027", "description": null,
    "validFrom": "2026-05-01", "validUntil": "2027-04-30", "isCurrent": true,
    "registrationNumber": "MR002811/2025", "protocolDate": "2025-06-10",
    "file": { "name": "convencao-coletiva-2026-2027.pdf", "size": 1234567,
              "url": "/public-documents/…/file?v=3f2a9c1b7e04" } } ] } ] }
```

- Grupos na ordem da lista fixa; grupo sem documento publicado não vem. Documento publicado sempre tem PDF (publicar sem PDF é recusado).
- Datas em `AAAA-MM-DD` (data pura, decisão 004), ou `null`.
- `isCurrent` = tem as duas datas e hoje (`todayWallDay()`, o dia de Brasília) está entre elas, contando o primeiro e o último dia.
- `file.name` = o título sem acento, em minúsculas, com o que não é letra nem número trocado por hífen, até 80 caracteres, mais `.pdf` ("Convenção coletiva 2026/2027" → `convencao-coletiva-2026-2027.pdf`; título sem letra nem número → `documento.pdf`). **O nome original do arquivo não sai**: pode trazer dado pessoal.
- `file.url` é o caminho na API (o site põe o prefixo da API, `/api`). `v` = os 12 primeiros caracteres do SHA-256 do PDF: o link muda quando o arquivo é trocado.
- **Nada mais sai.** Cada documento tem exatamente `id`, `title`, `description`, `validFrom`, `validUntil`, `isCurrent`, `registrationNumber`, `protocolDate` e `file` (`name`, `size`, `url`): nem quem enviou, nem o nome original, nem o SHA-256 inteiro, nem as datas de cadastro. O schema da resposta lista só esses.

**`GET /public-documents/:id/file`** (público):
- **200:** o PDF, com `Content-Type: application/pdf`, `Content-Disposition: inline; filename="<file.name>"`, `Cache-Control: public, max-age=3600`, `ETag: "<sha256>"` (o SHA-256 inteiro, em hexadecimal, entre aspas) e `X-Content-Type-Options: nosniff`.
- **304:** `If-None-Match` com a ETag (sozinha, numa lista separada por vírgula, com ou sem `W/`, ou `*`) → 304 sem corpo, com `ETag` e `Cache-Control`. O PDF nem é lido do banco.
- **404** `Documento não encontrado.`: rascunho, excluído, sem PDF ou inexistente.
- **429** `Muitos downloads seguidos. Aguarde um minuto e tente de novo.`: mais de 60 por minuto do mesmo IP (o 304 também conta).
- O `?v=` é ignorado: só serve para mudar o link.
- `inline` abre o leitor de PDF do navegador; o botão "Baixar" do site usa `<a download>`.

**`GET /admin/public-documents/:id/file`** (painel): os mesmos cabeçalhos do 200, mas com `Cache-Control: no-store` e sem ETag nem 304. Documento inexistente ou excluído → 404 `Documento não encontrado.`; sem PDF → 404 `O documento ainda não tem PDF.`. Ver o PDF não grava linha na Auditoria.

**O documento no painel** (resposta da lista, do `POST`, do `PATCH` e do envio do PDF):

```json
{
  "id": "…", "category": "CONVENCOES", "title": "Convenção coletiva 2026/2027", "description": null,
  "validFrom": "2026-05-01", "validUntil": "2027-04-30", "registrationNumber": "MR002811/2025",
  "protocolDate": "2025-06-10", "isPublished": true,
  "status": "PUBLISHED", "isCurrent": true, "validityEnded": false,
  "file": { "originalName": "CCT 2026-2027 assinada.pdf", "size": 1234567, "uploadedAt": "…" },
  "createdById": "…", "updatedById": null, "createdAt": "…", "updatedAt": "…"
}
```

- `status`: `PUBLISHED` (no site), `DRAFT` (rascunho com PDF) ou `NO_FILE` (rascunho ainda sem PDF).
- `isCurrent` como no site; `validityEnded` = o fim da vigência é antes de hoje (só informa).
- `file` = `null` enquanto não há PDF. `createdById`/`updatedById` = o `UserAdmin.id` de quem criou e de quem mudou por último (null enquanto ninguém mudou).

**Validações** (use case com Zod e `safeParse`; o PDF em `lib/pdf-upload.ts`, `validatePdfUpload`; o que o Ajv pega antes responde com a mensagem dele):

| Regra | Resposta |
|---|---|
| Obrigatórios no `POST`: `category` e `title` | 400 do Ajv (`Informe o campo "title".`) |
| `category` fora da lista | 400 do Ajv `Valor não aceito em "category".` |
| Título: pontas aparadas e espaços do meio juntados; de 3 a 150 letras | 400 `Dê um título ao documento (de 3 a 150 letras).` |
| Descrição: pontas aparadas; `""` vira null; até 300 letras | 400 `A descrição pode ter até 300 letras.` |
| Nº de registro: pontas aparadas; `""` vira null; até 40 letras, texto livre ("não possui" fica vazio) | 400 `O nº de registro pode ter até 40 letras.` |
| `validFrom`, `validUntil` e `protocolDate` em `AAAA-MM-DD` (dia que existe), ano de 1900 a 2999, gravadas como `T00:00:00.000Z` | 400 `Data inválida: use AAAA-MM-DD, com ano entre 1900 e 2999.` |
| Fim da vigência antes do início (também no `PATCH` que muda só uma, comparando com a gravada; CHECK `PublicDocument_validity` no banco) | 400 `O fim da vigência precisa ser no mesmo dia do início ou depois.` |
| Publicar sem PDF (`isPublished: true` no `POST`, ou no `PATCH` de um documento sem PDF) | 400 `Envie o PDF antes de publicar o documento.` |
| Mais de 200 documentos não excluídos (ao criar) | 400 `O site aceita até 200 documentos.` |
| Envio sem arquivo | 400 `Nenhum arquivo enviado.` |
| Arquivo vazio | 400 `Arquivo vazio.` |
| Mais de 10 MB (acima de 15 MB o próprio envio já barra, com 413) | 400 `O PDF pode ter até 10 MB. Reduza o arquivo e envie de novo.` |
| `%PDF-` fora do primeiro 1 KB. O tipo declarado e a extensão não valem: quem decide é a assinatura | 400 `O arquivo não é um PDF. Envie o documento em PDF.` |
| Sem `%%EOF` nos últimos 2 KB (arquivo cortado) | 400 `O PDF parece incompleto. Baixe o arquivo de novo e envie outra vez.` |
| A soma dos PDFs dos documentos não excluídos passaria de 200 MB (sem contar o PDF que está sendo trocado; dois envios ao mesmo tempo passam um de cada vez, com a trava `pg_advisory_xact_lock`) | 409 `O espaço dos documentos do site acabou (200 MB). Exclua um documento antigo ou reduza o PDF.` |
| Trocar o PDF de um documento que já tem PDF, sem `UPDATE_BANNER` (só com `CREATE_BANNER`) | 403 `Trocar o PDF exige a permissão de editar banners.` (vem antes das conferências do arquivo; o arquivo nem é lido) |
| Documento inexistente ou excluído (todas as rotas com `:id`) | 404 `Documento não encontrado.` (no envio do PDF, antes de ler o arquivo) |

401 sem token e 403 sem a permissão, como em toda rota.

**Auditoria:** entidade "Documento do site" (`documento do site`, masculino).
- `Criou o documento do site "Convenção coletiva 2026/2027"`, `Editou o documento do site "…"` (o título de depois), `Excluiu o documento do site "…"`. Alvo = o título.
- Envio do PDF: `Enviou o PDF do documento do site "…"`, ou `Trocou o PDF do documento do site "…"` quando já havia um (a frase sai do `changes` da linha).
- `changes` (no `PATCH`, no `DELETE` e no envio do PDF): `category` (o rótulo), `title`, `description`, `validFrom`, `validUntil`, `registrationNumber`, `protocolDate` (`AAAA-MM-DD`), `isPublished` e `file` (`"CCT 2026.pdf · 1,2 MB · 3f2a9c1b"`: o nome original, o tamanho e os 8 primeiros caracteres do SHA-256). Os bytes nunca entram. Rótulos na planilha: Categoria, Título, Descrição, Início da vigência, Fim da vigência, Nº de registro, Data de protocolo, No site e Arquivo (o painel tem a mesma lista).
- O download público e o "Ver PDF" do painel não gravam linha (são leitura).

Testes: `lib/__tests__/public-documents_test.ts`, `usecase/__tests__/public-document-usecases_test.ts` e `e2e/public-documents.e2e_test.ts`.

### Instrutores
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `POST` · `PATCH` · `DELETE` | `/admin/users/:id/instructor` | tornar instrutor (upsert, revive) · editar bio/redes · deixar de ser (soft) | `UPDATE_USER` |
| `GET` | `/admin/instructors` | instrutores ativos | `READ_USER` |
| `POST` | `/admin/courses/:courseId/instructors` | escalar no curso `{ instructorUserDataId, title?, category? }`; repetido → 409 | `UPDATE_COURSE` |
| `DELETE` | `/admin/courses/:courseId/instructors/:assignmentId` | tirar do curso | `UPDATE_COURSE` |

### Cursos (`course-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/courses?page&limit[&ended]` | `ListCoursesUseCase`, só `PUBLIC` (ordem abaixo) | Pública |
| `GET` | `/courses/:courseId` | detalhe de **qualquer** status (página aberta pelo link) | Pública |
| `POST` | `/courses` | `CreateCourseUseCase` (+ cópia ao duplicar) → 201 `{ id, coverCopied?, instructorsCopied? }` | `CREATE_COURSE` (+ `UPDATE_COURSE` para copiar capa/instrutores) |
| `PATCH` | `/courses/:courseId` | `UpdateCourseUseCase` | `UPDATE_COURSE` |
| `DELETE` | `/courses/:courseId` | soft (leva fotos, inscrições e os horários da programação) | `DELETE_COURSE` |
| `POST` | `/courses/:courseId/banner` | capa (multipart) → `{ url, thumbUrl }` | `UPDATE_COURSE` |
| `POST` · `DELETE` | `/courses/:courseId/gallery[/:photoId]` | foto da galeria do curso | `UPDATE_COURSE` |
| `GET` | `/admin/courses` | paginada (status, search, year, `view`), formato de card | `READ_COURSE` |
| `GET` | `/admin/courses/years` | `number[]`: anos de início com curso, do mais recente | `READ_COURSE` |
| `GET` | `/admin/courses/:courseId` | detalhe do painel | `READ_COURSE` |
| `GET` | `/admin/external-places?search&limit` | sugestões de local externo do formulário (abaixo) → `[{ id, name, description, courseCount, lastUsedAt }]` | `READ_COURSE` |

**`GET /courses`** (contrato de out/2026):
- **Grupos:** primeiro os cursos que **não terminaram** (em andamento e próximos), do início mais cedo para o mais tarde. Depois os **terminados**, do mais recente para o mais antigo.
- **"Terminou"** = o dia do fim já passou em Brasília; no último dia, ainda não terminou. É a mesma regra da inscrição.
- **Paginação:** atravessa os dois grupos, e `total` conta os dois.
- **`ended`:** `include` (padrão) traz os terminados no fim; `exclude` tira os terminados da lista e do `total`. Outro valor → 400.
- **Status:** `PRIVATE` não aparece, mas a página abre e aceita inscrição pelo link. `IN_PROGRESS`, `COMPLETED` e `UNPUBLISHED` também ficam fora da lista.

**Programação, sala principal e vagas (decisão 008, SR-162, SR-163 e SR-167):**
- **O curso é a lista de horários** (`CourseSession`): cada um num dia (no máximo até a meia-noite seguinte), numa sala do Sindicato (`roomId`) **ou** num local externo (`externalPlace`, tabela `ExternalPlace`). É o que ocupa a sala: conflito, agenda e exclusão de sala leem os horários, não o bloco.
- **O bloco é derivado** na mesma transação: `course.startTime` = o menor início, `endTime` = o maior término e `roomId` = a **sala principal**, a do primeiro horário em sala (null = nenhum horário em sala). Quem lê o bloco (lista do site, abas, inscrição, painel, exportação) continua igual.
- **Corpo do `POST`/`PATCH /courses`:** `schedule?: [{ id?, startTime, endTime, roomId? | externalPlace?: { name, description? } }]` e `seats?: number | null`.
  - **POST:** com `schedule`, `roomId`/`startTime`/`endTime` do corpo são ignorados, e `workloadHours` ausente vira a soma dos horários, arredondada. Sem `schedule`, vale o corpo antigo (os três obrigatórios), convertido em horários pela regra da conversão (`entriesFromBlock`, a mesma da migration: um por dia; término com hora menor ou igual à do início vira o bloco contínuo cortado na meia-noite); `workloadHours` ausente segue 0. Nenhum dos dois → 400 "Informe a programação do curso.".
  - **PATCH:** `schedule` é a lista inteira: horário com `id` do curso é atualizado, sem `id` é criado, e o horário ativo que não veio é marcado como excluído. Sem `schedule`, a programação não muda. `workloadHours` nunca é recalculado na edição.
  - **Corpo antigo no PATCH** (compatibilidade, item 6.2: o front de antes da ida 2 manda `startTime`/`endTime` sempre e `roomId` quando acha a sala): os três iguais aos do curso (comparando o instante; `roomId` ausente = igual) → a programação não muda. Algum diferente num curso `DAILY` ou `CONTINUOUS` → a programação é refeita pelo bloco novo, e o horário idêntico (início, término e sala) a um que já existe fica como está. Num curso `BY_DAY`, ou sem sala principal → 409 "Este curso tem programação por dia. Recarregue a página (Ctrl+F5) para editar a programação.", sem gravar. Nesse caminho seguem as mensagens antigas: sala nova inexistente → 404 "Room not found"; término ≤ início → 400 "O término do curso precisa ser depois do início." (só quando o bloco mudou: um curso antigo com datas trocadas continua editável no resto).
- **Validações** (400, nesta ordem; `lib/course-schedule.ts`, `planSchedule`): "Adicione pelo menos um horário na programação."; "A programação aceita até 500 horários." (só quando a lista enviada tem mais horários que os ativos do curso); "Horário inválido: use data e hora no formato AAAA-MM-DDTHH:MM:00.000Z (hora de Brasília)."; "No dia 05/10, o horário que começa às 14:00 precisa terminar depois do início."; "No dia 05/10, o horário das 19:00 passa da meia-noite: divida em dois, um em cada dia."; "No dia 05/10, das 08:00 às 12:00: escolha uma sala do Sindicato ou um local externo."; "… a sala escolhida não existe ou foi excluída." (só no horário novo ou mudado); "Dê um nome ao local externo (de 2 a 120 letras)."; "A descrição do local externo passa de 2.000 letras."; `O local externo "X" aparece com duas descrições diferentes. Deixe uma só.`; "Dois horários se sobrepõem no dia 05/10: 08:00–12:00 e 11:00–13:00." (horários do mesmo curso, mesmo em lugares diferentes; encostar pode); "Um dos horários não pertence a este curso. Recarregue a página e tente de novo."; "A programação passa de um ano. Confira as datas." (mais de 366 dias contando o primeiro e o último, `spanDays`, e só quando o período fica maior que o gravado); depois as vagas e o conflito (abaixo). Os dois limites só barram o que cresce (SR-167): um curso já gravado acima deles (convertido de um bloco longo) continua editável, até só o nome, enquanto não aumentar.
- **Local externo:** procurado pelo nome sem acento nem maiúscula (`nameSearch`), e criado quando não existe (o nome é gravado com os espaços juntados; dois pedidos criando o mesmo nome: o segundo leva o P2002 de `ExternalPlace_nameSearch_active_key` e procura de novo). A procura e a criação ficam **fora** da transação (um P2002 lá dentro abortaria a gravação): se a gravação falhar depois (conflito), o lugar fica criado sem horário e não aparece nas sugestões. Descrição com texto substitui a do lugar (vale para todos os cursos no lugar); vazia ou ausente não apaga. Local externo **não** confere conflito.
- **Conflito** (decisão 008, item 5; `usecase/room-availability.ts`): cada horário **em sala** novo ou mudado é conferido contra as reservas da sala e os horários em sala dos **outros** cursos não excluídos (de qualquer status). Horário que não mudou (mesmo `id` com início, término e lugar iguais; no corpo antigo, igual a um horário ativo) não é conferido de novo: um conflito antigo não trava a edição. `saveWithSchedule` (`course-adapter.ts`) trava, sempre nesta ordem, a linha do curso (no PATCH), cada sala conferida em ordem crescente de id (`lockRoom`, a trava das reservas) e as vagas; lê os ocupantes de cada sala no intervalo dos seus horários, confere, e só então grava o curso, os horários e as descrições dos lugares. A transação tem `timeout` de 15 s e `maxWait` de 5 s (um curso convertido de 60 dias com o "Começa em" mudado faz uns 60 `UPDATE`s).
  - **Duas gravações do mesmo curso** (SR-167; duas abas): a trava do curso é `lockCourse`, `SELECT "isDeleted" FROM "course" WHERE id = … FOR NO KEY UPDATE` (NO KEY para a inscrição, que só referencia o curso com `FOR KEY SHARE`, não esperar por ela). Depois dela: curso excluído → 404; e, no PATCH que grava a programação, os horários ativos são comparados com os que o plano leu fora da transação (`expectedSessions`: id, início, término, sala e lugar; `sameSessions` em `lib/course-schedule.ts`). Se mudaram → **409** "A programação deste curso foi alterada em outra tela enquanto você editava. Recarregue a página (F5) e confira os horários antes de salvar de novo." (`SCHEDULE_STALE`), sem gravar nada. O POST não confere: o curso nasce na transação, sem horário de antes. O `course.update` da gravação usa `where: { id, isDeleted: false }` (P2025 → 404), e a exclusão do curso grava a linha do curso **antes** das fotos, inscrições e horários, na mesma ordem da gravação, para as duas não se travarem em círculo.
  - Resposta: `POST` 400 / `PATCH` 409 `{ error, conflicts: [{ index, startTime, endTime, roomId, roomName, occupant: { kind: COURSE|EVENT|MEETING, id, title, startTime, endTime } }] }`, um item por (horário, ocupante), na ordem dos horários; `index` é a posição no `schedule` enviado (no corpo antigo, nos horários gerados). `error`: uma frase por **horário**, até três, como "No dia 06/10, das 08:00 às 12:00, a sala AUDITORIO está ocupada: Reunião "Diretoria" (06/10, 10:00–11:00).", separadas por espaço; o horário com dois ou mais ocupantes sai uma vez, com eles juntados por vírgula e "e" ('Reunião "A" (…) e Evento "B" (…)'); e "E mais N horários com conflito." (ou "E mais 1 horário com conflito.") conta os **horários distintos** que sobraram, não os pares (SR-167).
- **Vagas** (item 6.8; coluna `course.seats`): as vagas que valem são `seats ?? capacidade da sala principal` (`courseSeats`, `lib/course-registration-rules.ts`), usadas na inscrição, no detalhe e na agenda (`maxStudents`). No POST, `seats` vazio = a capacidade da sala; no PATCH, `null` volta para a capacidade e ausente não muda. Erros 400: "As vagas precisam ser um número inteiro maior que zero.", "As vagas vão até 10.000.", "Informe o número de vagas: o curso não usa sala do Sindicato." (sem horário em sala e sem `seats`: ao criar, ao tirar o último horário em sala ou ao mandar `seats: null` num curso sem sala) e "O curso já tem 25 inscritos e ficaria com 20 vagas. Aumente as vagas ou escolha outra sala." (as vagas que valem mudam e ficam abaixo das inscrições ativas, contadas com a trava). O PATCH que muda `seats`, ou que muda a sala principal de um curso com `seats` nulo, pega `lockCourseSeats` (a trava das inscrições) antes de contar.
- **Migrations:** `20261209160000_course_sessions` (tabelas), `20261209160100_course_sessions_fill` (ida 1: os horários dos cursos que já existiam, só `INSERT`), `20261209170000_course_sessions_reconcile` (ida 2: exclui os horários de curso excluído e os de curso que não bate com eles, e refaz pelo bloco os de curso ativo com sala sem horário; só na tabela nova) e `20261209170100_course_seats_room_optional` (coluna `seats`, `roomId` passa a aceitar null, CHECKs `course_seats_positive` e `course_seats_or_room`). Testes: `e2e/course-sessions-migration.e2e_test.ts`, `e2e/course-sessions-reconcile.e2e_test.ts` e `e2e/course-schedule.e2e_test.ts`.
  - **Remediação futura** (decisão 008, consulta 6; SR-167): se a consulta 6 achar curso que não bate com os horários, a migration de remediação **filtra pelos ids dos cursos que a consulta 6 achou** (lista fixa no SQL, `WHERE c.id IN (...)`) e **nunca** usa a regra geral do passo (b) da `course_sessions_reconcile`. Depois da ida 2, a regra "horário em sala ≠ `roomId`" pega todo curso com algum horário fora da sala principal (local externo ou outra sala: os `BY_DAY` de sala e sítio ou de duas salas, que a tela nova grava de propósito), e o passo (b) geral apagaria a programação deles, que o passo (c) refaria como um bloco só, na sala principal.

**Sugestões de local externo** (`GET /admin/external-places?search&limit`, item 6.5): os lugares com pelo menos um horário ativo de curso não excluído, do uso mais recente (`lastUsedAt`, o maior início de horário ativo) para o mais antigo; `courseCount` = cursos nessa condição. `search` compara sem acento nem maiúscula (`"nameSearch" LIKE '%' || immutable_unaccent_lower(termo) || '%'`, com `%` e `_` como letras); vazio = os mais recentes. `limit` de 1 a 20 (padrão 10); fora disso → 400 "O limite vai de 1 a 20.".

**Abas da lista do painel (`GET /admin/courses?view=`, SR-057):**
- Sem `view`, a lista é a de sempre (todos, do início mais cedo ao mais tarde).
- `upcoming` ("Próximos"): o dia do início ainda **não chegou**, o mais próximo primeiro.
- `stored` ("Armazenados"): o dia do início é **hoje ou já passou**, no relógio de Brasília (`startTime < amanhã 00:00` com `todayInBrazil`), o mais recente primeiro. Vale para qualquer status; o concluído vem com `status: COMPLETED`.
- O curso passa de uma aba para a outra sozinho, no dia do início: é só filtro por data na consulta (`viewFilters` em `usecase/list-all-courses.ts`), sem job. Combina com `status`, `search` e `year`; `total` e `totalPages` contam só a visão. Valor desconhecido → 400.
- Nada na gestão do curso olha a data: inscritos, presença, ficha, iniciar e concluir funcionam com o curso armazenado.

**Limpar campos na edição (`PATCH /courses/:id`, SR-019):**
- Campo não mandado não muda. Para limpar, manda `null`.
- `registrationDeadline`, `observations` e `eventNumber` (colunas que aceitam null) ficam **sem valor** (null). Nos dois de texto, `""` e só espaços também limpam. O prazo só aceita `null` (`""` não é data → 400).
- `price`, `workloadHours`, `minStudents`, `preEnrolled` e `waitlist` (colunas NOT NULL com default 0) **voltam a 0** com `null`; `0` grava 0 do mesmo jeito. Negativo → 400.

**Status:**
- O painel cria com `PUBLIC`, `PRIVATE` ou `UNPUBLISHED`.
- Iniciar e concluir têm rotas próprias (em Inscrições).
- Pela edição dá para concluir só a partir de `IN_PROGRESS` e desfazer (`IN_PROGRESS` ↔ `COMPLETED`).

**Capa:**
- Colunas `bannerUrl` (JPEG 1920×1080, `courses/<id>/banner.jpg`) e `bannerThumbUrl` (WebP 640×360); a API as expõe como `coverImage` e `coverImageThumb`.
- Miniatura null em curso antigo → o front usa a capa. Se a miniatura falha, vira null sem impedir a capa.

**Duplicar:**
- `copyCoverFromCourseId` baixa a capa só do próprio storage (`lib/download-image.ts`) e envia de novo.
- `copyInstructorsFromCourseId` + `instructorAssignmentIds` copiam os instrutores.
- Falha na cópia não desfaz o curso. A galeria não é copiada.

**Detalhe** (`/courses/:id` e `/admin/courses/:id`, e cada item de `GET /courses`; o mesmo `mapToFrontend`):
- **Programação** (decisão 008, item 6.3): `schedule: [{ id, startTime, endTime, place: { kind: ROOM|EXTERNAL, id, name, description } }]` (os horários ativos por início, hora de parede em ISO; `description` só no local externo, null na sala; é pública e sai no site), `scheduleKind` (`DAILY`: um horário por dia seguido, mesma hora e mesma sala; `CONTINUOUS`: um emendado no outro na mesma sala; `BY_DAY`: o resto, ou sem sala), `scheduleHours` (a soma, uma casa decimal), `roomId` (a sala principal, ou null), `seats` (a coluna, ou null) e `maxStudents` (as vagas que valem).
- `startTime`/`endTime` são "HH:MM" do primeiro início e do último término; `location` = o nome do lugar quando todos os horários são no mesmo, "Vários locais" quando há mais de um, e, sem horário nenhum, a sala principal.
- `instructors[]` (`id, title, category, name, bio, avatar, linkedin, instagram, facebook`); `instructorName` (o primeiro instrutor) fica por compatibilidade.
- `registrationDeadline` ("AAAA-MM-DD") e `registrationDeadlineTime` ("HH:MM" ou null = o dia inteiro).

### Inscrições (`registration-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `POST` | `/users/lookup-cpf` | `{ cpf, phoneEnd }` → `{ found, name }`, com o nome mascarado ("João D. S.") só quando os dois batem; CPF inválido, sem cadastro ou telefone que não confere → o mesmo `{ found: false, name: null }`; `phoneEnd` sem 4 dígitos → 400; 20/min por IP; limite por CPF (429). Não vai para a auditoria | Pública |
| `POST` | `/courses/:courseId/register-by-cpf` | `{ cpf, phoneEnd }` → 201; **CPF sem cadastro ou telefone que não confere → o mesmo 404** "Não encontramos cadastro com este CPF e telefone." (o site segue para o `register-full`); `phoneEnd` sem 4 dígitos → 400; 10/min; limite por CPF (429) | Pública |
| `POST` | `/courses/:courseId/register-full` | `{ name, phone, cpf, email?, rg?, birthDate?, address? }` → 201; CPF novo: cria a pessoa com o endereço como propriedade principal; CPF com cadastro: só inscreve se `phone` confere (ver abaixo), senão 409 `IdentityNotConfirmedError`; 10/min; limite por CPF (429) | Pública |
| `GET` | `/admin/courses/:courseId/registrations` | inscritos **da mais antiga para a mais nova** (ordem de chegada, `createdAt` com data e hora, desempate por `id`) com `confirmed`, `attended`, `notes` (a observação da equipe, null sem; SR-197), `ficha` (metadados), o apelido (`userData.nickname`, null sem apelido; as etiquetas e os crachás, SR-190), selos (memberStatus, membershipValidUntil, boardPosition, contato público, empresas parceiras). Paginada; `?confirmed=true\|false` filtra (ver Paginação e filtros); canceladas nunca entram | `READ_COURSE` |
| `POST` | `/admin/courses/:courseId/registrations` | inscrição pela equipe `{ userDataId }`, já confirmada; ignora prazo, status e fim; respeita a lotação | `UPDATE_COURSE` |
| `PATCH` | `/admin/registrations/:registrationId/confirm` | `{ confirmed: boolean }` (confirma ou desconfirma) | `UPDATE_COURSE` |
| `PATCH` | `/admin/courses/:courseId/registrations/confirm-all` | confirma as pendentes → `{ confirmed }` | `UPDATE_COURSE` |
| `DELETE` | `/admin/registrations/:registrationId` | cancelar (soft) | `UPDATE_COURSE` |
| `POST` | `/admin/courses/:courseId/start` | status → `IN_PROGRESS` (exige ao menos uma inscrição; não confirmadas não impedem) | `UPDATE_COURSE` |
| `PATCH` | `/admin/courses/:courseId/complete` | `IN_PROGRESS` → `COMPLETED`, sempre à mão; outro status → 409 → `{ id, status }` | `UPDATE_COURSE` |
| `PATCH` | `/admin/registrations/:registrationId/attendance` | `{ attended: true\|false\|null }` → `{ id, attended }` | `UPDATE_COURSE` |
| `PATCH` | `/admin/registrations/:registrationId` | observação da equipe: `{ notes: string \| null }` → 200 `{ id, notes }` (ver "Observação da inscrição") | `UPDATE_COURSE` |
| `PATCH` | `/admin/courses/:courseId/registrations/attendance` | `{ attended: boolean }` nas confirmadas ainda sem marcar → `{ updated }` | `UPDATE_COURSE` |
| `POST` | `/admin/registrations/:registrationId/ficha` | ficha em PDF (multipart, até 15 MB) → 201 `{ filename }`; substitui a anterior | `UPDATE_COURSE` |
| `GET` | `/admin/registrations/:registrationId/ficha` | o PDF, inline; sem ficha → 404 "Ficha não encontrada." | `READ_COURSE` |
| `DELETE` | `/admin/registrations/:registrationId/ficha` | remove → 204 | `UPDATE_COURSE` |

**Regras da inscrição pública** (`lib/course-registration-rules.ts`, as duas rotas), todas → 409:
- `UNPUBLISHED`/`IN_PROGRESS` → `RegistrationsUnavailableError`;
- `COMPLETED` ou o dia do fim já passou (em Brasília; no último dia ainda aceita) → `CourseEndedError`;
- prazo passado → `RegistrationDeadlinePassedError`. Prazo gravado sem hora (00:00) vale até o fim do dia; com hora, fecha quando o relógio de Brasília passa dela;
- lotado → `CourseFullError`;
- já inscrita → `CourseRegistrationAlreadyExistsError` "Esta pessoa já está inscrita neste curso." (a inscrição pela equipe responde "Pessoa já inscrita neste curso").

O site usa a mesma regra (`utils/course-status.ts` no front).

**Pessoa na inscrição** (SR-025, `lib/phone-match.ts`). Filiação a sindicato é dado sensível (LGPD): só o CPF não pode dizer quem tem cadastro nem inscrever outra pessoa.
- A pessoa é achada pelo CPF e **confirmada pelo telefone**, sempre contra os três do cadastro (`phone`, `phone2`, `phone3`), comparando só os dígitos (máscara e DDI 55 não contam).
- **Consulta e `register-by-cpf`:** os 4 últimos dígitos (`phoneEnd`). CPF sem cadastro e telefone que não confere dão a mesma resposta, com a mesma consulta ao banco.
- **`register-full`:** o telefone completo, pelos últimos 8 dígitos (ignora DDD e o nono dígito de cadastro antigo). Não confere, ou o cadastro não tem telefone → 409 genérico; nada é vinculado nem alterado. O cadastro existente nunca é sobrescrito pelo formulário.
- E-mail e telefone iguais aos de outra pessoa, com CPF novo, criam cadastro próprio.
- CPF criado ao mesmo tempo por outro cadastro → 409 "CPF já cadastrado para outra pessoa."; inscrição da mesma pessoa no mesmo curso gravada ao mesmo tempo por um caminho que não passou pela trava de vagas → 409 "Esta pessoa já está inscrita neste curso.". Quem diz qual foi é o índice do P2002 (`UserData_cpf_active_unique` × `courseUserRegistration_courseId_userDataId_active_key`). Dentro da trava, a conferência da inscrição repetida já pega antes do índice.

**Vagas** (`lockCourseSeats` em `registration-adapter.ts`; a lotação é `courseSeats`: `seats` do curso ou a capacidade da sala principal, decisão 008):
- Quem conta e insere trava as vagas do curso (`pg_advisory_xact_lock`) antes de contar, em READ COMMITTED: `createWithCapacity` (que atende o `register-by-cpf` e a inscrição pela equipe) e o `register-full`.
- Inscrições ao mesmo tempo entram uma de cada vez: nunca passa da lotação, e quem chega depois da última vaga ouve 409.
- O `register-full` tenta de novo (até 3 vezes) num conflito de escrita que ainda apareça. `isPrismaSerializationError` reconhece o P2034 e o `DriverAdapterError` `TransactionWriteConflict` do adapter-pg.
- O erro inesperado vai para o `apiErrorHandler` (log + 500 genérico).

**Presença:**
- O painel mostra Presente/Faltou depois que o curso começou.
- Sai na planilha `registrations` (coluna "Presença").
- O sistema não emite certificado; quem emite é a FAEP.

**Observação da inscrição** (SR-197; `usecase/registration-notes.ts`, coluna `courseUserRegistration.notes`):
- Texto livre da equipe sobre a inscrição ("chega às 9h", "precisa de rampa"). Fica **só no painel**: não sai no site, nas exportações nem nos documentos.
- `PATCH /admin/registrations/:registrationId` com `{ notes }`. `notes` é obrigatório (hoje é o único campo da rota): ausente → 400 do Ajv `Informe o campo "notes".`.
- As pontas são aparadas; as quebras de linha e os espaços do meio ficam como digitados. `""`, só espaços ou `null` apagam (grava `null`).
- Até 500 letras, contadas depois de aparar → senão 400 `A observação pode ter até 500 letras.`, sem gravar.
- Inscrição inexistente ou cancelada → 404 `Registration not found`.
- Resposta: `{ id, notes }`, com o texto como foi gravado. A lista de inscrições traz `notes` em cada item.
- **Auditoria:** `Editou a observação da inscrição de "JOAO DA SILVA"` (o alvo é a pessoa inscrita, como na presença; sem alvo, `Editou a observação de uma inscrição`). Em `changes`, o campo é `registrationNotes` ("Observação"), com o antes e o depois; o painel precisa do rótulo em `lib/audit-fields.ts`. O campo é outro, e não `notes`, porque `notes` já é "Observações" nas empresas e no Financeiro. Cancelar a inscrição mostra a observação que ela tinha.

### Salas
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/rooms` | salas ativas (só o painel usa) | `READ_COURSE` |
| `POST` | `/rooms` | `{ name, description, maxCapacity }`; nome da lista fixa (`lib/room-names.ts`: AUDITORIO, COZINHA, SALA DE VIDEO CONFERENCIA, SALA 1, SALA 2, SALA APL), normalizado; repetido entre as ativas → 409 | `CREATE_COURSE` |
| `PATCH` | `/rooms/:roomId` | editar; pode manter nome antigo, trocar exige nome da lista | `UPDATE_COURSE` |
| `DELETE` | `/rooms/:roomId` | soft; curso ou reserva que **ainda não terminou** na sala → 409 | `DELETE_COURSE` |

`maxCapacity` da sala é a lotação dos cursos cuja sala principal é ela e que não têm `seats` (decisão 008). Excluir a sala é barrado (409) por curso que não terminou e a tem como sala principal **ou** num horário ativo da programação (`countFutureCourses`).

### Reservas de sala (`room-booking-router.ts`, `usecase/room-booking-usecases.ts`)
Eventos e reuniões que ocupam as salas, além dos cursos.

| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/events` | eventos publicados que não terminaram (`endTime >= agora`, Brasília), por início, até 50 → `{ id, title, description (= publicDescription), startTime, endTime, roomName }` | Pública |
| `GET` | `/admin/room-bookings?from&to[&roomId][&type][&search]` | reservas que sobrepõem o período | `READ_COURSE` |
| `GET` | `/admin/room-schedule?from&to[&roomId][&includeExternal]` | agenda: horários de curso (qualquer status) + reservas | `READ_COURSE` |
| `POST` | `/admin/room-bookings` | criar (com `repeat` opcional) → 201 `{ ids, seriesId }` | `CREATE_COURSE` |
| `PATCH` | `/admin/room-bookings/:id` | editar só esta ocorrência | `UPDATE_COURSE` |
| `DELETE` | `/admin/room-bookings/:id?scope=one\|future` | soft → `{ deleted }` | `DELETE_COURSE` |

- **`from`/`to`** (`AAAA-MM-DD`): obrigatórios, `to >= from`, no máximo 370 dias. Delimitam `[from 00:00, to + 1 dia 00:00)`, sem paginação.
- **Item:** `{ id, type, title, description, publicOnSite, publicDescription, roomId, roomName, startTime, endTime, responsible: { id, name } | null, responsibleName, seriesId }`.
- **Agenda:** `{ kind: COURSE|EVENT|MEETING, id, sessionId, title, roomId, roomName, placeName, startTime, endTime, status, seriesId, publicOnSite, enrolled, maxStudents, registrationDeadline, registrationDeadlineTime }`.
  - Curso: **um item por horário** da programação (decisão 008, item 6.4): `id` = o curso (se repete), `sessionId` = o horário, as datas e a sala do horário. `maxStudents` = as vagas que valem.
  - Sem `includeExternal`, só os horários em sala. `includeExternal=true` (sem `roomId`) traz também os horários em local externo, com `roomId`/`roomName` null e o nome do lugar em `placeName`. Com `roomId`, nunca.
  - `sessionId`, `placeName` e os quatro últimos só vêm em curso (null nas reservas).
  - Monta tudo em duas consultas. É o calendário do Painel Geral.
- **Criar:** `{ type, title (até 150), description?, publicOnSite?, publicDescription?, roomId, startTime, endTime, responsibleUserDataId?, responsibleName?, repeat?: { frequency: WEEKLY|MONTHLY, until } }`.
  - `repeat` gera uma ocorrência por semana ou por mês até `until` inclusive (mês sem o dia é pulado), no máximo 60, todas com o mesmo `seriesId`.
- **Editar:** só a ocorrência; `description`, `publicDescription`, `responsibleUserDataId` e `responsibleName` aceitam `null`.
- **No site:**
  - só `EVENT` é publicado; reunião é forçada a `publicOnSite: false`;
  - `description` é observação interna e nunca sai para o público.
- **Conflito** (`usecase/room-availability.ts`): mesma sala com `início < fim do outro` e `fim > início do outro` (encostar pode), contra os **horários da programação** em sala de cursos não excluídos (decisão 008: uma reunião às 19:00 no meio de um curso de três dias 08:00–17:00 pode) e as reservas não excluídas.
  - Todas as ocorrências são conferidas dentro da transação, com a sala travada.
  - Qualquer conflito → nada é criado → 409 `Sala ocupada: Curso "X" em 05/10 08:00–12:00` (o primeiro conflito; num curso, as datas do horário do dia). O horário que termina à meia-noite sai `05/10 19:00–24:00` (`wallEndLabel`, decisão 004; SR-167); o dia do término só aparece quando passa da meia-noite (`05/10 08:00–07/10 17:30`).
- **Excluir:** `scope=future` = esta e as próximas da série.

### Notícias (`news-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/news` | publicadas e já no ar, paginada | Pública |
| `GET` | `/news/:newsId` | detalhe; rascunho ou agendada → 404, mesmo com o link | Pública |
| `GET` | `/admin/news` | paginada (status, search) | `READ_NEWS` |
| `POST` | `/news` | `{ title, content, summary?, status?, publishedAt?, publishAt? }` → 201 | `CREATE_NEWS` |
| `PATCH` | `/news/:newsId` | editar | `UPDATE_NEWS` |
| `DELETE` | `/news/:newsId` | soft | `DELETE_NEWS` |
| `POST` | `/news/:newsId/banner` | capa (multipart) → `{ url }`; JPEG até 1920 px | `UPDATE_NEWS` |
| `POST` | `/news/:newsId/image` | imagem do texto (multipart) → `{ url }`; JPEG até 1600 px | `UPDATE_NEWS` |

**Agendamento** (`publishAt`, `usecase/news-visibility.ts`):
- Hora de parede de Brasília com Z. `null` = no ar assim que o status for `PUBLISHED`; no futuro = só aparece depois.
- Rascunho nunca guarda agendamento. Vale o status de depois do pedido: um `PATCH` sem `status` num rascunho também descarta.

**`publishedAt`** (a data mostrada ao leitor):
- Mesma convenção, hora de parede.
- Quando não vem no corpo: agendada → a data do agendamento; entrando no ar agora → `nowWallClock()`, se ainda não tinha data ou se a que tinha era de um agendamento que não chegou ("publicar agora" uma agendada); senão não muda.
- Notícias antigas publicadas "agora" guardam o instante real em UTC (até 3 h à frente).

**Imagens:**
- `validateImageUpload` + `toJpeg`: o arquivo gravado é sempre um JPEG gerado pelo sharp.
- Não é imagem → 400 "Não foi possível ler a imagem. Envie outro arquivo."; notícia inexistente → 404.

### Banners da home
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/banners` | ativos dentro da janela de datas, na ordem | Pública |
| `GET` | `/admin/banners` | todos | `READ_BANNER` |
| `POST` | `/admin/banners` | `{ title, subtitle?, active?, order?, buttons?, startDate?, endDate? }` | `CREATE_BANNER` |
| `PATCH` · `DELETE` | `/admin/banners/:id` | editar · excluir | `UPDATE_BANNER` · `DELETE_BANNER` |
| `POST` | `/admin/banners/:id/image` | imagem (sharp, 1440×600 JPEG) | `UPDATE_BANNER` |
| `PATCH` | `/admin/banners/reorder` | nova ordem | `UPDATE_BANNER` |

- **Botões** (até 2): `{ label (1–40), url, external?, variant?: primary|secondary }`.
  - `url` só pode ser caminho do site (`/cursos`, `#contato`) ou `http(s)://` completo. `javascript:`, `data:`, `//outro.site` e endereço sem esquema → 400 "Link do botão: …".
- **`startDate`/`endDate`** são instantes: o painel manda o dia em Brasília (`…T00:00:00.000-03:00` / `…T23:59:59.999-03:00`). Vazio não limita.

### Galerias da home (`gallery-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/galleries` | ativas com foto | Pública |
| `GET` · `POST` | `/admin/galleries` | listar · criar `{ title, description?, linkUrl?, isActive? }` | `READ_BANNER` · `CREATE_BANNER` |
| `PATCH` | `/admin/galleries/reorder` · `/admin/galleries/:id` | ordem (conjunto completo) · editar | `UPDATE_BANNER` |
| `DELETE` | `/admin/galleries/:id` | apaga a galeria e os arquivos | `DELETE_BANNER` |
| `POST` | `/admin/galleries/:id/photos` | foto (multipart; sharp 1600 px JPEG; máx. 60 por galeria) | `UPDATE_BANNER` |
| `PATCH` | `/admin/galleries/:id/photos/reorder` · `/admin/galleries/:id/photos/:photoId` | ordem · legenda | `UPDATE_BANNER` |
| `DELETE` | `/admin/galleries/:id/photos/:photoId` | apaga a foto | `UPDATE_BANNER` |

### Cotações (`market-quote-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/market-quotes` | ativos com preço lançado | Pública |
| `GET` | `/market-quotes/history?days=` | `[{ id, label, unit, points: [{ date, period, priceCents }] }]` (7–365 dias, padrão 90) | Pública |
| `GET` | `/admin/market-quotes` | os 5 produtos fixos (SOJA, MILHO, TRIGO, MANDIOCA, DOLAR) | `READ_MARKET_QUOTE` |
| `PUT` | `/admin/market-quotes/daily` | `{ period: MORNING\|AFTERNOON, prices: [{ id, priceCents }] }` | `UPDATE_MARKET_QUOTE` |
| `PATCH` | `/admin/market-quotes/:id` | `{ unit }` de `QUOTE_UNITS` (sc 60kg, sc 50kg, sc 40kg, t, kg, @) ou null | `UPDATE_MARKET_QUOTE` |
| `PUT` | `/admin/market-quotes/source` | `{ source }` (fonte exibida; vazio esconde) | `UPDATE_MARKET_QUOTE` |

- **Lançamento do dia:** a data é hoje em America/Sao_Paulo. A variação é contra o lançamento anterior, e relançar o mesmo dia e período substitui.
- **Corrigir a manhã depois da tarde:** só muda o histórico; o preço atual continua o da tarde, com a variação recalculada.
- **Produtos:** não se cria nem exclui cotação; os produtos são fixos.
- **No painel:** a unidade trocada só vai junto do "Salvar cotações", e preço mais de 20% diferente do último pede confirmação.

### Exportação e montador de relatórios (`export-router.ts`, `http/lib/export-reply.ts`, `usecase/export-data.ts`, `usecase/export/`, `adapter/database/export-adapter.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` · `POST` | `/admin/export/:dataset` | CSV (`;`, BOM, tudo entre aspas, fórmula neutralizada com `'`), com `format=xlsx` a planilha do Excel ou, com `format=pdf`, o JSON do PDF; POST recebe os parâmetros no corpo (listas como array); 30/min por IP | por conjunto |
| `GET` | `/admin/export/:dataset/catalog` | catálogo do montador (abaixo); conjunto sem montador → 404 "Este conjunto ainda não tem o montador." | por conjunto |
| `POST` | `/admin/export/documents/:kind` | registra na auditoria um PDF montado no navegador → 204 (ver Auditoria, "Documentos montados no navegador"); 30/min por IP | por documento |
| `GET` · `POST` | `/admin/report-templates/:dataset` | modelos de relatório da equipe do conjunto: listar → 200 · salvar → 201 (ver "Modelos da equipe", abaixo) | por conjunto (salvar: e os campos) |
| `PATCH` · `DELETE` | `/admin/report-templates/:dataset/:id` | renomear ou mudar → 200 · excluir (soft) → 204 | por conjunto e os campos do modelo |

| Conjunto | Permissão | Filtros | Montador |
|---|---|---|---|
| `people` | `READ_USER` | os da lista de pessoas | sim |
| `registrations` | `READ_COURSE` | courseIds, `confirmed` (true = só as confirmadas) | sim |
| `companies` | `READ_USER` | search, type, isPartner | sim |
| `properties` | `READ_USER` | ownerIds | sim |
| `unimed` | `READ_USER` | search | sim |
| `admins` | `READ_USER_ADMIN` | search, rulesId | sim |
| `cadastros` | `READ_USER_ADMIN` **e** `READ_USER` (`alsoRequires`) | nenhum: o retrato completo, com filtro e seleção ignorados (quatro seções num arquivo: pessoas físicas, associados em dia, pessoas jurídicas e administradores) | não (catálogo 404; `fields` e PDF 400). Desde a SR-102 as seções são o padrão de `people`, `companies` e `admins` do motor (`usecase/export/cadastros.ts`), byte a byte como antes; a linha da auditoria segue "Relatório de cadastros: N registros (todos)", sem `details`, salvo com `pdfDoNavegador: true` (SR-125): o CSV é o mesmo, o alvo ganha " · PDF" e `details` = `{ formato: 'pdf', modelo: null, campos: [], escopo: 'todos', filtros: [], linhas: N }`. Com `format=xlsx` (SR-104, sem `fields`): uma aba por seção (Pessoas físicas, Associados em dia, Pessoas jurídicas, Administradores) e a aba "Sobre" com as contagens; o alvo termina em " · Excel" |
| `courses` | `READ_COURSE` | search, status, `view`, `year` (os da lista de cursos) | sim |
| `room-bookings` | `READ_COURSE` | from, to (AAAA-MM-DD), roomId, type, search (os da Agenda) | sim |
| `contact-messages` | `READ_CONTACT` | search, read | sim |
| `audit-logs` | `READ_AUDIT` | action, entity, actorId, ip, from, to, q (os da tela da Auditoria); sem `ids`; no máximo as 20.000 linhas mais recentes | sim |
| `finance-transactions` | `READ_FINANCE` | from, to, type, categoryId, accountId, method, search, `orderBy` e `excludeTransfers` (os da lista de lançamentos, ver Financeiro); sem `ids` | sim |

- **`ids`:** exporta só esses registros; lista vazia → 400 "Nenhum registro selecionado"; mais de 5000 → 400 "Selecione no máximo 5000 registros". Sem `ids`, vale o mesmo filtro da listagem.
- **Headers:** `X-Export-Count` sempre; no CSV e no Excel, também `Content-Disposition` (`pessoas-AAAA-MM-DD.csv` ou `.xlsx`, ou `pessoa-<nome>-…` para um registro).
- **Datas:** horário de curso e de reserva sai como gravado (`csvWallClock`); "criado em" sai no horário de Brasília (`csvDateTime`).
- **Auditoria:** cada exportação grava um `AuditLog` `method: 'EXPORT'` (entity "Exportação"), inclusive o CSV do Financeiro (fonte `finance-transactions`). O hook geral ignora `/admin/export/*`. A resposta e a linha saem de `replyWithExport` (`http/lib/export-reply.ts`). **Linhas antigas:** as exportações do CSV do Financeiro feitas pela rota antiga (desde a SR-102) foram gravadas, com `path` `/admin/finance/transactions/export`; ficam como estão (a SR-119 não mudou nem apagou dado). Nada na Auditoria depende desse caminho existir: a frase, o filtro "Exportações" (`method`), a busca e a planilha leem `method`, `targetLabel` e `details`, não a rota Nos conjuntos com montador, o `targetLabel` diz o formato (CSV, PDF ou Excel) e cita os campos pessoais e sensíveis, documentos primeiro, até 5 ("Pessoas: 123 registros (com filtros) · PDF · com CPF, Nascimento e mais 2"): a busca da Auditoria por "CPF" acha quem exportou CPF. **Com 0 linhas o alvo não cita campo nenhum** ("Empresas: 0 registros (seleção) · CSV", SR-112): nenhum dado pessoal saiu; os campos escolhidos continuam em `details.campos`. Erro não deixa linha.
- **Contagens com milhar** (SR-112, `milhar`/`registros` de `usecase/export/format.ts`): o texto diz "1.234 registros", como as telas, no alvo (exportações, relatório de cadastros e documentos do navegador), na "Seleção: 1.234 registros" (PDF e `details.filtros`), nas quantidades "Cursos: 1.001" e "Donos: 1.500" e no "Linhas: 1.234" da coluna "Detalhes da exportação". `details.linhas` e `X-Export-Count` continuam número. Ano, Nº e o resto não passam por isso.

**Montador de relatórios** (decisão 006: fase 1 em `people` e `registrations`; fase 2, parte A, em `companies`, `properties`, `admins`, `courses`, `contact-messages` e `unimed`; parte B, em `audit-logs`, `room-bookings` e na fonte nova `finance-transactions`). O back é o único lugar que define colunas, formatos e permissões; o front lê o catálogo. Toda lista exportável tem montador: as fontes estão em `usecase/export/catalog/index.ts`. Só o relatório de cadastros não tem (`usecase/export/cadastros.ts`). O caminho antigo, com colunas fixas, não existe mais (SR-102): `usecase/export-data.ts` é só a entrada (`ExportDataUseCase`), que manda cada conjunto para o motor (`usecase/export/engine.ts`) ou para o relatório de cadastros.

Parâmetros (query no GET, corpo no POST), além dos filtros do conjunto:

| Parâmetro | Regra |
|---|---|
| `fields` | chaves do catálogo **na ordem das colunas** (GET `a,b,c`; POST array); de 1 a 80, sem repetir. **Ausente = o padrão de hoje, byte a byte** (teste de ouro) |
| `format` | `csv` (padrão), `xlsx` ou `pdf` |
| `modelo` | id ou nome do modelo usado (até 64). Só vai para a auditoria e o cabeçalho do PDF; o id de fábrica vira o nome ("nome-cpf" → "Nome e CPF") |
| `visao` | nome da visão da tela que gerou a exportação (decisão 007, SR-149; até 64), **no lugar de** `modelo`; o id de uma visão de fábrica vira o nome ("contabilidade" → "Contabilidade"). O JSON do PDF traz `visao: "<nome>"` e `modelo: null` (o painel escreve "Visão: <nome>"); a aba "Sobre" do Excel tem a linha "Visão" em vez de "Modelo"; a auditoria guarda o nome em `details.modelo`, como antes. O CSV não muda. Com `modelo` e `visao` juntos → 400 "Use modelo ou visao, não os dois."; mais de 64 → 400 "Parâmetro inválido: visao". Ausente = como sempre (a saída de quem não manda não muda) |
| `confirmed` | só em `registrations`: true = só as inscrições confirmadas |
| `pdfDoNavegador` | boolean, opcional, **em todos os conjuntos, inclusive `cadastros`** (SR-125). `true` = o painel vai montar um PDF no navegador a partir deste CSV: **a resposta não muda** (o mesmo CSV, byte a byte, com os mesmos cabeçalhos); só a Auditoria grava "Exportou o relatório em PDF" com `details.formato` `pdf`, em vez de "Exportou a planilha" com `csv`. Só vale com `format=csv` (ou sem `format`). Ausente, `false` ou `"false"` = como sempre |

- **CSV:** como sempre. Com `fields`, o telefone e o CNS saem com máscara ("(44) 99999-8888", "123 4567 8901 2345", para o Excel não virar "4,5E+10"); **sem `fields` eles saem como gravados**, como sempre saíram. É a única diferença entre "sem `fields`" e "`fields` = o padrão".
- **Excel** (`format=xlsx`, SR-104): `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `Content-Disposition` com `.xlsx` e `X-Export-Count`; o mesmo limite do CSV (20.000). Gerado no back sem biblioteca (`lib/xlsx.ts`: OOXML mínimo num ZIP do `node:zlib`; o `write-excel-file` levou 10 s e 330 MB em 20.000 × 80, este 1,5 s). Não use o `xlsx` (SheetJS) do npm.
  - **Aba dos dados** (o título do conjunto, ex.: "Pessoas"): linha 1 = cabeçalho em negrito e preso (`pane` frozen), uma coluna por campo, largura pelo maior entre o cabeçalho e o conteúdo (de 8 a 60 caracteres; `blank` pelo menos 30). Sem linhas acima do cabeçalho, para ordenar, filtrar e montar tabela dinâmica direto.
  - **Aba "Sobre":** Relatório, Gerado em (Brasília), Registros, Escopo ("Selecionados", "Todos com os filtros", "Todos"), Filtros (só com filtro), Modelo (só com modelo; "Visão" quando o pedido traz `visao`) e Campos.
  - **Célula pelo tipo do catálogo** (`usecase/export/xlsx.ts`): `number` → número; `money` → número com `"R$" #,##0.00`; `date` → data dd/mm/aaaa; `datetime` → data e hora no horário de Brasília; `wallclock` → data e hora como gravada; `blank` → vazia; o resto (`text`, `list`, `boolean` "Sim/Não", `cpf`, `cnpj`, `cep`, `phone`, `cns`) → **texto**, com o mesmo conteúdo do CSV (sem `fields`, telefone e CNS como gravados). Data antes de 01/03/1900 vai como texto; texto acima de 32.767 caracteres é cortado (limite do Excel).
  - **Fórmula:** toda célula de texto é `inlineStr` com o formato "@", nunca `<f>`, e sem o `'` do CSV: "=HYPERLINK(…)", "+55 44…", "@SUM(…)" e "-1+1" aparecem como escritos e não executam. Caractere de controle que o XML não aceita é tirado.
  - A rota antiga do Financeiro (`GET /admin/finance/transactions/export`) foi apagada na SR-119: responde 404. O CSV dos lançamentos sai por `/admin/export/finance-transactions`, que também faz Excel e PDF.
  - Testes: `lib/__tests__/xlsx_test.ts`, `usecase/__tests__/export-xlsx_test.ts` e `e2e/export-xlsx.e2e_test.ts`, que abrem o arquivo com o leitor de teste `lib/__tests__/xlsx-reader.ts` (descompacta, confere o CRC e lê as células).
- **Totais dos lançamentos (SR-131, Excel e PDF; só `finance-transactions`, só com `fields` e só quando `amount` está entre eles; o CSV e o padrão sem `fields` não mudam).** A fonte declara `totals: { key: 'amount', compute }` (`ExportSource` em `catalog/types.ts`) e o motor aplica. A regra é a da tela de Lançamentos (`sumTransactions`/`financeTotals`): soma por tipo, **sem as transferências entre caixas** (`transferId`) e sem os "só nota" (sem tipo), em **centavos inteiros** (`financeExportTotals`, `catalog/finance-transactions.ts`; formato "R$ 1.234,56" por `reais`, `format.ts`). Saem as linhas dos tipos que aparecem no arquivo (a perna de transferência conta como "aparece", com valor 0 se for só ela): "Total de entradas" e/ou "Total de saídas" (as duas, nessa ordem, quando mistura); com alguma perna de transferência no arquivo, também a nota "Transferências entre caixas não entram nos totais.". Os totais são dos registros que saíram (mesmos filtros, seleção e limite). Sem linha de tipo nem transferência (vazio, só "só nota"), nada sai.
  - **Excel** (`withTotals`, `xlsx.ts`): depois da última linha de dados da aba principal, uma linha em branco, uma linha por total (rótulo em negrito na primeira coluna e o valor, célula `money` com o mesmo formato da coluna Valor, na coluna do Valor; se o Valor é a primeira coluna, o rótulo vai na segunda) e a nota numa linha só de texto na coluna do rótulo. A aba "Sobre" ganha os mesmos totais (rótulo e valor em moeda) depois de "Registros", e "Observação" com a nota. "Registros" e `X-Export-Count` contam só os registros.
  - **PDF (JSON):** dois campos opcionais, **ausentes** quando não se aplicam: `totais: [{ rotulo: string, valor: string }]` e `notaDosTotais: string`. Ex.: `"totais": [{ "rotulo": "Total de entradas", "valor": "R$ 102,64" }, { "rotulo": "Total de saídas", "valor": "R$ 0,00" }], "notaDosTotais": "Transferências entre caixas não entram nos totais."`. O painel desenha depois da tabela.
  - Testes: `usecase/__tests__/export-finance-totals_test.ts` e `e2e/export-finance-totals.e2e_test.ts`.
- **PDF:** `application/json` `{ title, filename (….pdf), count, filters, modelo, visao?, columns: [{ key, label, type, weight }], rows: string[][] }` (e, nos lançamentos, `totais`/`notaDosTotais`, acima). `visao` só existe quando o pedido trouxe `visao` (e então `modelo` é null). `filters` = os filtros em palavras ("Busca: silva · Só associados em dia"; "Seleção: 8 registros"; "" sem filtro); `modelo` = o nome, "Padrão (como hoje)" sem `fields`, ou null; `weight` = largura relativa; as células chegam formatadas como no CSV, **sem** o `'` contra fórmula (PDF não executa nada).
- **Filtro de lista fixa em palavras** (PDF e `details.filtros`): sai pelo rótulo das telas, não pelo valor gravado: "Sexo: Masculino", "Etnia: Parda", "Escolaridade: Fundamental incompleto", "Tipo de membro: Produtor rural" (`lib/export-labels.ts`; tipo de membro desde a SR-095). Valor fora da lista sai como veio. Busca e classificação são texto livre e saem como digitadas. A coluna "Tipo de membro" continua saindo como gravada ("PRODUTOR RURAL"), no CSV e no PDF.
- **Filtro de cursos em palavras** (PDF e `details.filtros`): até 3 cursos sai pelo nome, "Curso: HORTA" ou "Cursos: HORTA, CURSO B", também quando o curso não deu nenhuma linha (ex.: "Só confirmadas" sem nenhuma confirmada; o nome vem pelo id, `courseNames` do port, SR-093). Mais de 3, curso não achado ou dois com o mesmo nome → a quantidade, "Cursos: 4".
- **Erros 400:** "Escolha pelo menos um campo.", "Campo desconhecido: <chave>.", "Campo repetido: <rótulo>.", "No máximo 80 campos por relatório.", "Formato inválido: use csv, pdf ou xlsx.", "Use modelo ou visao, não os dois.", "Parâmetro inválido: visao", "pdfDoNavegador só vale para o CSV." (`pdfDoNavegador: true` com `format` xlsx ou pdf), `Valor inválido em "pdfDoNavegador": esperado verdadeiro ou falso.` (não é boolean; é o schema que responde, antes do use case, no corpo e na query), "Parâmetro inválido: modelo" (mais de 64), "O relatório passa de 20.000 linhas. Use um filtro para diminuir.", "O PDF aceita até 2.000 linhas. Baixe a planilha ou use um filtro.". `fields` ou `format=pdf` num conjunto sem montador → 400 "Este conjunto ainda não tem o montador.".
- **Erro 403 por campo** (`ForbiddenError` no use case, porque depende do pedido): "Sem permissão para exportar: RG, Endereço: Cidade.". Continua o 403 `Forbidden` da rota quando falta a permissão do conjunto.
- **Limites:** 20.000 linhas no CSV e no Excel (o adapter lê no máximo 20.001), 2.000 no PDF, 80 campos, 5000 `ids`, 30 exportações por minuto por IP.

**Catálogo** (`GET /admin/export/:dataset/catalog`, `usecase/export/get-export-catalog.ts`):
`{ dataset, title, groups: [{ name, fields: [{ key, label, type, privacy, allowed, reason }] }], padrao: string[], modelos: [{ id, name, fields, confirmed? }], visoes?: [{ id, name, fields, filters }], filterLabels: { filtro: nome }, limits: { rows, pdfRows, fields } }`.
- **`visoes`** (decisão 007, SR-149): as visões de fábrica da **lista** (a tela monta as colunas e exporta o que mostra). Só nas fontes cuja lista tem visões, hoje só `finance-transactions` (`visoes` na `ExportSource`); nas outras, **ausente**. A primeira é a Padrão. `filters`: os filtros que a visão liga, com as chaves dos filtros da lista (menos `from`, `to`, `search` e `ids`) e `periodo` relativo (`mes-atual`, `mes-passado`, `ano-atual` ou `ultimos-12-meses`; o painel calcula as datas pelo dia de Brasília); null = não mexe nos filtros da tela. Em `finance-transactions`: `padrao-tela` "Padrão" (Nº, data, descrição, nome / razão social, categoria, caixa, método, valor; null), `contabilidade` "Contabilidade" (as 9 do modelo Contabilidade; `{ type: "IN", excludeTransfers: true, periodo: "mes-passado" }`), `completa` "Completa (como a planilha de antes)" (as 13 do `padrao`: o CSV sai igual, byte a byte, ao sem `fields`; null) e `resumida` "Resumida" (Nº, data, descrição, nome / razão social, valor; null). O modelo "Contabilidade" do montador continua igual, sem filtrar. Teste: `usecase/__tests__/visoes_test.ts`.
- `type`: `text`, `number`, `money`, `boolean`, `list`, `date` (dd/mm/aaaa), `datetime` (Brasília), `wallclock` (como gravado), `cpf`, `cnpj`, `cep`, `phone`, `cns` (com máscara), `blank` (coluna em branco). O tipo formata; o campo só devolve o valor cru.
- `privacy`: `comum`, `pessoal` ou `sensivel`. É informação (etiqueta no montador e texto da auditoria), não bloqueio.
- Campo que pede permissão além da do conjunto vem com `allowed: false` e `reason` "Pede a permissão Visualizar usuários"; o montador o mostra desligado.
- `padrao` são as colunas de hoje; `modelos` são os de fábrica (o Padrão não está na lista). `confirmed: true` só no "Lista de presença" das inscrições.
- Grupos de `people`, na ordem: Identificação, Documentos, Contato, Endereço, Associado, Vínculos, Sistema, Relatório. Em `registrations`, "Inscrição" vem antes. Em `companies`: Empresa, Contato, Sede, Vínculos, Parceria, Sistema, Relatório. Em `properties`: Propriedade, Dono, Endereço, Sistema, Relatório. Em `admins`, "Acesso" vem antes dos grupos da pessoa. Em `courses`: Curso, Datas, Sala, Vagas e inscrições, Sistema, Relatório. Em `contact-messages`: Mensagem, Quem mandou, Relatório. Em `audit-logs`: Registro, De onde veio, Detalhes, Relatório. Em `room-bookings`: Reserva, Quando e onde, Responsável, No site, Relatório. Em `finance-transactions`: Lançamento, Valores, Favorecido, Nota de Empenho, Sistema, Relatório. Em `unimed`, "Plano Unimed", "Documentos" (matrícula e CNS, junto com os da pessoa), "Titular e dependência" e "Ficha da Unimed" vêm antes dos grupos da pessoa.

**Campos** (`usecase/export/catalog/`; pessoa em `person-fields.ts`, escritos uma vez e reaproveitados com `from`):
- **Pessoa:** `name`, `nickname`, `birthDate`, `age` (Idade), `gender`, `maritalStatus`, `nationality`, `birthPlace`, `ethnicity`, `educationLevel`, `specialNeeds` · documentos `cpf`, `rg`, `rgIssuer`, `rgIssuedAt`, `driverLicense`, `driverLicenseCategory`, `cadPro` · contato `email`, `phone`, `phone2`, `phone3` · endereço da propriedade principal `primaryProperty`, `addressType`, `addressStreet`, `addressNumber`, `addressComplement`, `addressNeighborhood`, `addressLocality`, `addressRoad`, `addressKm`, `addressLot`, `addressSection`, `addressCity`, `addressState`, `addressZipCode`, `addressLine` (Endereço numa linha), `properties` (Todas as propriedades) · associado `memberType`, `memberClassification`, `functionalCategory`, `familyIncome`, `memberStatus`, `activeMember`, `memberSince`, `membershipValidUntil`, `memberNotesNumber`, `memberNotes`, `boardMember`, `boardPosition` · vínculos `companies`, `partnerCompanies` (Empresa parceira), `relations`, `instructor`, `adminUsername`, `unimedPlan`, `publicContact`, `registrationsCount` · sistema `createdAt`, `updatedAt`.
- **Inscrição:** `course`, `eventNumber`, `courseStart`, `confirmed`, `attendance` (Presença), `hasFicha`, `registeredAt` (Inscrito em), mais os de pessoa.
- **Empresa** (`companies`): `name` (Razão social), `tradeName`, `cnpj`, `stateRegistration`, `type` · contato `email`, `phone`, `phone2`, `phone3`, `website` · sede `addressType` … `addressZipCode` (as mesmas chaves do endereço da pessoa, com o rótulo "Sede: …") e `addressLine` (Sede numa linha) · `members` (Pessoas vinculadas), `properties` · `isPartner`, `partnerUrl` · `notes`, `createdAt`, `updatedAt`. Pessoais: o contato (e-mail e telefones) e as pessoas vinculadas; a empresa em si é `comum`. Filtros em palavras: "Tipo: Pública", "Só parceiras" (false: "Só não parceiras").
- **Propriedade** (`properties`): `name` (Propriedade), `registration`, `isPrimary` (Principal) · dono `ownerKind` (Dono: Pessoa/Empresa), `ownerName`, `ownerDocument` (CPF/CNPJ: uma coluna só, já com a máscara do documento do dono) · endereço `addressType` … `addressZipCode` (rótulos sem prefixo, "Rua", "CEP"), `addressLine`, `addressNotes` · `createdAt`. Pessoais: o CPF/CNPJ do dono e o endereço. Filtro em palavras: "Dono: JOÃO" ou "Donos: JOÃO, AGRO" pelos nomes das linhas; mais de 3 donos, ou dono sem nenhuma propriedade, → "Donos: 4".
- **Administrador** (`admins`): `username` (Usuário), `rule` (Regra de acesso), `adminCreatedAt` (Criado em: o do acesso ao painel), mais os de pessoa, sem `adminUsername` (repetiria o Usuário). Filtro em palavras: "Regra de acesso: SECRETARIA" (o nome vem das linhas ou, sem linha, pelo id: `ruleName` do port).
- **Curso** (`courses`): `name` (Curso), `eventNumber`, `status`, `instructors`, `description`, `observations` · `startTime`, `endTime`, `registrationDeadline` (horário de parede), `workloadHours` · `room`, `roomCapacity` · `price`, `minStudents`, `enrolled` (Inscritos), `confirmedCount` (Confirmados), `preEnrolled`, `waitlist` · `createdAt`. Nada pessoal. **Filtros `view` e `year`** (SR-100), os mesmos de `GET /admin/courses`: `view=upcoming` (Próximos) ou `stored` (Armazenados, do início mais recente para o mais antigo, como a aba), cortados pelo dia de hoje em Brasília (`viewFilters`); `year` de 1990 a 2100. Sem `view`, a ordem de sempre (do início mais cedo). Aba inválida → 400 "Filtro inválido"; ano inválido → 400 "Ano inválido: use de 1990 a 2100". Em palavras: "Aba: Armazenados · Busca: horta · Ano: 2026 · Status: Concluído".
- **Mensagem de contato** (`contact-messages`): `receivedAt` (Recebida em), `subject`, `message`, `read` (Lida) · quem mandou `name`, `email`, `phone`. Pessoais: o e-mail, o telefone e o texto da mensagem (texto livre). Filtros em palavras: "Só lidas" (false: "Só não lidas").
- **Unimed** (`unimed`): `plano`, `dataAdesao`, `tipoMovimento`, `motivo`, `obs` (Observações), `unimedCreatedAt` (Cadastrado em: o do cadastro na Unimed) · `matricula`, `cns` · `titular`, `tipoDependente`, `grauDependencia` · `nomeMae`, `profissao`, `empresa`, `contratante`, mais os de pessoa, todos só com `READ_USER`. Sem `unimedPlan` (repetiria o Plano); rótulos de pessoa trocados nesta fonte para não colidir (a chave não muda): `memberNotes` "Observações do associado", `createdAt` "Pessoa cadastrada em", `updatedAt` "Pessoa atualizada em". Privacidade: `plano` e `cns` sensíveis (saúde), `nomeMae` e `matricula` pessoais. `personFields` aceita `exclude` e `labels` para isso.
- **Auditoria** (`audit-logs`, SR-102): `createdAt` (Data e hora), `actor` (Quem), `action` (Ação: a frase da tela, sem o alvo), `entity` (Área), `target` (Alvo), `path` (Caminho) · de onde veio `ip`, `location` (Local), `device` (Aparelho) · `changes` (Alterações) e `exportDetails` (**Detalhes da exportação**: o `details` numa célula, "Formato: PDF; Modelo: Nome e CPF; Campos: Nome, CPF; Escopo: com filtros; Filtros: Busca: silva; Linhas: 3", vazia nas outras linhas; campo novo, **fora do padrão**). Pessoais: IP, local e aparelho. Filtros em palavras: "Ação: Exportações" (os nomes do filtro da tela), "Tipo: Usuário" (o nome do filtro na tela, desde a SR-107; a coluna continua "Área"), "Quem: bali" (o usuário vem das linhas ou, sem linha, pelo id: `adminUsername` do port), "IP: …", "Período: 01/01/2026 a 31/01/2026" ("Dia: …" quando início = fim; "De: …"/"Até: …" com uma ponta só) e "Busca: …". Sem seleção (`ids` é ignorado). O adapter lê no máximo as 20.000 linhas mais recentes (`AUDIT_EXPORT_LIMIT`), então a auditoria nunca dá o 400 de "passa de 20.000 linhas"; o PDF continua com o limite de 2.000.
- **Reserva de sala** (`room-bookings`, SR-102): `type` (Tipo: Evento/Reunião), `title`, `description` (Descrição: a observação interna), `series` (Série) · `room` (Sala), `startTime`, `endTime` (horário de parede) · `responsible` (Responsável: a pessoa cadastrada ou, sem ela, o nome digitado) · no site `publicOnSite` (No site), `publicDescription` (Texto no site). Pessoal: o responsável. Os cursos não entram, como sempre. Filtros em palavras: o período ("Período: 05/10/2026 a 11/10/2026", "Dia: …", "De: …", "Até: …"), "Sala: AUDITORIO" (o nome vem das linhas ou, sem linha, pelo id: `roomName` do port), "Tipo: Evento" e "Busca: …".
- **Lançamento do Financeiro** (`finance-transactions`, SR-102, fonte nova): o padrão são as 13 colunas da rota antiga `GET /admin/finance/transactions/export` (apagada na SR-119), byte a byte: `number` (Nº), `date`, `type` (Entrada/Saída/Nota), `account` (Caixa), `category`, `description`, `payeeName` (Nome / Razão social: a razão social do empenho ou, sem ela, o nome fantasia), `payeeDocument` (CNPJ / CPF, **como digitado na nota**, sem máscara, como sempre saiu), `previousNumber` (Nº anterior), `method`, `recurring`, `amount` (Valor (R$)), `notes`. Fora do padrão: `transfer` (Transferência), `discount` (Desconto (R$), do `descontoCents`), os dados da Nota de Empenho `payeeCompanyName` (Razão social), `payeeTradeName`, `payeeStateRegistration`, `payeePhone` (com máscara), `payeeAddress`, `payeeNeighborhood`, `payeeCity`, `payeeState`, `payeeZipCode` (com máscara), `invoiceNumber` (Nota fiscal), `bank`, `bankAgency`, `bankAccount`, `checkNumber` (Cheque), e `attachments` (Comprovantes: quantos), `createdAt` (Lançado em). Pessoais: o CNPJ/CPF, a inscrição estadual, o telefone, o endereço e o banco do favorecido; o nome é `comum`. Os filtros são o `financeFiltersSchema` da lista, com a mesma mensagem: filtro inválido → 400 "Parâmetro inválido: <campo>" (`filterMessage` da fonte); `to` inclui o dia inteiro. A consulta é a da lista (`listTransactionsForExport` do adapter do Financeiro, que o adapter de exportação chama), com o `take` do motor. `orderBy` só ordena: não faz a exportação ser "com filtros" (`sortKeys`). Filtros em palavras: o período, "Tipo: Saída", "Categoria: INSUMOS" e "Caixa: BANCO" (das linhas ou, sem linha, pelo id: `financeNames` do port), "Forma de pagamento: …" (o filtro "Forma" da tela, desde a SR-107; a coluna continua "Método"), "Busca: …", "Ordem: Nº" (a ordem por data, a de sempre, não aparece) e "Sem transferências entre caixas" (`excludeTransfers`, SR-135; só o nome, sem ": Sim"). **`excludeTransfers`** (boolean; `"true"`/`"false"` na query, boolean no corpo; outro valor → 400 "Parâmetro inválido: excludeTransfers"): `true` tira as duas pernas das transferências entre caixas (`transferId` não nulo) da consulta, e como sempre os totais do Excel e do PDF nem trazem a nota "Transferências entre caixas não entram nos totais." (não há transferência no arquivo); `false`, vazio ou ausente = como sempre (vale como ausente: não conta como filtro no escopo "com filtros" da auditoria, e o ouro não muda). O rótulo é o `filterLabels.excludeTransfers` do catálogo, a mesma frase da linha "Filtros:" do PDF, da aba "Sobre" do Excel e de `details.filtros` (`{ nome: "Sem transferências entre caixas", valor: "Sim" }`). O arquivo é `lancamentos-AAAA-MM-DD.csv`.
- **Todo relatório:** `ordinal` (Nº de ordem: 1, 2, 3…) e `signature` (Assinatura, em branco e larga).
- **Largura no PDF (`weight`):** a do campo ou, sem ela, a do tipo (`TYPE_WEIGHT` em `engine.ts`; texto 2, número e sim/não 1). Campos curtos têm a sua (SR-093): `ordinal` 1,5 (o rótulo "Nº de ordem" cabe numa linha na Lista de presença e em até 8 colunas), `addressState` 1, `addressNumber`/`addressKm`/`addressLot`/`addressSection` 1,25 e `confirmed` 1,25. Mudar largura não mexe no CSV.
- **Permissão por campo em `registrations`:** os campos de pessoa que já saíam (`name`, `cpf`, `email`, `phone`, `birthDate`, `age`, `activeMember`, `partnerCompanies`, `boardPosition`, `publicContact`) pedem só `READ_COURSE`; o resto da pessoa pede também `READ_USER`. **Em `admins`**, a mesma regra: `name`, `email`, `cpf` e `phone` (os de hoje) pedem só `READ_USER_ADMIN`; o resto da pessoa pede também `READ_USER`. Em `people`, `companies`, `properties` e `unimed`, tudo sai com `READ_USER`.
- **Modelos de fábrica:** `people`: `nome-cpf`, `nome-email`, `contato` (nome, telefones, e-mail, cidade), `lista-presenca` (Nº, nome, CPF, assinatura), `endereco-correspondencia` (nome, rua, número, complemento, bairro, cidade, UF, CEP), `associados` (nome, CPF, situação, desde, até, telefone). `registrations`: `nome-cpf`, `nome-email`, `contato` (nome, telefone, e-mail), `lista-presenca` (com `confirmed: true`). `companies`: `razao-social-cnpj`, `contato` (razão social, nome fantasia, telefones, e-mail, cidade da sede). `properties`: só o Padrão. `admins`: `contato` (nome, telefone, e-mail). `courses`: `calendario` (curso, início, término, sala, instrutores). `contact-messages`: `contato` (nome, e-mail, telefone). `unimed`: `nome-cpf-plano`. `audit-logs`: `resumida` (data e hora, quem, ação, alvo). `room-bookings`: só o Padrão. `finance-transactions`: `resumido` (Nº, data, descrição, nome / razão social, valor) e `contabilidade` (SR-131, com o Tipo desde a SR-135: Nº, data, tipo, nome / razão social, CNPJ / CPF, descrição, categoria, método, valor; para enviar à contabilidade — o modelo não filtra: quem quer só receitas filtra "Entradas" na tela, e a linha "Filtros:" do PDF e a aba "Sobre" mostram "Tipo: Entrada").
- **Regra:** coluna exportável nova = um campo no catálogo, que aparece sozinho no montador, no CSV e no PDF. **A chave é contrato: nunca se renomeia nem se reaproveita.** O `export-builder_test.ts` confere chaves e rótulos únicos, e que o padrão e os modelos só usam chaves do catálogo sem permissão a mais. O padrão de cada fonte fica congelado pelo teste de ouro (`export-golden_test.ts` e `export-golden.e2e_test.ts`; as fontes da fase 2 em `export-golden-fase2_test.ts` e `export-golden-fase2.e2e_test.ts`, as da parte B, o CSV padrão dos lançamentos do Financeiro (que vinha da rota antiga) e o relatório de cadastros em `export-golden-fase2b_test.ts` e `export-golden-fase2b.e2e_test.ts`), escrito antes de a fonte sair do caminho antigo. Os testes do montador das fontes da parte B estão em `export-builder-fase2b_test.ts` e `export-builder-fase2b.e2e_test.ts`.
- **Inscrições, administradores e Unimed leem a pessoa inteira** (o mesmo `include` de `people`, `personInclude` no adapter): os vínculos com empresa vêm todos, pelo nome da empresa, e "Empresa parceira" filtra as parceiras.

**Modelos da equipe** (decisão 006, fase 3, SR-114; `usecase/export/report-templates.ts`, `http/router/report-template-router.ts`, tabela `ReportTemplate`). Os modelos que a equipe salva no montador. São **da equipe toda**, não de uma pessoa (decisão do usuário em 11/11). Os de fábrica continuam no catálogo; os da equipe têm rota própria, e não um grupo no catálogo, porque o catálogo é fixo (o painel o guarda por muito tempo) e os modelos mudam a cada salvar.
- **Caminho** fora de `/admin/export/` (como a decisão pede): lá o hook geral da auditoria não grava nada e vale o limite de 30 exportações por minuto.
- **O modelo** (resposta de todas as rotas): `{ id, dataset, name, fields: string[], missingFields: string[], format, confirmed, filters, createdAt, updatedAt, createdBy: { id, username }, updatedBy: { id, username } | null }`.
  - `fields`: só as chaves que ainda existem no catálogo, na ordem das colunas. `missingFields`: as gravadas que **saíram do catálogo** (`[]` quando nenhuma), para o montador avisar. A linha gravada não muda.
  - Campo que quem lista **não pode exportar** vem em `fields` do mesmo jeito: o catálogo diz quais (`allowed: false`), e o montador os tira e avisa.
  - `format`: `csv`, `pdf`, `xlsx` ou null (sem preferência). `confirmed`: só em `registrations` ("Só confirmadas"; ao criar, ausente = false), null nos outros.
  - `filters` (decisão 007, SR-149): `object | null`. Nas fontes com visões (hoje só `finance-transactions`) o modelo da equipe é uma **visão da lista**, e `filters` são os filtros que ela liga, no formato das `visoes` do catálogo; null = aplica só as colunas e mantém os filtros da tela (é o caso de todo modelo salvo antes da SR-149: eles aparecem sozinhos como visões). Nas outras fontes, sempre null.
  - `createdBy`/`updatedBy`: o usuário do painel (`username`, null se o admin não for achado); `updatedBy` é null enquanto ninguém mudou. Quem exclui também fica em `updatedById`.
- **Rotas:**
  - `GET /admin/report-templates/:dataset` → 200 com a lista (array), pelo nome; sem modelo, `[]`.
  - `POST /admin/report-templates/:dataset` `{ name, fields, format?, confirmed?, filters? }` → 201 com o modelo.
  - `PATCH /admin/report-templates/:dataset/:id` `{ name?, fields?, format?, confirmed?, filters? }` → 200 com o modelo. Muda só o que vier; `format: null` tira a preferência; `filters: null` tira os filtros.
  - `DELETE /admin/report-templates/:dataset/:id` → 204, soft-delete: o modelo sai da lista e o nome fica livre de novo.
- **Validação.** O `name` perde os espaços das pontas, os do meio são juntados e caractere de controle vira espaço; depois tem de ter de 1 a 64 caracteres (o limite do `modelo` da exportação, que leva o nome). Os campos passam pela mesma leitura da exportação.
  - **`filters`** (só nas fontes com visões): objeto de até 2 KB em JSON. Chaves aceitas: os filtros da lista **menos** `from`, `to`, `search` e `ids` (datas fixas ficam velhas; a busca é do momento), mais `periodo`. Valor null ou "" não é guardado, e `false` num filtro de sim/não também (vale como ausente): só fica o que está ligado, para não forçar "Todos" sem querer. Os valores passam pelo schema da lista (`financeFiltersSchema`: `type` IN/OUT, `categoryId`/`accountId` UUID, `method` texto, `orderBy` date/number, `excludeTransfers` boolean) e são gravados normalizados, na ordem dos filtros, com o período no fim; sem nenhum ligado, fica null. Erros → 400 "Filtro inválido na visão: <campo>." (chave desconhecida, `from`/`to`/`search`, valor inválido, `periodo` fora da lista, valor que é objeto; `filters` que não é objeto: "…: filters.") ou "Os filtros da visão passam de 2 KB.". Em fonte sem visões, `filters` com objeto → 400 "Este relatório não guarda filtros." (null é ignorado). Categoria ou caixa que depois foi excluído continua gravado: o painel abre a visão sem esse filtro e avisa.
  - 400: "Informe o nome do modelo.", "O nome do modelo pode ter até 64 caracteres.", "Escolha pelo menos um campo.", "No máximo 80 campos por relatório.", "Campo desconhecido: <chave>.", "Campo repetido: <rótulo>.", "Formato inválido: use csv, pdf ou xlsx.", "Nada para alterar." (PATCH sem nada a mudar; `confirmed` fora de `registrations` é ignorado). Conjunto desconhecido → 400 do schema.
  - 404: "Este conjunto ainda não tem o montador." (`cadastros`, como o catálogo); "Modelo não encontrado." (inexistente, excluído ou de outro conjunto).
  - 409: "Já existe um modelo da equipe com esse nome." (no mesmo conjunto, entre os ativos, sem diferenciar maiúsculas; dois pedidos ao mesmo tempo, o índice parcial segura e a resposta é a mesma); "Já existe um modelo de fábrica com esse nome." (nome ou id de um modelo de fábrica do conjunto, ou o Padrão: a exportação troca o id de fábrica pelo nome, e o `modelo` da auditoria ficaria ambíguo; nas fontes com visões, também o nome ou id de uma visão de fábrica). **Nas fontes com visões** (`finance-transactions`) os dois saem como "Já existe uma visão da equipe com esse nome." e "Já existe uma visão de fábrica com esse nome."; "Este relatório já tem 100 modelos da equipe. Exclua um antes de salvar outro." (só ao criar; a lista não é paginada).
- **Permissão.**
  - Ver, usar e salvar: a permissão de exportar o conjunto (`requiresFrom`, a mesma da exportação). Sem ela, 403 `Forbidden`.
  - Salvar, e mudar os campos, pede também poder exportar **todos** os campos do modelo. Senão, 403 "Sem permissão para exportar: RG, Endereço: Cidade.", como na exportação.
  - Mudar (até só renomear) e excluir pedem poder exportar todos os campos do modelo **como ele está**. Senão, 403 "Este modelo tem campos que você não pode exportar: RG.". Quem tem menos permissão não desfaz o modelo de quem tem mais, a mesma ideia do anti-escalonamento das regras. Campo que saiu do catálogo não conta.
  - Hoje só `registrations` e `admins` têm campos com permissão própria; nos outros conjuntos, a do conjunto basta.
- **Exportar com um modelo da equipe:** o painel manda as chaves em `fields` e o **nome** em `modelo`. O nome vai para o cabeçalho do PDF, para a aba "Sobre" do Excel e para `details.modelo`. Não há rota nova de exportação. Exportando de uma visão da tela (Lançamentos), o nome vai em `visao` (acima), e o arquivo diz "Visão: <nome>".
- Testes: `usecase/__tests__/report-templates_test.ts`, `e2e/report-templates.e2e_test.ts` e, dos filtros das visões, `usecase/__tests__/visoes_test.ts` e `e2e/visoes.e2e_test.ts`.

Testes do `pdfDoNavegador` (SR-125): `usecase/__tests__/export-pdf-navegador_test.ts` e `e2e/export-pdf-navegador.e2e_test.ts` (CSV idêntico com e sem o campo, a frase e o `details.formato`, os 400 sem linha de auditoria, o `false`).

### Auditoria (`audit-router.ts`, `http/audit-hooks.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/audit-logs` | paginada; filtros `action` (create, edit, delete, export, login, login_failed), `entity`, `actorId`, `ip`, `from`, `to`, `q` (no `targetLabel` e no caminho); cada linha traz `summary`, `ip`, `location`, `device`, `userAgent`, `changes`, `details` | `READ_AUDIT` |
| `GET` | `/admin/audit-settings` | `{ retentionDays, options, oldestAt, total }` | `READ_AUDIT` |
| `PATCH` | `/admin/audit-settings` | `{ retentionDays }` (0 = para sempre, ou 30–3650); limpa na hora → `deleted` | `UPDATE_AUDIT` |

**O que é gravado:**
- O hook grava toda mutação com sucesso: método, caminho, `entity` (`deriveAuditEntity`) e `targetLabel` (nome do alvo).
- Fica fora (`skipAudit` em `lib/audit-entity.ts`): `/auth/refresh`, `/invites/*`, `/admin/export/*` (que grava a própria linha, inclusive a dos documentos do navegador), `/admin/notifications/read`, `/users/lookup-cpf` (consulta, não grava) e `/auth/login` (que tem registro próprio).
- **A rota pode decidir** (`skipAuditLine` e `setAuditLabel`, em `http/audit-hooks.ts`): chamada que não mudou nada não deixa linha, e a que mudou diz o que fez no `targetLabel`. Quem usa: `POST /admin/finance/recurrences/generate` (ver Financeiro) e os modelos de relatório da equipe (abaixo).

**Modelos de relatório da equipe** (SR-114, ver Exportação, "Modelos da equipe"). Criar, mudar e excluir entram pelo hook geral; listar e pedido com erro não deixam linha.
- **Entidade "Modelo de relatório"**: `deriveAuditEntity` a reconhece antes de todas, porque o conjunto vai no caminho (`/admin/report-templates/registrations/…` cairia em Inscrição, `…/companies` em Empresa). **Em `finance-transactions` a entidade é "Visão da lista"** (decisão 007, SR-149; "visão", feminino): `Criou a visão "Lançamentos: Contabilidade março"`, `Editou a visão "…"`, `Excluiu a visão "…"`. As linhas gravadas antes continuam "Modelo de relatório". O painel precisa de "Visão da lista" no filtro "Tipo".
- **Alvo** (`setAuditLabel` na rota): "<relatório>: <nome>", ex.: "Pessoas: Só os nomes". Ao renomear, com o nome antigo: "Pessoas: Telefones da equipe (antes Contatos)".
- **Frases:** `Criou o modelo de relatório "Pessoas: Só os nomes"`, `Editou o modelo de relatório "…"`, `Excluiu o modelo de relatório "…"`.
- **O que mudou** (`changes`, no PATCH e no DELETE): `name`, `fields` (pelos rótulos do catálogo, "Nome, CPF"; a chave, se saiu dele), `format` ("CSV", "PDF", "Excel"), nas inscrições `onlyConfirmed` e, nas visões da lista, `filters` em palavras, com as frases da linha "Filtros:" do PDF e o período no fim ("Tipo: Entrada · Sem transferências entre caixas · Período: mês passado"; categoria e caixa pelo nome; `visaoFiltersText` em `usecase/export/visoes.ts`). Na planilha, "Nome", "Campos", "Formato", "Só confirmadas" e "Filtros" (`AUDIT_FIELD_LABELS`; o painel tem a mesma lista). A leitura de antes e depois é `reportTemplateAuditSnapshot`, ligada em `lib/audit-snapshot.ts` por padrão de caminho, porque o conjunto varia.

**Login:** 2xx → `LOGIN`; 401 → `LOGIN_FAILED`; 429 → `LOGIN_BLOCKED`; `targetLabel` = usuário digitado. A senha nunca é lida.

**Documentos montados no navegador** (SR-104, decisão 006, item 7.5; `lib/browser-documents.ts`, `usecase/export/browser-document.ts`, rota em `export-router.ts`). Os PDFs que o painel desenha sozinho não passam pela API; para ficarem na trilha, o painel chama, **ao gerar o documento**, `POST /admin/export/documents/:kind`. Não é barreira (quem tem a permissão lê os dados de outro jeito), é trilha.
- **`:kind`** (lista fechada; **o tipo é contrato**, não se renomeia), com o nome e a permissão do documento:

  | kind | documento | permissão | dados citados no alvo |
  |---|---|---|---|
  | `lista-presenca` | Lista de presença | `READ_COURSE` | CPF |
  | `termo-uso-imagem` | Termo de uso de imagem (os inscritos do curso, com nome e CPF, para assinar; SR-173) | `READ_COURSE` | CPF |
  | `crachas` | Crachás (um por inscrito do curso, com o apelido ou o nome e o curso; SR-190) | `READ_COURSE` | — |
  | `etiquetas` | Etiquetas (uma por inscrito do curso, com o apelido ou o nome e o curso; SR-190) | `READ_COURSE` | — |
  | `ficha-inscricao` | Ficha de inscrição (uma ou todas) | `READ_COURSE` e `READ_USER` | CPF, Nascimento, Telefone, E-mail, Endereço, Etnia, Renda familiar |
  | `agenda` | Agenda (Painel Geral › Imprimir) | `READ_COURSE` | Responsável |
  | `financeiro` | Relatório do Financeiro ("Baixar PDF") | `READ_FINANCE` | — |
  | `relatorio-despesas` | Relatório de despesas | `READ_FINANCE` | — |
  | `relatorio-receitas` | Relatório de receitas (Visão geral do Financeiro; lista quem pagou) | `READ_FINANCE` | CNPJ / CPF |
  | `nota-empenho` | Nota de Empenho | `READ_FINANCE` | CNPJ / CPF, Endereço, Telefone, Banco |
  | `recibo` | Recibo | `READ_FINANCE` | — |
  | `unimed-ficha` | Ficha da Unimed | `READ_USER` | CPF, RG, CNS, Nascimento, Nome da mãe, Plano |
  | `unimed-termo-adesao` | Termo de adesão da Unimed | `READ_USER` | CPF, RG, Endereço, Plano |
  | `unimed-contrato` | Contrato da Unimed | `READ_USER` | CPF, RG, Telefone, Plano |
  | `relatorio-cadastros` | Relatório de cadastros em PDF (montado do CSV de `/admin/export/cadastros`) | `READ_USER_ADMIN` e `READ_USER` | CPF, RG, Nascimento, Telefone, Endereço, Etnia |
- **Corpo** (JSON): `linhas` (obrigatório, inteiro de 0 a 100.000: quantos registros o documento tem); `alvo` (opcional, até 120: o que o documento cobre em palavras, ex.: o curso, a pessoa, o período, "Nº 123 · COOP LTDA"); `ids` (opcional, 1 a 1000 textos de até 64: os registros do documento, ex.: o curso, as inscrições, o lançamento, o beneficiário); `escopo` (opcional: `seleção`, `com filtros` ou `todos`; sem ele, `seleção` com `ids`, senão `todos`).
- **Resposta:** 204, sem corpo. Erros: tipo desconhecido → 400 `Valor não aceito em "kind".` (antes da permissão, como o conjunto desconhecido da exportação); corpo inválido → 400 do Ajv (`Informe o campo "linhas".`, `Valor menor que o mínimo em "linhas": 0.`, `Lista curta demais em "ids": mínimo de 1 itens.`, `Texto longo demais em "alvo": máximo de 120 caracteres.`, `Valor não aceito em "escopo".`); sem a permissão do documento → 403 `Forbidden`; sem token → 401; 30/min por IP → 429. Erro não deixa linha; falha ao gravar a linha → 500 (aqui a linha é o serviço).
- **A linha:** `method: 'EXPORT'`, `entity: 'Exportação'`, `path: '/admin/export/documents/<kind>'` (o hook geral não grava outra), `statusCode: 204` (o que a rota responde, como o hook grava nas outras rotas; até a SR-112 gravava 200; as exportações gravam 200), IP, aparelho e local como nas outras. `targetLabel` = "<documento>[: <alvo>] · N registro(s)[ · com <dados citados, até 5, depois "e mais N">]", ex.: "Lista de presença: HORTA · 12 registros · com CPF"; com `linhas` 0 não cita nada ("Agenda: 05/10/2026 a 11/10/2026 · 0 registros", SR-112). `details` no formato da exportação, sem campos: `{ formato: 'pdf', modelo: <nome do documento>, campos: [], escopo, filtros: [], linhas, documento: <kind>, alvo?, ids? }`. Entra no filtro "Exportações" (`action=export`) e na busca pelo alvo.
- **Frase:** `Gerou o documento "Lista de presença: HORTA · 12 registros · com CPF"`; sem o alvo (coluna "Ação" da planilha da auditoria), `Gerou o documento "Lista de presença"`. "Detalhes da exportação": "Formato: PDF; Modelo: Lista de presença; Escopo: seleção; Linhas: 12".
- Testes: `usecase/__tests__/browser-document_test.ts` e `e2e/export-documents.e2e_test.ts`.

**O que foi exportado** (`details`, decisão 006): nas exportações das fontes com montador de relatórios (com ou sem `fields`), `{ formato: 'csv'|'pdf'|'xlsx', modelo: string|null, campos: [rótulos, na ordem], escopo: 'seleção'|'com filtros'|'todos', filtros: [{ nome, valor }], linhas }`. Nas outras linhas (e no relatório de cadastros, que não tem montador), `null`. **`pdfDoNavegador`** (SR-125): o painel monta o PDF no navegador a partir do CSV de `/admin/export/:dataset` (o PDF rápido do jeito antigo, de fonte sem catálogo ou acima de 2.000 linhas, e o Relatório de cadastros) e manda `pdfDoNavegador: true` no pedido do CSV; a resposta é a mesma, e a linha sai como PDF (`details.formato: 'pdf'`, alvo "… · PDF …", frase "Exportou o relatório em PDF"). O resto do `details` (campos, escopo, filtros, linhas, modelo) é o do pedido. No relatório de cadastros, que não tinha `details`, a linha com o campo ganha `{ formato: 'pdf', modelo: null, campos: [], escopo: 'todos', filtros: [], linhas }`. O painel mostra no bloco "O que foi exportado" da linha; a planilha da auditoria tem o campo "Detalhes da exportação" (fora do padrão) com o mesmo conteúdo numa célula.

**De onde veio:**
- `ip`, `userAgent` (até 300 caracteres) e `location` "Cidade, UF, País".
- **O IP é enviado ao ipwho.is** (`lib/geoip.ts`): timeout 2 s, cache por IP, consulta depois da resposta, nunca lança.

**O que mudou** (`changes`, `lib/audit-snapshot.ts` + `lib/audit-diff.ts`):
- Lê o registro antes e depois em PATCH/PUT/DELETE de registro identificável pelo caminho.
- Guarda só os campos alterados (até 40); na exclusão, guarda os preenchidos.
- Ficam fora: `passwordHash` (vira `password: 'alterada'`), `token`, Bytes, `*Search`, `id` e as datas de controle.
- Curso (decisão 008): o snapshot leva `schedule` ("Programação": os horários ativos, cada um como "06/10 08:00–12:00 AUDITORIO", juntos por ", " e cortados em 300 caracteres como todo texto) e `seats` ("Vagas"), além das colunas; `room` é o nome da sala principal.
- Rota nova que edita um registro → acrescentar em `SNAPSHOTS`.

**Frase** (`summary`, `lib/audit-sentence.ts`):
- Rota especial por método + caminho (`SPECIAL`); as demais viram verbo + entidade com artigo pelo gênero.
- **Exportação:** em CSV, `Exportou a planilha "Pessoas: 3 registros (todos) · CSV"`; com `details.formato` `pdf` (SR-093), `Exportou o relatório em PDF "Pessoas: 4 registros (com filtros) · PDF · com CPF"`; com `xlsx` (SR-104), `Exportou a planilha do Excel "Pessoas: 3 registros (todos) · Excel"`. O PDF montado no navegador a partir do CSV (`pdfDoNavegador`, SR-125) grava `details.formato` `pdf` e sai com a mesma frase do PDF. Linha antiga ou fonte sem montador (`details` null) segue planilha. A coluna "Ação" da planilha da auditoria usa a mesma frase sem o alvo: "Exportou uma planilha", "Exportou uma planilha do Excel" ou "Exportou um relatório em PDF"; a coluna "Detalhes da exportação" diz "Formato: Excel".
- Entidade nova → `AUDIT_ENTITY_NOUNS` e o filtro "Tipo" do painel.

**Retenção** (`usecase/audit-retention.ts`, `adapter/database/audit-cleanup.ts`):
- O tempo de guarda fica em `SiteSetting['audit.retentionDays']`; 0 ou ausente = para sempre.
- A limpeza roda a reboque de uma gravação, no máximo uma vez por hora por processo, em lotes de 1000 (até 20.000).

### Notificações do sino (`notification-router.ts`, `usecase/notifications.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/notifications` | `{ unreadCount, pendingCount, events: [{ id, type, title, body, link, createdAt, read }], pending: [{ type, title, body, count, link, severity }] }` | Login |
| `PATCH` | `/admin/notifications/read` | `{ ids?: string[] }` (sem `ids` = todos os visíveis; `[]` = nenhum) → `{ updated }` | Login |

**Eventos** (`Notification`, `lib/notification-events.ts`):
- Só ações públicas ou self-service: `COURSE_REGISTRATION` (`READ_COURSE`; as duas inscrições públicas), `CONTACT_MESSAGE` (`READ_CONTACT`) e `INVITE_ACCEPTED` (`READ_USER_ADMIN`).
- O que a equipe faz no painel não gera evento.
- Publicar nunca derruba a ação (`publishSafely`).

**Visibilidade:**
- O admin vê só eventos cuja permissão está na regra dele, dos últimos 30 dias, até 50.
- A leitura é por admin (`NotificationRead`).
- Eventos com mais de 90 dias são apagados (no máximo uma vez por hora).

**O aviso acompanha o assunto (SR-210):** assunto tratado conta como lido **para todos os admins** (sai do `unreadCount`, vem com `read: true`), sem gravar nada e sem migration. A regra fica em `lib/notification-events.ts` (`NOTIFICATION_SUBJECTS`, `handledNotificationIds`); o adapter consulta o assunto pelo `entityId`, em lote (no máximo uma consulta por assunto, só com os ids, na lista e na contagem).
- `COURSE_REGISTRATION` (`entityId` = inscrição): tratado com a inscrição confirmada ou cancelada (excluir o curso ou a pessoa cancela as inscrições), ou com o curso excluído ou concluído.
- `CONTACT_MESSAGE` (`entityId` = mensagem): tratado com a mensagem lida ou excluída. Voltar a "não lida" reabre o aviso para quem não o marcou no sino.
- `INVITE_ACCEPTED`: só informativo, sem "tratado"; sai quando cada admin lê.
- O `PATCH .../read` não mudou: grava a leitura também nos de assunto tratado.

**Pendências:** calculadas na hora (`usecase/pending-notifications.ts`), nada gravado; cada grupo só com a permissão de leitura dele. "Hoje" é o dia de Brasília.

| `type` | Permissão | Quando aparece | Título |
|---|---|---|---|
| `COURSE_STARTS_TODAY` | `READ_COURSE` | curso PUBLIC/PRIVATE que começa hoje; warning com inscrição sem confirmar, info sem | "Curso começa hoje: <nome>" |
| `COURSE_START_OVERDUE` | `READ_COURSE` | curso PUBLIC/PRIVATE **com inscrição ativa** que começou antes de hoje e ainda não terminou | "Curso não iniciado no sistema: <nome>" ("Começou em DD/MM") |
| `COURSE_END_NOT_COMPLETED` | `READ_COURSE` | curso **com inscrição ativa** que terminou antes de hoje: PUBLIC/PRIVATE (nunca iniciado, até 30 dias depois do fim) ou IN_PROGRESS | nunca iniciado: "Curso terminou: confirme o início, marque a presença e conclua — <nome>"; iniciado: "Curso terminou: marque a presença e conclua — <nome>" ("Terminou em DD/MM") |
| `REGISTRATIONS_UNCONFIRMED` | `READ_COURSE` | inscrições sem confirmar nos cursos de amanhã até +7 dias (um item agregado) | "Inscrições aguardando confirmação" |
| `ROOM_BOOKINGS_TODAY` | `READ_COURSE` | reservas de sala que ocupam algum momento de hoje; link para o Painel Geral no dia | "Reservas de sala hoje" |
| `QUOTES_NOT_LAUNCHED` | `READ_MARKET_QUOTE` | dia útil, a partir das 11h, sem lançamento no dia; **não em feriado nacional** | "Cotações de hoje ainda não lançadas" |
| `GALLERY_WITHOUT_PHOTO` | `READ_BANNER` | galerias ativas sem foto | "Galerias ativas sem foto" |
| `PARTNER_WITHOUT_LOGO` | `READ_USER` | empresas parceiras sem logo | "Parceiros sem logo" |
| `MEMBERSHIP_EXPIRING` | `READ_USER` | associados ativos com validade de hoje a +30 dias | "Associações vencendo em 30 dias" |

- Curso sem inscrição ativa não cobra início nem conclusão ("Confirmar início" recusa curso sem inscrição). Curso terminado e nunca iniciado é **um item só**: o mesmo `type` antes e depois de "Confirmar início".
- Até 10 itens por tipo de curso; warning antes de info.
- **Feriados nacionais** (`lib/feriados.ts`, `isNationalHoliday`, função pura): 01/01, 21/04, 01/05, 07/09, 12/10, 02/11, 15/11, 20/11 e 25/12, mais Carnaval (segunda e terça), Sexta-feira Santa e Corpus Christi, contados da Páscoa.
- "Cadastros incompletos" saiu do sino (SR-210): o cartão do Painel Geral usa `GET /admin/users?incompleteRegistration=true`.

### Painel Geral (`dashboard-router.ts`)
| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/dashboard/stats` | números do painel, só os blocos que a regra deixa ver (o resto é **omitido**, não 403) | Login |

```
READ_COURSE       courses: { total, public, private, unpublished, inProgress, completed }, totalRooms,
                  registrations: { last30Days, pendingConfirmation }, coursesStartingIn7Days,
                  totalRegistrations, registrationsLast30Days (nomes antigos, mantidos)
READ_USER         totalUsers (pessoas ativas, não só associados), membershipsExpiring30Days
READ_USER_ADMIN   totalAdmins
READ_CONTACT      unreadMessages
READ_MARKET_QUOTE quotesToday: { launched, period: MORNING | AFTERNOON | null, holiday }
```

- "Hoje" é o dia em Brasília (`brasiliaToday`).
- `pendingConfirmation` = inscrições ativas sem confirmar em cursos que não terminaram.
- `membershipsExpiring30Days` usa a mesma consulta do sino.
- `quotesToday.holiday` (SR-210, campo novo que só acrescenta): `true` quando hoje (Brasília) é feriado nacional, pela mesma regra do sino (`isNationalHoliday`, `lib/feriados.ts`). Vem sempre junto do bloco, inclusive com `launched: true`; o painel usa para não cobrar as cotações no feriado. Quem não lê o campo continua funcionando.
- O calendário do painel é `GET /admin/room-schedule`.

### Financeiro (`finance-router.ts`, `http/controllers/finance-controller.ts`)
Valores sempre em **centavos** (`Int` > 0). Lançamento sem `type` = "só nota": fica fora de saldo, totais e gráficos.

| Método | Path | O que faz | Auth |
|---|---|---|---|
| `GET` | `/admin/finance/categories[?all=true]` | categorias (sem `all`, só as ativas) | `READ_FINANCE` |
| `POST` · `PATCH` · `DELETE` | `/admin/finance/categories[/:id]` | `{ name, type: IN\|OUT, color?, active?, order? }` → 201 · `{ message }` · 204 (soft) | `CREATE_` · `UPDATE_` · `DELETE_FINANCE` |
| `GET` · `POST` · `PATCH` · `DELETE` | `/admin/finance/accounts[/:id]` | caixas `{ name, color?, active?, order? }` (mesmo padrão) | `READ_` · `CREATE_` · `UPDATE_` · `DELETE_FINANCE` |
| `GET` | `/admin/finance/transactions` | paginada; filtros e `orderBy` abaixo; traz `totals`; com `fields`, também `columns` e `cells` (abaixo) | `READ_FINANCE` |
| `GET` | `/admin/finance/transactions/next-number` | `{ next }`: o próximo Nº automático (o maior + 1, contando excluídos). Só informativo, não reserva | `READ_FINANCE` |
| `POST` | `/admin/finance/transactions` | criar lançamento, com `number?` → 201 (a linha, com o `number`); número em uso → 409; mês fechado → 409 | `CREATE_FINANCE` |
| `PATCH` · `DELETE` | `/admin/finance/transactions/:id` | editar (aceita `number`) → `{ message, transaction }` (a linha como ficou) · excluir (soft) → 204; número em uso → 409; mês fechado → 409 | `UPDATE_` · `DELETE_FINANCE` |
| `POST` | `/admin/finance/transfers` | transferência entre caixas → 201 `{ message, transactions: [saída, entrada] }`, com dois números seguidos; mês fechado na origem ou no destino → 409 | `CREATE_FINANCE` |
| `POST` | `/admin/finance/transactions/:id/attachments` | comprovante (multipart: PDF, JPG, PNG, WEBP até 15 MB) → 201 `{ id, filename, mimeType, size, createdAt }` | `UPDATE_FINANCE` |
| `GET` · `DELETE` | `/admin/finance/attachments/:attachmentId` | baixar (inline) · apagar de verdade | `READ_FINANCE` · `UPDATE_FINANCE` |
| `GET` | `/admin/finance/summary?from&to` | resumo (abaixo) | `READ_FINANCE` |
| `GET` · `POST` · `PATCH` · `DELETE` | `/admin/finance/recurrences[/:id]` | molde do lançamento mensal | `READ_` · `CREATE_` · `UPDATE_` · `DELETE_FINANCE` |
| `POST` | `/admin/finance/recurrences/generate` | gera o que falta até o mês atual, pulando mês fechado → `{ created }`. Só deixa linha na Auditoria se gerou algo (abaixo) | `CREATE_FINANCE` |
| `GET` · `POST` · `PATCH` · `DELETE` | `/admin/finance/payment-methods[/:id]` | formas de pagamento | `READ_` · `CREATE_` · `UPDATE_` · `DELETE_FINANCE` |
| `GET` | `/admin/finance/closings[?accountId&year]` · `/admin/finance/closings/preview?accountId&month` | fechamentos `[{ id, accountId, month, expectedBalanceCents, countedBalanceCents, differenceCents, notes, closedAt, closedByAdminId }]` · prévia do mês | `READ_FINANCE` |
| `POST` | `/admin/finance/closings` | fechar o mês `{ accountId, month, countedBalanceCents, notes? }` → 201 (o fechamento); já fechado → 409 | `CREATE_FINANCE` |
| `DELETE` | `/admin/finance/closings/:id` | **reabrir o mês** → 204; inexistente → 404 | `DELETE_FINANCE` |

**CSV dos lançamentos:** sai por `GET`/`POST /admin/export/finance-transactions` (ver Exportação), com os mesmos filtros e `orderBy` da lista: o padrão são as 13 colunas de sempre, com "Nº" primeiro (vazia sem número) e "Nome / Razão social", "CNPJ / CPF" e "Nº anterior" (`empenho.numero`) depois da "Descrição"; o arquivo é `lancamentos-AAAA-MM-DD.csv`, fica na Auditoria e tem os limites de 20.000 linhas e 30 por minuto. A rota antiga `GET /admin/finance/transactions/export` foi **apagada na SR-119** (404, o front não a chamava mais desde a decisão 006).

**Lançamento:** `{ number?, type?: IN|OUT|null, amountCents, date, description, method?, notes?, categoryId?, accountId?, empenho? }`.

**Nº do lançamento** (`number`, decisão 005, SR-064; regra em `lib/finance-number.ts`, trava em `finance-adapter.ts`):
- Uma sequência só, para entrada, saída e "só nota", que nunca recomeça. Único para sempre: o índice `FinancialTransaction_number_key` é **cheio**, conta os excluídos, de propósito (uma nota impressa não pode passar a ter o número de outra). É o contrário do padrão de soft-delete do projeto.
- **Automático** (sem `number` no `POST`): o maior que existe + 1, contando os excluídos; começa em 1. Não é "o próximo livre": nunca preenche buraco.
- **Digitado** (`number`, inteiro ≥ 1): aceito se nenhum lançamento usa, nem excluído. Abaixo do próximo (um buraco), a sequência não muda; acima, ela continua dele (digitar 5000 faz o próximo automático ser 5001). A confirmação do salto é da tela.
- **Número em uso** → **409** `{ error: "O número 123 já é de outro lançamento." }` ou `"O número 123 já é de um lançamento excluído."` (`FinanceNumberInUseError`), e nada é gravado.
- **Edição:** `PATCH` aceita `number` com as mesmas regras; manter o próprio número não é conflito. `null`, 0, negativo, fracionado ou texto → 400 (o número não se apaga). Perna de transferência continua sem edição.
- **Transferência:** sempre automática, dois números seguidos, a saída com o menor. `number` no corpo é ignorado.
- **Recorrência:** sempre automática, um número por mês gerado.
- **"Repetir"** do painel é um `POST` comum: ganha o próximo automático.
- **Trava** (`lockFinanceNumbers`): os quatro caminhos que dão número (`createTransaction`, `updateTransaction` com `number`, `createTransfer` e `createRecurrenceTransaction`) rodam numa transação que começa por `pg_advisory_xact_lock(hashtext('finance-transaction-number'))`, leem o maior e gravam. Lançamentos gravados ao mesmo tempo nunca repetem número (E2E com dez em paralelo). Se mesmo assim o índice recusar (gravação fora da trava), a resposta é o mesmo 409.
- Vem em toda resposta que traz o lançamento: a lista (`data[]`), a criação, a edição (`transaction`) e a transferência (`transactions`). `null` só sobra nos excluídos antes da numeração, que não aparecem em lugar nenhum.
- **Numeração dos que já existiam** (migrations `…_number_fill`, ida A, e `…_number_fill_again`, ida B, a mesma consulta): só os ativos, por `date`, depois `createdAt`; no empate, saída e "só nota" antes da entrada; por fim o `id`. As duas pernas de uma transferência ficam juntas, saída e depois entrada, na posição do `createdAt` da saída (o Prisma grava a entrada alguns milissegundos depois). Só escreve na coluna `number`, só onde ela está vazia, e continua do maior.
- **Auditoria:** o rótulo do lançamento (edição, exclusão, comprovante) é "nº 123 — descrição" (`financeTransactionLabel`); a frase fica `Editou o lançamento "nº 123 — Compra de adubo"`. Na **edição** do lançamento o título usa o Nº e a descrição de **depois** (relidos no `onResponse`, `lookupEditedTransactionLabel`) e, se o Nº mudou, cita o antigo: `Editou o lançamento "nº 250 (antes nº 301) — Compra de adubo"`; exclusão e comprovante seguem com o estado de antes. A correção do Nº aparece em `changes` como `{ field: "number", before: 12, after: 15 }` (o painel mostra o rótulo "Nº"). Criar cita o número também: `Criou o lançamento "nº 123 — Compra de adubo"`. O número automático só existe depois de gravar, então o rótulo vem da resposta 201 (`onSend` em `audit-hooks.ts`, `createdTransactionLabel`), e não do corpo. Linhas antigas, sem rótulo, seguem "Criou um lançamento".
- O `empenho.numero` não muda de lugar: é o "Nº anterior" (sistema antigo ou nota em papel), entra na busca e no CSV.
- **Datas e meses do Financeiro** (`usecase/finance-dates.ts`, SR-055): `date` do lançamento e da transferência e os filtros `from`/`to` (lista, CSV, resumo) só aceitam ano de 1900 a 2999. Fora disso, ou texto que não é data → 400 "Data inválida: use um ano entre 1900 e 2999." (nos filtros, "Parâmetro inválido: from"). Os meses `AAAA-MM` (recorrência e fechamento) também: "Mês inválido (use AAAA-MM, com ano entre 1900 e 2999)". Antes, ano 0 dava 500, e "0026-01" no início de uma recorrência fazia a geração falhar toda vez que a tela abria.
- `empenho` é a Nota de Empenho, JSON ou null: `numero, notaFiscal, nomeFantasia, razaoSocial, cnpjCpf, inscricaoEstadual, endereco, bairro, cep, cidade, uf, telefone, banco, conta, agencia, cheque, descontoCents, usuarioId, empresaId`.
- Recusas → 400:
  - categoria sem tipo no lançamento;
  - categoria de outro tipo, inexistente ou excluída ("Categoria inválida");
  - caixa inexistente ou excluído ("Caixa inválido").
- Mês fechado no caixa → 409 (ver "Mês fechado trava").
- Perna de transferência não se edita → 400 "Transferências não podem ser editadas — exclua e refaça."; excluir uma perna apaga as duas.
- `method` é texto livre; `payment-methods` é só a lista que o painel oferece.

**Transferência:** `{ fromAccountId, toAccountId, amountCents, date, description?, method? }`.
- Origem igual ao destino → 400.
- Cria OUT e IN com o mesmo `transferId`, numa transação, com dois números seguidos (a saída com o menor).
- Fica fora de receita e despesa, mas conta no saldo de cada caixa.

**Listagem:**
- Filtros `from`, `to` (inclui o dia inteiro), `type`, `categoryId`, `accountId`, `method` (sem diferenciar maiúsculas), `excludeTransfers` (SR-135, abaixo), `search` (descrição **ou** razão social / nome fantasia da Nota de Empenho, sem diferenciar maiúsculas nem acento; **ou** o CNPJ/CPF da Nota de Empenho, com ou sem pontuação; **ou** o Nº e o "Nº anterior", abaixo). Vale para a lista, os totais e o CSV.
- **Nº na busca** (decisão 005):
  - termo só de dígitos (aparado): acha também o `number` **igual** ("0045" acha o nº 45) e o "Nº anterior" (`empenho.numero`) igual **sem contar os zeros à esquerda** ("45" acha "0045", mas não "1450" nem "045/2024"). A descrição continua por "contém";
  - outro termo: acha também o "Nº anterior" que **contém** o termo, sem diferenciar maiúsculas nem acento ("ne-2024" acha "NE-2024/7").
- O fornecedor e o "Nº anterior" são achados por SQL (`idsByEmpenho` em `finance-adapter.ts`): `immutable_unaccent_lower` sobre `empenho->>'razaoSocial'`/`'nomeFantasia'`/`'numero'`, os dígitos de `empenho->>'cnpjCpf'` (`regexp_replace`) e `ltrim(btrim(empenho->>'numero'), '0')` para o igual.
- CNPJ/CPF (SR-056) só entra quando o termo parece documento (números e `.-/()+`, a mesma regra da busca de pessoas, `docDigitsOf` em `list-filters.ts`) e tem 3 ou mais dígitos. Compara só os dígitos dos dois lados: "12.345.678/0001-90", "12345678000190" e "0001-90" acham o mesmo empenho, gravado com ou sem pontuação.
- **Ordem** (`orderBy`, lista e CSV): `date` (padrão, data desc e o mais novo primeiro) ou `number` (Nº desc, sem número por último). Outro valor → 400.
- **`excludeTransfers`** (SR-135; `true`/`false` na query, outro valor → 400 "Parâmetro inválido: excludeTransfers"): `true` tira as duas pernas das transferências entre caixas (`transferId` não nulo) da lista, do `total` (e das páginas) e dos `totals`; `false`, vazio ou ausente não muda nada. É um `where.transferId = null` em `buildWhere` (`finance-adapter.ts`), por isso a exportação dos lançamentos (mesma consulta) o aceita igual, ver Exportação. Só a lista e a exportação: resumo, fechamentos e recorrências não o leem.
- `totals: { incomeCents, expenseCents }` somam todos os filtrados, sem transferências nem "só nota" (a regra já era essa; o filtro acima só tira as linhas).
- Filtro com formato inválido → 400 "Parâmetro inválido: <campo>" (vale também para resumo, exportação e fechamentos).
- **Colunas do catálogo** (`fields`, decisão 007, SR-149; `usecase/export/visoes.ts`): a tela de Lançamentos mostra as colunas da visão. `fields` = chaves do catálogo de `finance-transactions` (o mesmo de `GET /admin/export/finance-transactions/catalog`), separadas por vírgula, **na ordem das colunas**, de 1 a 80, sem repetir. Com `fields`, a resposta é a de sempre (`data`, `total`, `page`, `limit`, `totalPages`, `totals`; o lançamento inteiro, para as ações) **mais** `columns: [{ key, label, type, weight, privacy }]` (na ordem pedida; `weight` = a largura do PDF) e, em cada linha de `data`, `cells: string[]` (uma por coluna, na ordem de `columns`). As células saem do **mesmo catálogo e da mesma função de célula** da exportação, como no PDF: sem o `'` contra fórmula, telefone e CEP com máscara, data dd/mm/aaaa, dinheiro "1.234,56", sim/não "Sim"/"Não", vazio `""`. O `ordinal` (Nº de ordem) conta a lista inteira: começa em `(page − 1) × limit + 1`; `signature` sai `""`. Erros 400 (os textos da exportação): "Escolha pelo menos um campo." (`fields=` vazio), "Campo desconhecido: <chave>.", "Campo repetido: <rótulo>.", "No máximo 80 campos por relatório."; 403 "Sem permissão para exportar: …" para campo com permissão própria (hoje nenhum nesta fonte). **Sem `fields`, a resposta é exatamente a de antes** (sem `columns` nem `cells`). Ver a lista, com ou sem `fields`, não grava linha na auditoria. Os filtros dos lançamentos ficam em `usecase/finance-filters.ts` (`financeFiltersSchema`, `endOfDay`), para a lista e a fonte da exportação não se importarem em ciclo. Testes: `usecase/__tests__/visoes_test.ts` e `e2e/visoes.e2e_test.ts`.

**Resumo** → `{ balanceAllTimeCents, periodInCents, periodOutCents, periodResultCents, byCategory, byMonth, byAccount }`.
- Sem `from`, são os últimos 12 meses.
- "Só nota" fica fora também do saldo por caixa (`byAccount`), então a soma das caixas fecha com `balanceAllTimeCents`.
- Excluir categoria ou caixa é soft e não é barrado por lançamentos. O saldo de caixa excluído cai em "Sem caixa".

**Recorrência** (`FinanceRecurringTransaction`):
- Meses são `"AAAA-MM"` (`startMonth`, `endMonth?`, `lastGeneratedMonth?`). `dayOfMonth` vai de 1 a 31; no mês mais curto, vale o último dia.
- A geração roda quando a tela abre e é idempotente (unique `(recurringId, recurringMonth)`), com teto de 120 meses por rodada.
- **Auditoria da geração** (SR-079): como a tela chama a rota toda vez que abre, `created: 0` não grava linha nenhuma (antes saía "Criou um registro" a cada abertura) e também não escreve no banco. Com `created > 0`, a linha é `Gerou 4 lançamentos recorrentes (INTERNET (2), LUZ (2))` (uma recorrência só: `Gerou 3 lançamentos recorrentes (ALUGUEL)`); o texto vem de `generatedAuditLabel`, e o use case devolve `generated` (por recorrência) além de `created`, que o controller não repassa na resposta. A entidade segue "Outro".
- Só o P2002 desse índice quer dizer "mês já gerado" (`isRecurrenceMonthTaken`, pelo índice em `uniqueViolationTarget`). Colisão de Nº, ou outro erro, sobe como erro (409 genérico do `apiErrorHandler`). A tentativa que falha não gasta número.
- Pausar é `PATCH { active: false }`. **Reativar** (`active: true` numa pausada) pula os meses da pausa: o use case põe `lastGeneratedMonth` no mês anterior ao atual, e ela volta a lançar a partir do mês atual. Pausar e reativar no mesmo mês não pula nada. Os lançamentos já gerados não mudam. `lastGeneratedMonth` nunca vem do corpo.
- **Mês fechado** no caixa da recorrência não recebe lançamento. A geração segue para os meses seguintes, mas o marcador para antes do mês fechado: as próximas rodadas voltam a tentar esse mês e lançam quando ele for reaberto.
- Excluir é soft-delete do molde.

**Formas de pagamento:** nome em caixa alta e único.

**Fechamento** (`FinanceMonthlyClosing`, único por caixa e mês):
- Esperado = abertura + entradas − saídas, recalculado no servidor; `differenceCents` = contado − esperado.
- **Reabrir** é `DELETE /admin/finance/closings/:id` (`DELETE_FINANCE`): apaga a linha do fechamento, sem tocar nos lançamentos, e libera de novo o mês.
- **Auditoria:** entidade "Fechamento de caixa", com o rótulo "MM/AAAA · CAIXA". Fechar → "Fechou o mês "10/2026 · BANCO""; reabrir → "Reabriu o mês "10/2026 · BANCO"", com os valores que estavam fechados em `changes` (mês, caixa, esperado, contado, diferença, observação, quem fechou e quando).

**Mês fechado trava** (SR-054, decidido em 30/10; `usecase/finance-closed-month.ts`). A trava é por **caixa e mês**, como o fechamento:
- Com o mês M fechado no caixa C, os lançamentos de C com data em M não podem ser criados, editados (nenhum campo) nem excluídos. Também não dá para mover um lançamento para dentro ou para fora de (C, M), pela data ou pelo caixa.
- Transferência: criar com data em M é recusado se M está fechado na origem **ou** no destino. Excluir uma perna é recusado se qualquer uma das duas está num mês fechado; nenhuma sai.
- Recusa → **409** `{ error: "O mês 10/2026 está fechado no caixa \"BANCO\". Reabra o mês para mudar lançamentos dele." }` (`ClosedMonthError`, um `BusinessRuleError`), e nada é gravado. Vale para `POST`/`PATCH`/`DELETE /admin/finance/transactions[/:id]` e `POST /admin/finance/transfers`. Quando mais de um mês está fechado, a mensagem cita o mais antigo.
- O mês do lançamento é o da data em UTC (`date.toISOString().slice(0, 7)`), o mesmo relógio do cálculo do fechamento (`monthRange`). O painel manda `"AAAA-MM-DD"`.
- Fica de fora: lançamento sem caixa (não entra em fechamento nenhum), o mesmo mês em outro caixa e os comprovantes (anexar e remover continuam livres).
- As respostas não ganharam campo novo: o painel sabe o que está fechado por `GET /admin/finance/closings` (pares `accountId` + `month`).

## Modelos

Nomes como estão no `prisma/schema.prisma` (alguns em minúsculas). Detalhe de cada coluna: o schema.

| Modelo | Campos principais |
|---|---|
| `UserData` | pessoa: id, name, email?, phone, phone2/phone3, cpf? (só dígitos; único entre ativos), rg, rgIssuer, rgIssuedAt, birthDate, nickname, avatar, maritalStatus, gender, ethnicity, educationLevel, birthPlace, nationality, driverLicense(+Category), functionalCategory, specialNeeds, memberClassification, memberType, cadPro[] (até 5), familyIncome, boardPosition, boardMember, memberStatus, memberSince, membershipValidUntil, memberNotes, memberNotesNumber, primaryPropertyId (sem FK), nameSearch, isDeleted |
| `UserAdmin` | id, username (único entre ativos), passwordHash, userDataId (único, inclusive entre os excluídos), rulesId (FK), dashboardPrefs (Json?), isDeleted |
| `Rule` | id, name, description, permissions (Permission[]) |
| `AdminInvite` | id, token (único), userDataId e rulesId (sem FK), expiresAt, usedAt (null = pendente) |
| `UserInstructor` | id, userDataId (único), bio, linkedin, instagram, facebook, isDeleted |
| `UserRelation` | id, sourceId, targetId (FK→UserData), label |
| `Property` | id, userDataId? **ou** companyId? (CHECK de um dono só), name, registration, addressId |
| `Address` | id, type (URBAN/RURAL), city, state, zipCode, street, number, neighborhood, complement, notes, localityName, road, km, lot, section |
| `Company` | id, name, tradeName, cnpj (único entre ativas), stateRegistration, type, phone(2/3), email, website, notes, addressId (sede), isPartner, partnerUrl, partnerLogo, partnerOrder, primaryPropertyId, nameSearch/tradeNameSearch, isDeleted |
| `CompanyMember` | id, companyId, userDataId, title — único por (empresa, pessoa) |
| `PublicContact` | id, userDataId (único, cascade), title, order |
| `BoardTerm` | gestão da diretoria (decisão 009): id, name, startDate, endDate (data pura; CHECK `BoardTerm_dates`: fim ≥ início), isPublished, isDeleted |
| `BoardMember` | id, termId (FK→BoardTerm), userDataId (FK→UserData), section (grupo, lista fixa em `lib/board-sections.ts`), position?, isSubstitute, showPhoto, order, isDeleted — único entre os ativos por (gestão, grupo, pessoa) |
| `PublicDocument` | documento do site (decisão 012): id, category (lista fixa em `lib/document-categories.ts`), title, description?, validFrom?, validUntil? (data pura; CHECK `PublicDocument_validity`: fim ≥ início), registrationNumber?, protocolDate?, isPublished, createdById?/updatedById? (UserAdmin.id, sem FK), isDeleted |
| `PublicDocumentFile` | o PDF do documento (1:1): id, documentId (único, FK→PublicDocument), originalName, size, sha256, data (Bytes), uploadedById? — sem soft-delete; a troca regrava a linha |
| `UnimedBeneficiario` | id, userDataId (único), dataAdesao, tipoMovimento, tipoDependente, grauDependencia, cns, nomeMae, profissao, plano, matricula, empresa, contratante, titularId (UserData.id, sem FK), motivo, obs, createdBy, isDeleted |
| `Convenio` | id, slug (único), name, title, subtitle, intro, logoUrl, priceLabelHeader, priceValueHeader, priceRows (Json), priceNote, documentsTitle, documents (Json), highlightsTitle, highlights (Json), aboutTitle, aboutText, isActive, order — sem soft-delete |
| `course` | id, name, nameSearch, description, roomId? (FK, a sala principal, derivada da programação; null = nenhum horário em sala), seats? (vagas; null = capacidade da sala principal; CHECKs `course_seats_positive` e `course_seats_or_room`: vagas ou sala), startTime, endTime (o primeiro início e o último término da programação), status, price (Float), workloadHours, bannerUrl, bannerThumbUrl, eventNumber, minStudents, preEnrolled, waitlist, registrationDeadline, observations, isDeleted |
| `CourseInstructor` | id, courseId, instructorId (FK→UserInstructor), title, category, isDeleted — único por (instrutor, curso) |
| `CoursePhoto` | id, courseId, url, caption, isDeleted |
| `CourseSession` | um horário da programação do curso (decisão 008, SR-162): id, courseId (FK), startTime, endTime (hora de parede; CHECK `CourseSession_time_order` fim > início e `CourseSession_same_day` no mesmo dia, no máximo à meia-noite seguinte), roomId? (FK→room) **ou** externalPlaceId? (FK→ExternalPlace) (CHECK `CourseSession_one_place`: exatamente um), isDeleted. FKs `Restrict`. Índices (roomId, startTime) e (courseId, startTime). Migrations em Cursos, "Programação, sala principal e vagas". Gravado só pelo `saveWithSchedule` |
| `ExternalPlace` | local fora do Sindicato onde acontece parte de um curso (decisão 008, SR-162): id, name, nameSearch (trigger `ExternalPlace_fill_search`; único entre os ativos, índice parcial `ExternalPlace_nameSearch_active_key`), description? (texto livre, aparece no site), isDeleted |
| `courseUserRegistration` | id, courseId, userDataId, confirmed, attended (null/true/false), notes? (observação da equipe, até 500), isDeleted — única ativa por (curso, pessoa) |
| `registrationFicha` | id, registrationId (único, cascade), data (Bytes), filename, mimeType |
| `room` | id, name (único entre ativas), description, maxCapacity, addressId, isDeleted |
| `RoomBooking` | id, type (EVENT/MEETING), title, titleSearch, description, publicOnSite, publicDescription, roomId (cascade), startTime, endTime (CHECK fim > início), responsibleUserDataId (SetNull), responsibleName, seriesId, isDeleted |
| `News` | id, title, content, summary, bannerUrl, status, publishedAt, publishAt, isDeleted |
| `Banner` | id, title, subtitle, imageUrl, active, order, buttons (Json), startDate, endDate, isDeleted |
| `GalleryAlbum` / `GalleryPhoto` | álbum: id, title, description, linkUrl, isActive, order · foto: id, albumId (cascade), url, storageKey, caption, order |
| `ContactMessage` | id, name, email, phone, subject, message, read, isDeleted |
| `SiteSetting` | key, value |
| `MarketQuote` | id, label (único), value (texto pronto), priceCents, unit, period, variation, referenceDate, isActive, order |
| `MarketQuoteHistory` | id, marketQuoteId, value, numeric, referenceDate, period — único por produto, dia e período |
| `AuditLog` | id, actorId (sem FK), method (POST/PATCH/PUT/DELETE/EXPORT/LOGIN/LOGIN_FAILED/LOGIN_BLOCKED), path, entity, targetLabel, statusCode, ip, userAgent, location, changes (Json), details (Json?, o que foi exportado), createdAt |
| `ReportTemplate` | modelo de relatório da equipe (SR-114): id, dataset, name (único por conjunto entre os ativos, sem diferenciar maiúsculas: índice parcial), fields (String[], chaves do catálogo na ordem das colunas), format? (csv/pdf/xlsx), confirmed? (só inscrições), filters? (Json, os filtros da visão da lista, decisão 007, SR-149; migration `20261118120000_report_template_filters`, que só acrescenta a coluna), createdById e updatedById? (UserAdmin.id, sem FK), isDeleted — sem dono: é da equipe |
| `Notification` / `NotificationRead` | evento: id, type, title, body, link, permission, entityId · leitura: notificationId (cascade), adminId, readAt — única por (evento, admin) |
| `FinancialCategory` | id, name, type, color, active, order, isDeleted |
| `FinancialAccount` | id, name, color, active, order, isDeleted |
| `FinancialTransaction` | id, number? (Nº do lançamento; único, inclusive entre os excluídos), type? (null = só nota), amountCents, date, description, method, notes, categoryId?, accountId?, transferId, createdBy, recurringId (SetNull), recurringMonth, empenho (Json?), isDeleted — único por (recurringId, recurringMonth) |
| `FinancialAttachment` | id, transactionId (cascade), data (Bytes), filename, mimeType, size |
| `FinanceRecurringTransaction` | id, type, description, amountCents, dayOfMonth, startMonth, endMonth, lastGeneratedMonth, paymentMethod, notes, active, categoryId?, accountId?, isDeleted |
| `FinancePaymentMethod` | id, name (único), active, order, isDeleted |
| `FinanceMonthlyClosing` | id, accountId (cascade), month, expectedBalanceCents, countedBalanceCents, differenceCents, notes, closedAt, closedByAdminId — único por (caixa, mês) |

## Enums

| Enum | Valores |
|---|---|
| `CourseStatus` | `PUBLIC`, `PRIVATE`, `UNPUBLISHED`, `IN_PROGRESS`, `COMPLETED` |
| `NewsStatus` | `PUBLISHED`, `UNPUBLISHED` |
| `BookingType` | `EVENT`, `MEETING` |
| `QuotePeriod` | `MORNING`, `AFTERNOON` |
| `FinancialType` | `IN`, `OUT` |
| `CompanyType` | `PRIVATE`, `PUBLIC` |
| `MaritalStatus` | `SINGLE`, `MARRIED`, `DIVORCED`, `WIDOWED`, `DOMESTIC_PARTNERSHIP` |
| `Gender` | `MALE`, `FEMALE`, `OTHER` |
| `Ethnicity` | `WHITE`, `BLACK`, `MIXED`, `ASIAN`, `INDIGENOUS` |
| `EducationLevel` | `NO_FORMAL_EDUCATION`, `INCOMPLETE_PRIMARY`, `COMPLETE_PRIMARY`, `INCOMPLETE_SECONDARY`, `COMPLETE_SECONDARY`, `INCOMPLETE_HIGHER`, `COMPLETE_HIGHER`, `POSTGRADUATE` |
| `MemberStatus` | `ACTIVE`, `INACTIVE` |
| `AddressType` | `URBAN`, `RURAL` |
| `Permission` | os 40 de "Autenticação e permissões" |

## Adapters (`src/adapter/database/`)

Todos recebem o `PrismaClient` e implementam o port de mesmo nome em `src/ports/external/`:
- `createAddressAdapter`, `createAdminInviteAdapter`, `createBannerAdapter`, `createBoardAdapter`, `createCompanyAdapter`, `createContactMessageAdapter`, `createConvenioAdapter`;
- `createCourseAdapter`, `createDashboardAdapter`, `createExportAdapter`, `createExternalPlaceAdapter`, `createFinanceAdapter`, `createGalleryAdapter`, `createInstructorAdapter`;
- `createMarketQuoteAdapter`, `createNewsAdapter`, `createNotificationAdapter` e `createNotificationPublisher` (os dois em `notification-adapter.ts`), `createPendingNotificationsAdapter`;
- `createPropertyAdapter`, `createPublicContactAdapter`, `createPublicDocumentAdapter`, `createRegistrationAdapter`, `createReportTemplateAdapter`, `createRoomAdapter`, `createRoomBookingAdapter`, `createRuleAdapter`;
- `createSiteSettingsAdapter`, `createUnimedAdapter`, `createUserAdminAdapter`, `createUserDataAdapter` (`user-data.ts`), `createUserMergeAdapter` e `createUserRelationAdapter`.

Storage: `createStorageAdapter()` (`adapter/storage/factory.ts`) devolve o `SupabaseStorageAdapter`, que lê `SUPABASE_URL` e `SUPABASE_SECRET_KEY`.

Helpers que não são adapters:
- `list-filters.ts`: `build*Where` e `searchKey`, compartilhados com as exportações;
- `prisma-errors.ts`: `semRegistro`;
- `audit-cleanup.ts`.

## Rota nova: o caminho

1. **Port** em `ports/external/foo-repository.ts` e **adapter** em `adapter/database/foo-adapter.ts` (`createFooAdapter(prisma)`, `semRegistro` no `catch`).
2. **Use case** em `usecase/`: valida com Zod (`safeParse`, nunca `parse`) e devolve `{ error?, ...resultado }`.
3. **Controller** em `http/controllers/`: não confere permissão (a rota declara); quem chamou é `adminOf(request)`. Responde com `errorToStatus`.
4. **Router** em `http/router/`: `config: { auth: requires('X') }` (ou `publicRoute()`, `loggedIn()`, `requiresFrom`) e schema Swagger com `tags`, `summary`, `description`, `body`/`params`/`querystring` e `response`. O `security` e a permissão na descrição saem da declaração, e os inteiros de entrada ganham o limite do int4 sozinhos. Registrado em `http/register-routers.ts`, o que já vale para o servidor e para os E2E.
5. **Auditoria:** rota que edita um registro → `SNAPSHOTS` (`lib/audit-snapshot.ts`); ação diferente de criar/editar/excluir → `SPECIAL` (`lib/audit-sentence.ts`); entidade nova → `AUDIT_ENTITY_NOUNS`.
6. **Permissão nova** → enum no schema + migration que a concede (ver Autenticação).
7. **Testes:** unitário do use case e, para rota protegida, E2E com 401 sem token e 403 sem a permissão.
8. **Este arquivo:** a linha da rota no mesmo commit.

**Upload:** `const data = await request.file(); const buffer = await data.toBuffer();`. O multipart tem limite de 15 MB (`index.ts`); acima disso → 413/400 "Arquivo excede o limite permitido.". Imagem pública nova: `validateImageUpload` + `toJpeg` (`lib/image-upload.ts`).

## Swagger

- `http://localhost:3000/docs`. Fora de produção sempre sobe; em produção, só com `ENABLE_DOCS=true`.
- Rotas protegidas: login em `POST /auth/login`, depois **Authorize** com o token.
- O `security` (`bearerAuth`) e a linha "Exige: …" no fim da descrição saem do `config.auth` da rota (`documentAuth` em `http/lib/route-auth.ts`); não escreva à mão.

## Comandos, testes e CI

```bash
npm run dev                # tsx watch
npm run build              # tsc (tsconfig.build.json)
npm run start              # node dist/index.js
npm run lint               # eslint src/
npx tsc --noEmit           # tipos
npm run test:run           # unitários
npm run test:e2e           # E2E (banco local, ver abaixo)
npm run prisma:migrate     # criar/aplicar migration (dev)
npm run prisma:generate    # regenerar o client
```

**E2E:**
- Rodam num Postgres **local** e descartável: o setup recusa host que não seja localhost.
- Aplicam as migrations com `migrate deploy` e limpam as tabelas entre os arquivos.
- O banco vem do `DATABASE_TEST_URL` do comando; sem ele, do `.env.test`. Testes e migrations vão para o mesmo banco, então cada chat pode usar o seu.
- O app dos E2E não registra o rate limit; para testar limites, use `createTestApp(prisma, { rateLimit: true })`.
- O multipart do app dos E2E tem o mesmo limite do servidor, 15 MB por arquivo (até a SR-191 era o padrão do plugin, 1 MB).

**CI** (`.github/workflows/ci.yml`, em `main` e `staging`):
- Roda lint, tsc, unitários, "Schema × migrations" e E2E, com Postgres 16.
- "Schema × migrations" faz `migrate deploy` num banco vazio e depois `prisma migrate diff --exit-code` contra o `schema.prisma`. Qualquer diferença deixa o CI vermelho, inclusive um DEFAULT que só exista no banco.
- Mexeu no `schema.prisma`? A migration tem de levar o banco exatamente a ele.

**Deploy:** o `Dockerfile` roda `npx prisma migrate deploy` ao subir, antes do servidor. Migration que falha em produção derruba o deploy; dado ruim antigo precisa ser tratado na própria migration.
