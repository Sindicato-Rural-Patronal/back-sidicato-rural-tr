# Histórico do backend

O que mudou e por quê. As regras que valem hoje estão no `CLAUDE.md`. Este arquivo serve para entender de onde veio uma regra ou um dado estranho no banco. As entradas mais novas ficam no topo.

## 09/12/2026: SR-167, correções da ida 2 antes da subida

- **Duas abas gravando o mesmo curso duplicavam horários.** O plano era montado com os horários lidos fora da transação: dois `PATCH` iguais acrescentando o mesmo horário criavam dois, e num local externo nem havia trava de sala. Agora a gravação trava primeiro a linha do curso (antes das salas e das vagas) e confere que os horários ativos são os que o plano leu; se outra tela gravou no meio, responde 409 pedindo para recarregar, sem gravar nada. A trava também pega o curso excluído no meio (404), e a exclusão passou a gravar a linha do curso primeiro, na mesma ordem.
- **Limites só para o que cresce.** Os 500 horários e os 366 dias valiam para a lista inteira: um curso convertido acima deles não podia ser editado nem para trocar o nome. Agora só barram a lista que aumenta ou o período que fica maior.
- **Mensagens.** O "E mais N horários com conflito" contava pares horário × ocupante; agora conta horários, e cada horário sai uma vez. A reserva mostra o horário até a meia-noite como "19:00–24:00".
- **Remediação.** Ficou escrito no `CLAUDE.md` que uma remediação depois da ida 2 filtra pelos ids da consulta 6: a regra geral do passo (b) apagaria a programação dos cursos com sala e sítio.

## 09/12/2026: SR-163, programação dos cursos, ida 2 (decisão 008)

- **O código passa a ler e gravar a programação.** `POST`/`PATCH /courses` aceitam `schedule` e `seats`; o curso é gravado pelo `saveWithSchedule`, numa transação que trava as salas (em ordem crescente, para duas gravações não se travarem em círculo) e depois as vagas, confere e grava o curso, os horários e as descrições dos lugares. `course.startTime`/`endTime`/`roomId` viram derivados (primeiro início, último término, sala do primeiro horário em sala), e por isso a lista do site, as abas, a inscrição e a exportação não mudaram.
- **O conflito passou a ser por horário.** `findRoomOccupants` lê `CourseSession`, então reservas e cursos se enxergam pelos horários: a reunião às 19:00 no meio de um curso de três dias 08:00–17:00, que antes era recusada, agora entra. O curso que dá conflito recebe todos os conflitos em `conflicts[]` (com o `index` do horário), para o editor marcar as linhas, e uma mensagem nova ("No dia 06/10, das 08:00 às 12:00, a sala X está ocupada: …"). A reserva continua com "Sala ocupada: Curso "X" em …", agora com o horário do dia. Horário que não mudou não é conferido de novo: um conflito antigo não trava a edição.
- **Compatibilidade na subida** (item 6.2). Entre o push do back e o do front, o front antigo manda o bloco. O `POST` sem `schedule` converte o bloco pela mesma regra da migration (`entriesFromBlock` em TypeScript). O `PATCH` com o bloco igual ao do curso (o caso de toda edição de nome) não mexe na programação; mudado num curso `DAILY`/`CONTINUOUS`, refaz pelo bloco, guardando os horários idênticos; num `BY_DAY` responde 409 pedindo Ctrl+F5, para o formulário antigo não apagar uma programação dia a dia. O mesmo 409 vale para curso sem sala principal (o bloco antigo não tem como dizer o lugar).
- **Vagas** (`course.seats`, item 6.8): o curso pode ter vagas próprias; sem elas, valem as da sala principal, como sempre. Curso só em local externo exige as vagas (CHECK `course_seats_or_room`). O `PATCH` que mexe nas vagas pega a mesma trava das inscrições, para a contagem e a mudança não se cruzarem.
- **Locais externos** procurados e criados pelo nome sem acento, **fora** da transação: dentro dela, o P2002 de duas criações do mesmo nome ao mesmo tempo abortaria a gravação inteira. O preço é um lugar criado sem horário se a gravação falhar depois (conflito); ele não aparece nas sugestões, que só listam lugares em uso.
- **Migrations da ida 2.** `20261209170000_course_sessions_reconcile` refaz os horários dos cursos criados ou editados pela tela entre as idas (o código da ida 1 não gravava horários): exclui os de curso excluído e os de curso que não bate com eles e roda o `INSERT` da ida 1, só para curso com sala; nenhuma coluna de `course` muda e rodar de novo não muda nada. `20261209170100_course_seats_room_optional` acrescenta `seats`, **afrouxa** o `NOT NULL` de `course.roomId` (nenhum dado muda) e cria os dois CHECK das vagas. **A reconciliação escreve em `CourseSession` (UPDATE e INSERT), e o `DROP NOT NULL` mexe numa coluna existente: as duas só sobem com a aprovação do usuário e o backup conferido (regra 7).**
- **Data e hora** (decisão 004): `lib/brasilia-time.ts` junta as funções da hora de parede (pelo `Intl`, sem −3 h fixo); o `nowWallClock` das notícias e das reservas passou a ser o dela.
- **Testes.** `e2e/course-schedule.e2e_test.ts` (casos de borda do item 5, corpo antigo, vagas com 10 inscrições ao mesmo tempo e 3 vagas, agenda, locais externos, auditoria, exclusão) e `e2e/course-sessions-reconcile.e2e_test.ts` (o SQL da migration). Os E2E que criam curso direto no banco e dependem de conflito ou agenda usam `createCourseWithSessions`.

## 09/12/2026: SR-162, programação dos cursos, ida 1 (decisão 008)

- **O pedido.** O cliente (30/10) precisa de vários horários por dia no curso, cada um numa sala ou num local externo (um sítio, uma fazenda), com a sala livre nos buracos. Hoje o curso é um bloco só (`startTime` → `endTime`, numa sala), e um curso de dois dias ocupa a sala também à noite. A decisão 008 divide a mudança em duas idas à produção; esta é a primeira, sem código.
- **Duas tabelas novas, nada removido** (`20261209160000_course_sessions`). `CourseSession` é um horário (um dia, início, término e um lugar) e `ExternalPlace` é o local externo, com a descrição uma vez só por lugar. Nenhuma coluna de `course` muda: na ida 2, `startTime`/`endTime` passam a ser o primeiro início e o último término da programação, e tudo que lê o bloco continua funcionando.
  - Os três CHECK ficam no banco porque o `migrate diff` não os enxerga: término depois do início; o horário termina no dia em que começa, no máximo à meia-noite seguinte ("24:00", decisão 004); exatamente um lugar.
  - As FKs são `Restrict`: tudo é soft-delete, e nenhum `DELETE` físico apaga horário em cascata.
  - O nome do local externo é único entre os ativos pelo `nameSearch` (trigger com `immutable_unaccent_lower`, no desenho da busca do curso), para "Sítio São João" e "sitio sao joao" não virarem dois lugares.
- **A conversão dos cursos que já existiam** (`20261209160100_course_sessions_fill`) é migration, e não script, porque script exigiria conectar no banco de produção. Regra escolhida pelo usuário em 09/12 (opção B): um horário por dia, do dia do início ao do término, no horário do curso, na sala do curso.
  - Nunca cria conflito novo: cada horário é um pedaço do bloco antigo. E libera as noites dos cursos de vários dias, que é o que o cliente pediu. Os dias do meio continuam ocupados no horário do curso (a conversão não adivinha os dias sem aula).
  - Curso cujo horário vira a meia-noite (início 19:00, término 17:00 de outro dia, ou término 00:00) é cortado na meia-noite: a ocupação fica exatamente a de hoje, e pedaço de duração zero não entra.
  - Término antes ou igual ao início (dado inválido antigo) e curso excluído ficam sem horário.
  - Só faz `INSERT` na tabela nova e pode rodar de novo sem duplicar (só pega curso ativo sem horário ativo). A série de dias é de inteiros, porque a série de `date` do Postgres devolve `timestamptz` e o dia passaria a depender do fuso da sessão.
  - **Cria dado em produção (regra 7):** só sobe com a aprovação do usuário e o backup conferido. As consultas 6 e 7 da decisão conferem o resultado; a 7 tem de dar o mesmo antes e depois.
- **Entre a ida 1 e a ida 2** o código não lê nem grava as tabelas: curso criado ou editado pela tela não atualiza os horários. A migration de reconciliação da ida 2 marca como excluídos os horários que não batem com o curso e roda o mesmo `INSERT`.
- **Teste.** `e2e/course-sessions-migration.e2e_test.ts` roda o SQL do arquivo sobre cursos montados no banco, com os casos da decisão (1 dia, 3 dias, virando a meia-noite, término 00:00, término antes do início, curso excluído, sala excluída, 60 dias, rodar duas vezes) e confere que as linhas de `course` e a consulta 7 não mudam. Confere também os CHECK, as FKs, o trigger e o nome único. O `cleanDatabase` dos E2E passou a limpar as duas tabelas.

## 09/12/2026: SR-157, filtro `confirmed` nos inscritos do curso

- O usuário quis ver, na aba de inscrições do curso no painel, só as confirmadas ou só as a confirmar. Como o painel pagina pelo servidor, o filtro nasceu na API: `GET /admin/courses/:courseId/registrations?confirmed=true|false`, valendo também para `total`/`totalPages`. Sem o parâmetro a consulta e a resposta são as de antes. O valor vai como texto no schema e é conferido pelo use case, para o inválido sair como o `excludeTransfers` dos lançamentos (400 "Parâmetro inválido: confirmed"). Sem migration.

## 11/11/2026: SR-088, montador de relatórios, fase 1 (decisão 006)

- **O pedido.** O cliente queria relatórios com campos escolhidos ("só nome e CPF", "nome e e-mail"). Em vez de um relatório fixo por combinação, as listas exportáveis passam a ser dinâmicas: quem exporta escolhe os campos e a ordem. Na fase 1, pessoas e inscrições; as outras fontes continuam no `export-data.ts` até a fase 2.
- **Teste de ouro antes de mexer.** O CSV padrão de pessoas e inscrições foi congelado byte a byte (unitário e pelo banco) num commit só dele, antes da refatoração. Sem `fields` sai o mesmo arquivo de antes. O fixture unitário de inscrições ganhou o formato novo do adapter (todos os vínculos com empresa, com `isPartner`); as linhas esperadas não mudaram.
- **Telefone.** A decisão aceitava o telefone com máscara no padrão, como exceção nomeada. Ficou de fora: sem `fields` o telefone sai como gravado; a máscara só vale quando o relatório é montado (com `fields`). Assim o "CSV de hoje" não muda em nada.
- **Inscrições leem a pessoa inteira.** Antes o adapter trazia só os campos da planilha e só os vínculos com empresas parceiras, sem ordem definida. Agora traz a pessoa com o mesmo `include` de pessoas (vínculos pelo nome da empresa), e a coluna "Empresa parceira" filtra as parceiras. Quem tem mais de uma parceira pode ver a ordem delas mudar (antes era a do banco).
- **Permissão cruzada.** Quem só tem `READ_COURSE` já exportava nome, CPF, e-mail, telefone, nascimento, idade, associado em dia, empresa parceira, cargo e contato público das inscrições. O resto da pessoa, agora disponível no montador, pede também `READ_USER`.
- **Auditoria.** A migration `20261111120000_audit_log_export_details` só acrescenta `AuditLog.details` (JSONB, aceita null): nenhuma linha existente muda. O alvo da exportação de pessoas e inscrições passou a dizer o formato e citar os campos pessoais ("… · CSV · com CPF, RG, …"), inclusive no CSV padrão.

## 30/10/2026: SR-069, o P2002 do adapter-pg e o índice violado

- **O problema.** Com o `@prisma/adapter-pg` o P2002 vem sem `meta.target`; o nome do índice está em `meta.driverAdapterError.cause.constraint.index`. O `uniqueViolationFields` (usado no `register-full`) só lia o `meta.target`, então devolvia sempre `[]` e o código caía no "senão": todo P2002 virava "CPF já cadastrado".
- **O que isso causava na prática.** Nada visível hoje. Dentro da trava de vagas, o `register-full` confere a inscrição repetida antes de gravar (a repetição em sequência sempre respondeu "Esta pessoa já está inscrita neste curso."), e o único outro P2002 alcançável é o do CPF, que estava certo por acaso. O erro só apareceria para uma inscrição gravada por fora da trava no mesmo instante. O caso que estava errado de verdade era o cadastro de administrador: duas requisições criando a conta da mesma pessoa ao mesmo tempo davam "Username already exists" em vez de "This user already has an admin account".
- **A correção.** O `uniqueViolationFields` foi apagado; o `uniqueViolationTarget` (da SR-064) é a única leitura do índice. O `register-full` e o `CreateUserAdminUseCase` passaram a usá-lo. Os outros usos de `isPrismaUniqueViolation` (`register-by-cpf`, inscrição pela equipe) só gravam uma tabela com um índice único, então não dependem do nome.
- **Como o teste provoca o P2002 de verdade.** Uma transação do teste grava a linha e fica aberta; a requisição não a enxerga, passa pelas conferências e espera no índice; o teste confirma e o Postgres devolve o P2002. Sem mock do erro (`unique-violations.e2e_test.ts`).
- **Auditoria.** Criar lançamento passou a citar o número ("Criou o lançamento "nº 123 — descrição""). O número automático só existe depois de gravar; o rótulo sai da resposta 201.

## 30/10/2026: SR-064, Nº dos lançamentos (decisão 005)

- **Ida A: a coluna `number` e a numeração dos lançamentos que já existiam.**
  - O lançamento só tinha o UUID. O único número era o "Nº empenho" (`empenho.numero`), texto livre e opcional. O usuário pediu um número automático, numa sequência só, com os lançamentos de hoje numerados por data (decisão 005).
  - Foi em duas migrations que só acrescentam: a coluna vazia, e depois um `UPDATE` que escreve só nela. Os excluídos ficaram sem número, para a lista não começar com buracos.
  - A ordem da decisão supunha as duas pernas da transferência com o mesmo `createdAt`. Na prática o Prisma gera o horário a cada gravação, e a entrada sai de 1 a 6 ms depois da saída. Por isso a migration põe as duas pernas juntas, na posição do `createdAt` da saída. Sem isso, um lançamento do mesmo dia gravado no meio, ou empatado com a saída, cairia entre elas.
  - Nesta ida o código só devolve o número. Ele ainda não dá número a lançamento novo, e não há índice único: a numeração é conferida pelo usuário antes da ida B.
- **Ida B: o número automático, o digitado e o índice único.**
  - A mesma numeração roda de novo, para os lançamentos criados entre as idas, e depois vem o índice único. O índice é cheio, contando os excluídos: o número de uma nota impressa não pode ir para outro lançamento.
  - "Maior + 1" dentro de uma trava (`pg_advisory_xact_lock`), e não uma `SEQUENCE`. A sequence gasta número em toda gravação que falha (e a geração de recorrências falha de propósito no mês já gerado) e não enxerga o número digitado.
  - A geração de recorrências tratava todo P2002 como "mês já gerado". Com o índice novo, uma colisão de número seria engolida calada. Passou a olhar qual índice foi. Com o `@prisma/adapter-pg`, o `meta.target` não vem no P2002 (medido em 30/10): o nome do índice está em `meta.driverAdapterError.cause.constraint.index`, lido por `uniqueViolationTarget`. O `uniqueViolationFields`, usado no `register-full`, continua lendo só o `meta.target`.
  - Busca: o "Nº anterior" é achado ignorando os zeros à esquerda ("45" acha "0045"), decidido pelo Orquestrador em 30/10. O `number` continua por igualdade e a descrição por "contém".

## 30/10/2026: SR-054, SR-055 e SR-056

- **Mês fechado passou a travar lançamentos (SR-054, fecha a SR-020).**
  - O fechamento mensal existia desde setembro, mas não travava nada: dava para lançar, editar e excluir no mês fechado, e o saldo conferido deixava de bater sem ninguém perceber.
  - A regra foi decidida pelo usuário em 30/10: com o mês fechado, nada com data nele é criado, editado ou excluído, nem a recorrência lança nele; reabrir libera tudo. Como o fechamento é por caixa e mês, a trava também é.
  - Recusa com 409, como as outras regras de negócio, e a mensagem diz o mês e o caixa.
  - A recorrência não lança no mês fechado e volta a tentar o mês nas rodadas seguintes, para que reabrir libere também a geração, sem o lançamento do mês se perder de vez.
  - Fechar e reabrir já entravam na trilha, mas como "Criou um registro"/"Excluiu um registro" (entidade "Outro"). Passaram a ter frase própria, e reabrir guarda os valores do fechamento apagado. Reabrir continua apagando a linha do fechamento: a tabela não tem soft-delete, e a trilha guarda o que havia.
  - Comprovantes ficaram fora da trava: não mexem no saldo, e anexar o comprovante depois do fechamento é o uso normal.
- **Entrada errada dava 500 em vez de 400 (SR-055, B2).** Os `.parse` do Zod citados na SR-002 já tinham virado `parseQuery`; o que sobrava apareceu numa sonda que passou por todas as 191 rotas com entradas erradas:
  - JSON malformado no corpo: o parser de `index.ts` repassava o erro de sintaxe sem `statusCode` (todas as rotas com corpo).
  - Inteiro maior que o int4 do Postgres (`order` de categoria, caixa e forma de pagamento; valores em centavos; lotação): passava pelo JSON schema e estourava no banco.
  - `?page=1e400`: a coerção do Ajv dava Infinity, que com o `strictNumbers` padrão do Ajv 8 passava até pelo `maximum`, e o Prisma recusava o `skip` ou o `take` (16 listagens).
  - Datas com ano 0 ou antes de 4713 a.C.: válidas no JavaScript, recusadas pelo Postgres (lista, CSV e resumo do Financeiro, lançamento e auditoria).
  - A correção ficou em pontos centrais (parser e opções do Ajv compartilhados com o app dos E2E, limites dos números num hook `onRoute`, e o error handler tratando `ZodError` e a classe 22 do Postgres), mais a validação das datas e meses do Financeiro, onde o erro tem nome de campo. Depois disso a sonda não achou nenhum 500.
- **Busca de lançamentos pelo CNPJ/CPF do fornecedor (SR-056, A1).** A SR-039 pôs na busca a razão social e o nome fantasia da Nota de Empenho, mas não o documento. O empenho guarda o CNPJ/CPF como foi digitado (com ou sem pontuação), então a comparação é pelos dígitos, só quando o termo parece documento e tem 3 ou mais dígitos, a mesma regra da busca de pessoas. Sem migration: a consulta usa `regexp_replace` sobre o JSON.
- **Reativar recorrência pausada lançava a pausa inteira de uma vez (B1).** O marcador `lastGeneratedMonth` ficava no mês da pausa, e a geração preenchia todos os meses até o atual. Decidido em 30/10: os meses da pausa são pulados. Nada do que já foi gerado é apagado ou alterado.

## 19/10/2026: SR-023 e SR-025

- **Acesso declarado na rota (SR-023, decisão 001).**
  - Cada controller conferia a permissão do seu jeito (`requirePermission`, `requireAuth`, closures `can()`, `decodeToken` à mão), e rota que esquecia ficava aberta sem nenhum teste perceber: foi assim com o `POST /users` e a ficha de inscrição (SR-006).
  - Passou a valer `config.auth` em toda rota, conferido por um hook antes de ler o corpo; rota sem declaração responde 500. Um teste de inventário monta as 190 rotas e reprova a que não declarou.
  - A migração foi router por router, com uma lista de pendentes que encolheu até sumir. `requirePermission` e `requireAuth` não existem mais.
  - O `security` do Swagger, antes escrito à mão em 169 lugares, passou a sair da declaração.
- **Rotas fechadas pela decisão 001 (SR-023).**
  - `POST /courses/:id/register` saiu. O site nunca a usou (usa `register-by-cpf` e `register-full`), e ela criava pessoa e inscrição e vinculava pelo CPF sem conferir o telefone.
  - `GET /rooms` passou a exigir `READ_COURSE` e `GET /address/cep/:cep` o login: só o painel as usa. A do CEP, aberta, emprestava o IP do servidor para consultas ao ViaCEP.

- **Consulta e inscrição por CPF confirmam o telefone (SR-025).**
  - `GET /users/lookup-cpf/:cpf` dizia, para qualquer CPF, se havia cadastro e o primeiro nome. Filiação a sindicato é dado sensível na LGPD (art. 5º, II), e o CPF ia na URL, para os logs da API e do proxy.
  - `register-by-cpf` respondia 404 para CPF sem cadastro (a mesma pergunta por outro caminho) e inscrevia qualquer pessoa para quem soubesse o CPF dela. `register-full` com CPF já cadastrado vinculava a inscrição só pelo CPF.
  - Pediu-se o final do telefone, e não a data de nascimento, porque todo cadastro tem telefone e muitos não têm nascimento (decisão 001 da Arquitetura).
  - Os 4 dígitos sozinhos se adivinham trocando de IP: daí o limite de 5 erros por hora por CPF, que conta também CPF sem cadastro.
  - Quem trocou de telefone e não avisou o Sindicato não se inscreve mais pelo site com o CPF que já tem cadastro: a mensagem manda procurar o Sindicato.

## 16/10/2026: SR-006, SR-007, SR-012, SR-016 e SR-022

- **Rotas abertas demais (SR-006).**
  - `POST /users` era pública, mas só o painel a usa. Qualquer pessoa podia "ocupar" o CPF de alguém.
  - A ficha de inscrição em PDF baixava só com login.
  - A exportação `cadastros` pedia só `READ_USER_ADMIN`.
  - Inscrição, consulta por CPF e contato só tinham o limite global de 600/min.
  - O upload de notícia gravava o arquivo cru, com o MIME do cliente, num bucket público.
  - O link do botão do banner aceitava `javascript:`.
- **Escalonamento entre admins (SR-007).**
  - O anti-escalonamento só olhava a regra nova. Quem tinha `UPDATE_USER_ADMIN` trocava a senha do super admin e quem tinha `UPDATE_RULE` esvaziava a `SUPER_RULE`.
  - `DELETE /users/:id` derrubava o login de qualquer admin sem passar pelas travas.
  - O cadastro de admin aceitava senha vazia.
  - `PATCH /admin/me` trocava a senha sem pedir a atual.
- **Schema × migrations (SR-022).** Três colunas tinham `DEFAULT` no banco e não no schema: `updatedAt` de `FinancePaymentMethod` e de `FinanceRecurringTransaction`, e `cadPro`. O passo novo do CI acusava a diferença. O `globalSetup` do E2E relia o `.env.test` com `override` e aplicava as migrations sempre no `sindicato_e2e`.
- **Cursos e notícias (SR-016).**
  - `GET /courses` vinha por início crescente: com 9 cursos antigos ainda públicos, a home só mostrava passados.
  - Curso aceitava término antes do início. O conflito de sala do curso era conferido fora da trava das reservas.
  - Inscrição concorrente: o conflito de serialização do driver adapter (`DriverAdapterError` sem `code`) não era reconhecido, e a nova tentativa nunca rodava (achado do chat de Testes). Passou a valer a trava por curso (`lockCourseSeats`).
  - `publishedAt` da notícia gravava o instante real em UTC quando "publicada agora". "Publicar agora" uma agendada mantinha a data futura. As notícias antigas **não** foram migradas, porque não dá para separar o "agora" das datas vindas do painel.
- **Documentação (SR-012).** O `CLAUDE.md` foi reescrito a partir do código e o histórico veio para cá. O `README` foi enxugado. O seed local passou a dar todas as permissões do enum.

## Setembro/2026

- **Busca sem acento** (`20260919100000_search_normalized`): colunas `nameSearch`/`tradeNameSearch` preenchidas por trigger. Usamos trigger em vez de coluna GENERATED para o `migrate dev` não acusar diferença. Em `20260929120000_course_booking_search` entraram o título do curso e o da reserva: eles aparecem no site, o painel deixou de forçar maiúscula sem acento neles e passaram a precisar da coluna normalizada para a busca.
- **Erro do banco virava "não encontrado".** Os adapters tinham `catch { return null }` mudo. Banco fora do ar e chave estrangeira violada viravam "curso não encontrado", sem log. Daí o `semRegistro` (`adapter/database/prisma-errors.ts`).
- **Instrutor era removido com DELETE de verdade.** `CourseInstructor.instructorId` é FK obrigatória sem cascade. Quem já tinha dado curso não podia ser removido, o erro morria num `catch` mudo e a rota respondia 200. A tabela ganhou `isDeleted` (`20260929150000_user_instructor_soft_delete`); `promote` faz upsert e `demote` reporta falha.
- **Sala com soft-delete** (`20260929090000_room_soft_delete`). A FK `course.roomId` é obrigatória e sem cascade, então qualquer curso antigo, mesmo excluído, prendia a sala para sempre. Agora só segura a sala o que ainda vai acontecer nela. O nome é único entre as ativas, por índice parcial.
- **Usuário de admin único entre os ativos** (`20260929091000_admin_username_active_unique`). Excluir um admin libera o usuário dele.
- **Convênio sem soft-delete** (`20260929140000_convenio_sem_soft_delete`). As colunas nunca existiram no banco. A primeira versão da migração quebrou o deploy de 29/09.
- **Soft-delete em todo o app.** Excluir uma pessoa não levava junto login, inscrições, Unimed etc. A pessoa excluída continuava entrando no painel e ocupando vaga. Daí as duas regras de soft-delete do `CLAUDE.md`.
- **Inicialização automática removida** (`4dd5440`, 01/09). O `firstInitialize` criava a `SUPER_RULE`, o admin `admin/admin` e atualizava a regra com permissões novas. Desde então nada disso acontece sozinho: permissão nova chega às regras só por migration (como em `20260916120200_convenio_grant_and_seed_unimed` e `20260923110100_audit_retention_grant`).
- **Unimed com listas fixas** (`20260923120500_unimed_fixed_lists`). Só arrumou dados: maiúsculas quando o texto já era item da lista, e tirou a máscara do CNS quando sobravam 15 dígitos. Nada foi apagado. Registros legados com texto livre continuam salváveis.
- **Datas de banner** (`20260919120000_banner_dates_brasilia`). Somou 3 h às datas antigas gravadas como `00:00:00.000Z`/`23:59:59.999Z`, que são instantes e agora vêm do painel com `-03:00`.
- **Miniatura da capa do curso** (`20260919110000_course_cover_thumb`). Cursos antigos têm `bannerThumbUrl` null, e o front usa a capa no lugar.
- **E-mail e telefone podem repetir** (`20260920090000_userdata_contact_not_unique`). Casal e família dividem contato; a identidade é o CPF.
- **Empresa saiu da pessoa** (`20260917140000_public_contact_and_cleanup`). As colunas `cnpj`/`isPartner`/`partner*` de `UserData` foram removidas. CNPJ antigo e tipo de membro fora da lista (ex.: SOCIO) foram copiados para `memberNotes`. Empresa e parceria são `Company`.
- **CPF único entre ativos** (`20260914120000_userdata_cpf_unique_active`), por índice parcial.
- **CAD/PRO virou lista** (`20260911160000_cadpro_array`). O texto antigo foi para o primeiro item.
- **Endereço saiu da pessoa** (`20260622131433_remove_userdata_address_relation`). Hoje o endereço da pessoa é o de uma `Property` (a principal em `primaryPropertyId`).
