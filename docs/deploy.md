# Deploy em produção

> Cobre FND-14. Topologia e decisões: `docs/architecture/overview.md`, ADR-007, ADR-010 e ADR-016 (mídia provisória no RustFS). Os artefatos foram validados localmente nas tarefas 23 e 24 da spec 00; o primeiro deploy real é a tarefa 25.

## Peças

| Onde                 | O quê                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `Dockerfile`         | Alvos `server` (api, worker, scheduler), `tools` (migrations e seed) e `web` (SPA em Caddy interno, porta 80)                    |
| `infra/edge/`        | Caddy de borda (único com 80/443: `app.`, `status.` e `media.`) + Uptime Kuma. Um arquivo por site extra em `infra/edge/sites/*.caddy` |
| `infra/`             | `docker-compose.yml` do crmsociais: `web`, `api`, `worker`, `scheduler`, `postgres`, `redis`, `rustfs` + `s3-init` (ADR-016), `backup`; `migrate`, `seed` e `seed-demo` (sob demanda) |
| `infra/scripts/`     | `deploy.sh` (deploy e rollback), `restore-test.sh`, `disk-check.sh`                                                              |
| `.github/workflows/` | `ci.yml` (todo push e PR) e `deploy.yml` (main, depois do CI verde)                                                              |

Nenhum serviço publica porta. `web` e `api` entram na rede externa `edge` com os aliases `crm-web` e `crm-api`, e o `rustfs` com `crm-media`; Postgres e Redis ficam só na rede interna do projeto.

## Mídia provisória no RustFS (ADR-016)

Enquanto não houver conta Cloudflare, a mídia fica no RustFS da própria VPS, servido em `media.<dominio>` pelo Caddy de borda.

- **Um endereço só.** `S3_ENDPOINT=https://media.<dominio>` vale para o navegador e para a api, porque a URL pré-assinada assina o host. Dentro da VPS, o domínio de mídia é alias do Caddy na rede `edge`: api e worker (que entra nessa rede só para isso) chegam ao storage sem sair da máquina e com o certificado válido do Caddy.
- **Bucket e CORS.** O serviço `s3-init` roda a cada `up` (idempotente) e aplica `infra/s3/init-bucket.sh`: leitura pública por chave, sem listagem, e CORS só para `APP_URL` (`PUT`, `GET`, `HEAD`). O CORS sai do RustFS; o site `media.` do Caddy não acrescenta cabeçalhos de CORS (sairiam duplicados).
- **Tamanho.** O site `media.` não tem o limite de 1 MB do app; o tamanho máximo vem da URL pré-assinada.
- **Credenciais.** `S3_ACCESS_KEY`/`S3_SECRET_KEY` próprias de produção (`openssl rand -hex 24`), iguais em `infra/.env` e `app.env`.
- **Disco e backup.** A mídia divide o disco com o Postgres e com o Financeiro: o monitor de disco (80%) é crítico. A mídia não tem backup próprio, só o snapshot semanal da VPS.
- **Voltar ao R2** (gatilhos e passo a passo no ADR-016): `rclone sync` do RustFS para o bucket do R2, trocar `S3_*` e `MEDIA_PUBLIC_URL` no `app.env`, reiniciar api e worker, conferir, e então remover `rustfs`, `s3-init`, o site `media.` e o alias do Caddy.

## Arquivos de configuração na VPS

Em `/opt/crmsociais/infra` (o `deploy.yml` envia o resto da pasta; estes dois ficam só na VPS, `chmod 600`):

- `.env` — a partir de `infra/.env.production.example` (imagens, senhas do Postgres, backup).
- `app.env` — a partir de `infra/app.env.example` (variáveis da api, do worker e do scheduler).

Em `/opt/edge`: `docker-compose.yml`, `Caddyfile`, `sites/` e `.env` (a partir de `infra/edge/.env.example`, com `APP_DOMAIN`, `STATUS_DOMAIN` e `MEDIA_DOMAIN`).

## Logo do relatório mensal (spec 07)

O PDF do relatório mensal (download nas Estatísticas, pela `api`, e envio por e-mail, pelo `worker`) traz o logo da agência no cabeçalho. Não há tela de upload (decisão 2 da spec 07): é um arquivo na VPS.

- **Onde.** `/opt/crmsociais/infra/branding/logo.png`. O Compose monta `infra/branding` em `/app/branding`, **somente leitura**, na `api` e no `worker`, e define `REPORT_LOGO_PATH=/app/branding/logo.png`. Para outro nome (ex.: `logo.jpg`), ponha `REPORT_LOGO_PATH=/app/branding/logo.jpg` no `infra/.env` (caminho dentro do contêiner; o do Compose tem precedência sobre o `app.env`).
- **Formato.** PNG ou JPEG (o que o `pdfkit` lê; SVG e WebP não). Logo horizontal, fundo transparente ou branco, cerca de 600 × 170 px: o PDF encaixa a imagem em 140 × 40 pt no canto do cabeçalho, com o nome da agência logo abaixo.
- **Permissão.** Legível pelo usuário `node` do contêiner (uid 1000): `chmod 644`. O `deploy.yml` não envia nem apaga nada em `infra/branding`.
- **Trocar o logo.** Substituir o arquivo e `docker compose restart api worker` (cada processo lê o arquivo uma vez e guarda).
- **Sem o arquivo** (ou ilegível, ou em formato que o `pdfkit` não lê): o relatório sai normalmente, com o nome da agência em texto no lugar do logo. Arquivo ausente ou sem permissão gera um aviso `report_logo_unreadable` no log do processo (uma vez); nada falha.

```bash
mkdir -p /opt/crmsociais/infra/branding
cp logo.png /opt/crmsociais/infra/branding/logo.png && chmod 644 /opt/crmsociais/infra/branding/logo.png
cd /opt/crmsociais/infra && docker compose restart api worker
```

## Segredos do GitHub

`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` (chave só do deploy), `VPS_KNOWN_HOSTS` (`ssh-keyscan -t ed25519 <host>`). Variável opcional `VITE_SENTRY_DSN`. O push no GHCR usa o `GITHUB_TOKEN`; na VPS, um `docker login ghcr.io` único com um token `read:packages`.

## Primeiro deploy (resumo; o passo a passo é a tarefa 25)

1. Checklist de hardening (abaixo), registros A de `app.`, `status.` e `media.` apontando para a VPS e `docker network create edge`.
2. Subir o edge (`/opt/edge`): `caddy validate`, depois `docker compose up -d`. Só então mover o Financeiro (próxima seção).
3. Preencher `.env` e `app.env`; rodar o `deploy.yml` (ou `infra/scripts/deploy.sh <sha>` na VPS).
4. Uma única vez, criar a agência e o OWNER: `export APP_VERSION=$(cat .current-version) && docker compose --profile tools run --rm seed` (em produção não cria dados de exemplo). Depois, apagar `SEED_OWNER_PASSWORD` do `.env`.
5. Cadastrar os monitores no Kuma (abaixo) e conferir o backup.

## Dados de demonstração

Para mostrar o sistema sem app de rede configurado: a sub-conta **"Demonstração — Clínica Exemplo"** (fuso `America/Sao_Paulo`, na agência do seed) com 4 contas fictícias (2 Instagram, 2 Facebook), 80 posts nos últimos 60 dias e rascunhos nos próximos 30 (publicados, com falha, parcialmente com falha, cancelados e rascunhos), e métricas de posts e das contas para a página Estatísticas. Código: `apps/server/prisma/seed-demo.ts`. Pré-requisito: o `seed` (agência e OWNER).

| Ação | Local (`apps/server/.env`, banco do `infra/docker-compose.dev.yml`) | VPS (`/opt/crmsociais/infra`) |
| --- | --- | --- |
| Criar (se ainda não existe; rodar de novo não muda nada) | `pnpm -C apps/server db:seed:demo` | `export APP_VERSION=$(cat .current-version) && docker compose --profile tools run --rm seed-demo` |
| Recriar com as datas de hoje (apaga e cria de novo) | `pnpm -C apps/server db:seed:demo -- --reset` | `... run --rm seed-demo --reset` |
| Apagar | `pnpm -C apps/server db:seed:demo -- --delete` | `... run --rm seed-demo --delete` |

O serviço `seed-demo` fica no profile `tools`: o `deploy.sh` não o executa. As datas são relativas ao dia em que o seed rodou; antes de uma apresentação, `--reset` deixa o calendário e o "atualizado há" em dia. `--reset` e `--delete` apagam **tudo** o que estiver na sub-conta de demonstração, inclusive o que alguém criou nela pela tela (os arquivos de mídia que tenham sido enviados ficam no storage).

Por que nunca publica nem consulta as redes, mesmo em produção:

- As contas ficam `NEEDS_REAUTH` ("Precisa reconectar"), sem grant e sem token. O health check diário, a renovação de tokens e a coleta de métricas só pegam contas `ACTIVE`; se alguém agendar um rascunho da demonstração, o dispatcher retém o destino (`ON_HOLD`) em vez de enviar. Reconectar exigiria o mesmo id externo, que é fictício.
- Só há destinos `PUBLISHED` (no passado), `FAILED`, `CANCELED` e `DRAFT`, e comentários `PUBLISHED`: nenhum estado que o dispatcher reserve, prepare ou verifique.
- `post_metrics.done = true` e `metric_syncs.next_run_at` em 2999: a varredura de métricas não escolhe nada da demonstração.
- Links em `https://exemplo.invalid/...` (domínio reservado) e nenhuma mídia no storage (os posts não têm miniatura).

O teste `apps/server/test/integration/seed-demo.int-spec.ts` confere isso rodando o dispatcher, o health check e a varredura de métricas: nenhum job da sub-conta de demonstração.

## Mover o Financeiro para trás do edge (ADR-010, janela combinada)

Derruba o Financeiro por alguns segundos. Avisar antes.

1. Subir o edge **sem** o site do Financeiro, em portas livres, e validar: `docker compose run --rm caddy caddy validate --config /etc/caddy/Caddyfile`.
2. No Compose do Financeiro: remover `ports` do `web` (ou do Caddy dele), conectar o serviço que recebe tráfego à rede externa `edge` com o alias `financeiro-web` e declarar `networks: edge: external: true`.
3. Copiar `infra/edge/sites/financeiro.caddy.example` para `/opt/edge/sites/financeiro.caddy` e ajustar o domínio.
4. Parar o Caddy antigo do Financeiro e subir o edge nas portas 80/443 (`EDGE_HTTP_PORT` e `EDGE_HTTPS_PORT` padrão). Recriar o `web` do Financeiro com a nova rede.
5. Conferir os dois sistemas por HTTPS. Se algo falhar, reverter o Compose do Financeiro (`git checkout` do arquivo) e parar o edge.

O certificado do Financeiro é reemitido pelo novo Caddy; os dados antigos do Caddy dele não são reaproveitados.

## Deploy e rollback

`deploy.yml`: imagens `ghcr.io/<dono>/crmsociais-{server,tools,web}:<sha>` → SSH → `infra/scripts/deploy.sh <sha>`:

1. `pull` das imagens, `migrate` (`prisma migrate deploy` como `crm_owner`), `up -d`.
2. Espera, por até 120 s no total, o healthcheck do Compose de `api` (`/api/v1/health`), `worker` e `scheduler`. Os dois últimos não têm porta: a cada ciclo que fala com o Redis, o processo regrava `/tmp/crm-worker-alive` ou `/tmp/crm-scheduler-alive` (tmpfs do contêiner), e o healthcheck exige o arquivo com menos de 60 s. O worker grava também `worker:heartbeat` no Redis, lido por `GET /api/v1/health/worker`.
3. Se algum não ficar saudável, o script volta sozinho para a versão anterior (guardada em `infra/.current-version`) e termina com erro, o que falha o job.

Rollback manual: `infra/scripts/deploy.sh <sha anterior>` (roda a migration, que é no-op, e sobe a versão antiga).

**Conferir o worker e o scheduler** em `/opt/crmsociais/infra`: `docker compose ps` (coluna STATUS com `healthy` nos três) e `docker inspect --format '{{json .State.Health}}' $(docker compose ps -q worker)` para ver as últimas checagens. De fora da VPS, `https://app.<dominio>/api/v1/health/worker` responde 200 com `lastHeartbeatAt` recente. Imagens anteriores ao healthcheck do worker (antes de `feat(infra): healthcheck do worker…`) não gravam o arquivo: num rollback para elas, `worker` e `scheduler` ficam `unhealthy` (continuam rodando; o Compose não reinicia por isso) e o script avisa que o rollback não ficou saudável.

**Comandos manuais do Compose** (`exec`, `run`, `logs`) em `/opt/crmsociais/infra`: antes, `export APP_VERSION=$(cat .current-version)`. As imagens só existem com a tag do commit; sem isso o Compose procura `:latest`, que não existe, e um `up` manual derrubaria os serviços.

**Limite conhecido:** migrations só andam para a frente. O rollback de imagem só é seguro se a versão anterior funciona com o schema novo; por isso, mudança destrutiva de schema (remover ou renomear coluna) se faz em duas versões: primeiro o código deixa de usar, depois a migration remove.

## Backup e restauração

- O contêiner `backup` roda `pg_dump -Fc` todo dia às 03:30 (America/Sao_Paulo) como superusuário (as tabelas têm `FORCE RLS`; só quem ignora o RLS enxerga tudo), valida o arquivo (`pg_restore --list`), guarda em `/backups` (volume `backups`) e, com as variáveis `R2_*` preenchidas, envia ao R2 em `postgres/` com retenção de 30 dias. Com o R2, o volume guarda só 7 dias; sem R2, 30. Falha → push `down` ao Kuma (se `KUMA_BACKUP_PUSH_URL` estiver definida).
- Enquanto a conta Cloudflare não existir: cópia só no volume local + snapshot semanal da VPS pelo painel da Hostinger.
- Backup manual: `docker compose exec backup backup.sh`.
- **Teste de restauração** (mensal e depois de mexer no backup): `infra/scripts/restore-test.sh`. Restaura o dump mais recente num Postgres descartável e compara a contagem de linhas de cada tabela com o banco em uso. Rode logo depois de um backup; linhas criadas desde então aparecem como `DIFF`.
- **Restauração real** num volume novo: subir só o `postgres` (o `init-roles.sh` recria os roles), copiar o dump do R2 (`rclone copyto`) ou do volume, e `pg_restore -U postgres -d crmsociais --clean --if-exists <arquivo>` dentro do contêiner; depois `deploy.sh <versão>`.
- O Redis não tem backup externo: os jobs são reconstruíveis a partir do banco.

## Monitoramento (Uptime Kuma, `status.<dominio>`)

Cadastrar no primeiro acesso:

| Monitor         | Tipo                                      | Alvo                                                                 |
| --------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| API             | HTTP, 60 s                                | `http://crm-api:3000/api/v1/health`                                  |
| Scheduler       | HTTP, 60 s, 2 falhas seguidas             | `http://crm-api:3000/api/v1/health/scheduler` (ciclo recente < 2 min) |
| Worker          | HTTP, 60 s, 2 falhas seguidas             | `http://crm-api:3000/api/v1/health/worker` (batimento recente < 2 min) |
| Site            | HTTP, 60 s                                | `https://app.<dominio>/`                                             |
| Mídia           | HTTP, 60 s                                | `https://media.<dominio>/health` (RustFS pelo Caddy)                 |
| Disco           | Push, intervalo 10 min                    | Token vai em `KUMA_DISK_PUSH_URL`; cron abaixo                       |
| Backup do dia   | Push, intervalo 26 h                      | Token vai em `KUMA_BACKUP_PUSH_URL` (`infra/.env`)                   |

Cron do disco (só envia o push se o disco estiver abaixo de 80%; sem push o Kuma alerta):

```cron
*/5 * * * * KUMA_DISK_PUSH_URL=https://status.<dominio>/api/push/TOKEN /opt/crmsociais/infra/scripts/disk-check.sh
```

Alertas por e-mail ou Telegram nas notificações do Kuma. O acesso a `status.<dominio>` tem basic auth do Caddy e, depois, o login do próprio Kuma. Só `/api/push/*` passa sem o basic auth (o token na URL é o segredo): sem isso, o cron do disco e o backup receberiam 401 e os monitores Push cairiam.

## Checklist de hardening da VPS (FND-14.5)

A VPS já é do Financeiro: conferir o que existe e ajustar só o que faltar. Conferido em 07/12/2026 (tarefa 25):

- [x] Ubuntu 22.04.5 LTS; `unattended-upgrades` ligado; reboot pendente do kernel feito na janela de 07/12.
- [x] SSH só por chave (`PasswordAuthentication no`). Usuário `ubuntu` com sudo existe, mas o root continua entrando **só com chave** (`PermitRootLogin prohibit-password`): os deploys do Financeiro e do crmsociais entram como root.
- [x] Firewall: UFW só 22, 80 e 443 (o firewall do painel da Hostinger não está em uso).
- [x] `fail2ban` com a jail do `sshd`.
- [x] Rotação de logs nos Compose do crmsociais e do edge; `/etc/cron.weekly/docker-prune` e, desde 14/12/2026, o `deploy.sh` apagando antes de cada pull as imagens do crmsociais que não são a nova nem a atual (o disco encheu com deploys seguidos: as tags por sha não são "dangling") (o cron faz só `image prune` e `builder prune`: `system prune` apagaria a rede `edge` quando vazia, e `image prune -a` as imagens do rollback). Os contêineres do Financeiro ainda sem limite de log.
- [x] Swap de 2 GB (`vm.swappiness=10`).
- [x] Monitores do Kuma e alerta por e-mail conferidos (tabela acima).
- [ ] Sentry no front e no back (`VITE_SENTRY_DSN` e `SENTRY_DSN`): pendente, sem projeto no Sentry ainda.
- [x] `.env` e `app.env` com `chmod 600`. A chave do deploy (`deploy-crmsociais-github`) é do root, como a do Financeiro; restringir a `/opt/crmsociais` exigiria um usuário de deploy no grupo `docker`, o que equivale a root.

## Como as tarefas 23 a 25 foram validadas

### Tarefa 23

Imagens construídas com `docker build --target server|tools|web`; stack de produção subida com `infra/scripts/deploy.sh` (com `SKIP_PULL=1`, imagens locais) atrás do edge em `app.crm-test.localhost`/`status.crm-test.localhost` (portas 8080/8443): `caddy validate`; web e API roteados por HTTPS; fallback da SPA; corpo de 2 MB em `/api` recusado com 413; `status.` pede basic auth; migrations e seed pelo serviço `tools`; backup seguido de `restore-test.sh` com contagens iguais; deploy de uma versão quebrada (`v2`) voltando sozinho para a `v1`.

### Tarefa 24 (mídia no RustFS, 07/12/2026)

Mesma montagem da tarefa 23, agora com o edge nas portas 80/443 e `media.crm-test.localhost`. Só no teste, a CA interna do Caddy foi montada na api e no worker (`NODE_EXTRA_CA_CERTS`), porque certificados de `*.localhost` não são públicos; em produção o Caddy usa Let's Encrypt.

- `caddy validate` com o site `media.`; `s3-init` criou o bucket e o CORS; `deploy.sh` subiu tudo saudável; seed de produção criou o OWNER.
- Preflight de `PUT` vindo de `APP_URL`: 200 com um único `Access-Control-Allow-Origin` (o CORS é do RustFS, o Caddy não acrescenta); de outra origem: 403 sem cabeçalhos de CORS.
- O domínio de mídia resolve para o Caddy dentro da rede `edge` (DNS do Docker, também pelo Node).
- De ponta a ponta, por um cliente de fora da rede Docker: login do OWNER com as 2 etapas → sub-conta → URL pré-assinada em `https://media.…/crm-media/` → `PUT` de 2 MB pelo Caddy (200) → `complete` com o `HEAD` da api pelo endereço público (`READY`) → leitura pública com bytes iguais → listagem do bucket negada (403) → exclusão do asset e objeto removido (404) → corpo de 2 MB em `/api` recusado na borda (413).
- Logs de api e worker sem erros de conexão ou de certificado.

### Tarefa 25 (primeiro deploy na VPS, 07/12/2026)

VPS `srv1273056` (KVM 1: 1 vCPU, 4 GB, 50 GB), a mesma do Financeiro. Domínios: `crmsociais.maispacientes.ia.br` (app), `media.crmsociais.…` e `status.crmsociais.…`; Financeiro em `financeiro.maispacientes.ia.br`. Imagens no GHCR públicas (repositório público): a VPS não precisa de `docker login`.

- **Janela (07/12):** backup do Financeiro (dump + Compose + `.env`) em `/root/manutencao-20261207-164315`; edge subiu em 80/443 e o `web` do Financeiro foi para a rede `edge` com `docker-compose.edge.yml` (fora do ar por 14 s); certificado novo do Let's Encrypt; reboot do kernel (≈ 75 s, tudo voltou sozinho). O repositório do Financeiro passou a versionar o override e a usá-lo no deploy (commit `b42141e`), e o deploy dele seguiu verde.
- **Primeiro deploy pelo CI** (`dc30ecc`): imagens, migrations, api saudável. De fora: app, `/api/v1/health`, `/api/v1/health/scheduler`, `media./health` e o Financeiro respondendo 200; `status.` pede basic auth.
- **Seed** do OWNER e `SEED_OWNER_PASSWORD` apagada do `.env`. Achado: o `seed` exigia a variável com `:?`, e sem ela todo `docker compose` (inclusive o `deploy.sh`) falhava; agora usa `:-` e o próprio seed recusa senha fora da política.
- **SMTP** da Hostinger (`crmsociais@maispacientes.ia.br`) com login testado.
- **Ponta a ponta:** OWNER com 2 etapas; sub-conta criada; imagem enviada pela URL pré-assinada e `READY` (gravada no RustFS).
- **Backup e restauração:** `backup.sh` gerou e validou o dump; `restore-test.sh` com contagens iguais em todas as tabelas.
- **Kuma:** admin `maispacientes` (senha em `/root/kuma-admin-senha.txt`; basic auth em `/root/edge-status-senha.txt`); notificação por e-mail (teste enviado no deploy para `contatomaispacientes@gmail.com`; em 08/12/2026 o destinatário passou a ser `gabrielaraujolima2003@gmail.com`); monitores API, Scheduler, Site, Mídia, Disco (cron `/etc/cron.d/crmsociais-disk`) e Backup do dia (`KUMA_BACKUP_PUSH_URL`), todos UP. URLs de push em `/root/kuma-push.env`.
- **Uso após o deploy:** ≈ 940 MB de RAM para os dois sistemas e o edge, 2,6 GB disponíveis, swap sem uso; disco em 45%.
