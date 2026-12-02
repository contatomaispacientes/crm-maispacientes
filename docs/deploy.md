# Deploy em produção

> Cobre FND-14. Topologia e decisões: `docs/architecture/overview.md`, ADR-007 e ADR-010. Os artefatos foram validados localmente na tarefa 23 da spec 00; o primeiro deploy real é a tarefa 24.

## Peças

| Onde                 | O quê                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `Dockerfile`         | Alvos `server` (api, worker, scheduler), `tools` (migrations e seed) e `web` (SPA em Caddy interno, porta 80)                    |
| `infra/edge/`        | Caddy de borda (único com 80/443) + Uptime Kuma. Um arquivo por site extra em `infra/edge/sites/*.caddy`                         |
| `infra/`             | `docker-compose.yml` do crmsociais: `web`, `api`, `worker`, `scheduler`, `postgres`, `redis`, `backup`; `migrate` e `seed` (sob demanda) |
| `infra/scripts/`     | `deploy.sh` (deploy e rollback), `restore-test.sh`, `disk-check.sh`                                                              |
| `.github/workflows/` | `ci.yml` (todo push e PR) e `deploy.yml` (main, depois do CI verde)                                                              |

Nenhum serviço publica porta. `web` e `api` entram na rede externa `edge` com os aliases `crm-web` e `crm-api`; Postgres e Redis ficam só na rede interna do projeto.

## Arquivos de configuração na VPS

Em `/opt/crmsociais/infra` (o `deploy.yml` envia o resto da pasta; estes dois ficam só na VPS, `chmod 600`):

- `.env` — a partir de `infra/.env.production.example` (imagens, senhas do Postgres, backup).
- `app.env` — a partir de `infra/app.env.example` (variáveis da api, do worker e do scheduler).

Em `/opt/edge`: `docker-compose.yml`, `Caddyfile`, `sites/` e `.env` (a partir de `infra/edge/.env.example`).

## Segredos do GitHub

`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` (chave só do deploy), `VPS_KNOWN_HOSTS` (`ssh-keyscan -t ed25519 <host>`). Variável opcional `VITE_SENTRY_DSN`. O push no GHCR usa o `GITHUB_TOKEN`; na VPS, um `docker login ghcr.io` único com um token `read:packages`.

## Primeiro deploy (resumo; o passo a passo é a tarefa 24)

1. Checklist de hardening (abaixo) e `docker network create edge`.
2. Subir o edge (`/opt/edge`): `caddy validate`, depois `docker compose up -d`. Só então mover o Financeiro (próxima seção).
3. Preencher `.env` e `app.env`; rodar o `deploy.yml` (ou `infra/scripts/deploy.sh <sha>` na VPS).
4. Uma única vez, criar a agência e o OWNER: `docker compose --profile tools run --rm seed` (em produção não cria dados de exemplo). Depois, apagar `SEED_OWNER_PASSWORD` do `.env`.
5. Cadastrar os monitores no Kuma (abaixo) e conferir o backup.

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
2. Espera o healthcheck da `api` (`/api/v1/health`) por até 120 s.
3. Se não ficar saudável, o script volta sozinho para a versão anterior (guardada em `infra/.current-version`) e termina com erro, o que falha o job.

Rollback manual: `infra/scripts/deploy.sh <sha anterior>` (roda a migration, que é no-op, e sobe a versão antiga).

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
| Site            | HTTP, 60 s                                | `https://app.<dominio>/`                                             |
| Disco           | Push, intervalo 10 min                    | Token vai em `KUMA_DISK_PUSH_URL`; cron abaixo                       |
| Backup do dia   | Push, intervalo 26 h                      | Token vai em `KUMA_BACKUP_PUSH_URL` (`infra/.env`)                   |

Cron do disco (só envia o push se o disco estiver abaixo de 80%; sem push o Kuma alerta):

```cron
*/5 * * * * KUMA_DISK_PUSH_URL=https://status.<dominio>/api/push/TOKEN /opt/crmsociais/infra/scripts/disk-check.sh
```

Alertas por e-mail ou Telegram nas notificações do Kuma. O acesso a `status.<dominio>` tem basic auth do Caddy e, depois, o login do próprio Kuma.

## Checklist de hardening da VPS (FND-14.5)

A VPS já é do Financeiro: conferir o que existe e ajustar só o que faltar. Registrar a data e o resultado na tarefa 24.

- [ ] Ubuntu LTS atualizado; `unattended-upgrades` ligado.
- [ ] Usuário não-root com sudo; SSH só por chave; `PermitRootLogin no`.
- [ ] Firewall (UFW e o do painel da Hostinger): só 22, 80 e 443.
- [ ] `fail2ban` para o SSH.
- [ ] Rotação de logs do Docker (já no Compose) e `docker system prune` semanal.
- [ ] Swap de 2 a 4 GB (evita OOM em pico).
- [ ] Monitores do Kuma e alertas conferidos (tabela acima).
- [ ] Sentry no front e no back (`VITE_SENTRY_DSN` e `SENTRY_DSN`).
- [ ] `.env` e `app.env` com `chmod 600`; chave SSH do deploy só com acesso a `/opt/crmsociais`.

## Como a tarefa 23 foi validada (localmente)

Imagens construídas com `docker build --target server|tools|web`; stack de produção subida com `infra/scripts/deploy.sh` (com `SKIP_PULL=1`, imagens locais) atrás do edge em `app.crm-test.localhost`/`status.crm-test.localhost` (portas 8080/8443): `caddy validate`; web e API roteados por HTTPS; fallback da SPA; corpo de 2 MB em `/api` recusado com 413; `status.` pede basic auth; migrations e seed pelo serviço `tools`; backup seguido de `restore-test.sh` com contagens iguais; deploy de uma versão quebrada (`v2`) voltando sozinho para a `v1`.
