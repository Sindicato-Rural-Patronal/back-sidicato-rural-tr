# Backup e restauração do banco

O banco da produção é o Postgres do Supabase. Este arquivo diz como o backup é feito hoje, onde ele é testado e o que fazer quando for preciso restaurar.

**Ninguém além do usuário conecta no banco da produção, nem para ler** (regra 7 do `../CLAUDE.md`). O Claude não roda o backup nem a restauração da produção: escreve os roteiros, explica e confere o resultado que o usuário mostra.

## Fazer o backup

Quem faz é o usuário, na máquina dele, com o roteiro `C:\Users\eduar\backups-sindicato\fazer-backup.ps1`:

```powershell
& "$HOME\backups-sindicato\fazer-backup.ps1"
```

- O roteiro pede a senha do banco, que fica escondida na tela e não é gravada em lugar nenhum. O endereço do banco já está no roteiro e não é copiado para este repositório.
- Ele usa o comando oficial do Supabase (`npx supabase db dump --remote`) duas vezes e grava, na mesma pasta do roteiro, um par de arquivos do mesmo horário:
  - `schema-AAAA-MM-DD_HHMM.sql`: a estrutura (tabelas, índices, funções);
  - `dados-AAAA-MM-DD_HHMM.sql`: os dados, em blocos `COPY`.
- No fim, mostra o tamanho dos dois arquivos e quantos lançamentos do Financeiro estão no backup, e diz "BACKUP OK". Um `schema-*.sql` de 0 KB é de uma tentativa que falhou.
- **Os arquivos têm dados pessoais reais** (nomes, CPFs, telefones). Ficam só nessa pasta, na máquina do usuário: não vão para o repositório, nem por e-mail ou WhatsApp.

**Quando fazer:** antes de toda subida com migration que apaga, renomeia ou transforma dado (o Orquestrador pede o backup conferido antes de a migration ir para a `main`), e de tempos em tempos.

**Só o banco vai no backup.** O que fica no Storage do Supabase (fotos das pessoas, capas e galerias dos cursos, imagens das notícias, banners, galerias da home e logos) não está nos arquivos: o backup só traz a lista deles. As fichas de inscrição em PDF e os comprovantes do Financeiro ficam no banco e vão junto.

O Supabase também guarda backups automáticos (painel, Database → Backups). Eles não substituem o nosso: o painel não deixa baixar esses backups (são cópias físicas do projeto), e restaurar por ali sobrescreve a produção (abaixo).

## Testar o backup

O roteiro testado fica em `../ambiente-local/restaurar-backup/` (SR-180). Leia o `LEIA.md` de lá antes de usar.

- O `restaurar.sh` restaura um par `schema-*.sql` + `dados-*.sql` num Postgres **local e descartável** (um container Docker novo, preso em `127.0.0.1`) e confere, tabela por tabela, se o banco ficou com o mesmo número de linhas que o arquivo. No fim, apaga o container.
- Não toca na produção e não mostra dado de linha na tela, só nomes de tabela e contagens.
- Leva uns 15 segundos (o backup de 09/12 tinha 3,4 MB). O resultado desse teste está em `RESULTADO-SR-180.md`.
- Com `--manter`, o banco fica de pé para rodar a API contra ele; o `LEIA.md` explica como, e como apagar o container depois.

Backup que nunca foi restaurado não é backup: teste um par de arquivos de vez em quando, e sempre o primeiro depois de mudar o roteiro.

## Restaurar na produção

**Restaurar na produção é decisão do usuário.** Ninguém, nem o Claude, faz isso sozinho. Antes de qualquer passo, se a produção ainda responde, rode o `fazer-backup.ps1` de novo, para guardar também o estado atual.

O passo a passo está no `LEIA.md` do `restaurar-backup`, na parte "Numa restauração de verdade". O resumo:

- **Se só um dado sumiu** (um curso ou um associado excluído por engano): não restaure o banco. A exclusão no sistema é lógica, e o registro continua no banco, marcado como excluído. Restaure o backup no ambiente local para ver como ele estava, e desfaça só a marca daquele registro.
- **O "Restore" do painel do Supabase sobrescreve a produção.** O projeto inteiro volta para o dia escolhido, e tudo o que foi gravado depois daquele backup some (cadastros, inscrições, lançamentos). O site fica fora do ar durante a restauração.
- **O nosso backup vai num projeto Supabase novo e vazio**, nunca por cima do banco da produção que existe hoje: por cima, ele falha (as tabelas já existem) ou duplica dados. Depois, a API passa a apontar para o projeto novo (`DATABASE_URL` no Coolify) e aplica sozinha as migrations mais novas ao subir.

## O `scripts/db-backup.sh` não é o fluxo atual

O repositório ainda tem o `scripts/db-backup.sh`, de antes deste fluxo. Ele roda `pg_dump --clean --if-exists` e gera um `backup-<data>.sql.gz`; a restauração que este arquivo descrevia rodava esse dump **por cima** do banco, apagando e recriando as tabelas.

- O fluxo de hoje não usa esse script. Ele continua no repositório só porque ainda não se decidiu tirá-lo.
- Não use o dump dele para restaurar a produção: o `--clean` apaga as tabelas antes de recriar.
- O backup de verdade é o do `fazer-backup.ps1`, e a restauração testada é a do `restaurar-backup`.
