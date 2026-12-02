# Teste de carga da fundação (FND-NF1)

> 02/12/2026 · Meta: p95 < 300 ms nas rotas de leitura com 50 sub-contas e 100 mil assets.

## Como reproduzir

```bash
docker compose -f infra/docker-compose.dev.yml up -d
pnpm db:migrate && pnpm db:seed
pnpm db:seed:volume          # 50 sub-contas, 100 mil assets, 100 mil registros de auditoria, 5 mil MEMBER e 100 ADMIN
pnpm --filter @crmsociais/server build
LOG_LEVEL=warn node --env-file=apps/server/.env apps/server/dist/main.api.js   # em outro terminal
pnpm --filter @crmsociais/server load
```

- O seed de volume é idempotente, recusa `NODE_ENV=production` e aceita `LOAD_LOCATIONS`, `LOAD_ASSETS`, `LOAD_AUDIT_LOGS`, `LOAD_MEMBERS` e `LOAD_ADMINS`.
- O script (`apps/server/load/run.mjs`) aquece 200 requisições por rota, mede 2.000 com 10 conexões e sai com código 1 se algum p95 passar de `LOAD_P95_MS` (300). Só roda contra localhost.
- Os tokens são assinados com o `JWT_SECRET` do `.env` e distribuídos entre os 100 ADMIN de carga, porque o login de OWNER/ADMIN exige 2 etapas e o limite `authenticated` (300 req/min por usuário) fica ligado. Qualquer resposta não-2xx (inclusive 429) invalida a medição.

## Ambiente da medição

| Item | Valor |
| --- | --- |
| Máquina | Windows 11, desenvolvimento local |
| Banco | PostgreSQL 17 (Docker, `infra/docker-compose.dev.yml`), roles `crm_app` com RLS |
| Redis | 7 (Docker) |
| API | build de `dist`, 1 processo, `LOG_LEVEL=warn` |
| Volume | 52 sub-contas (50 de carga + 2 de exemplo), 100.000 assets (2.000 por sub-conta de carga), 100.000 registros de auditoria, ~5.100 usuários |

## Resultado (execução de 02/12/2026)

| Rota | Requisições | p50 (ms) | p95 (ms) | p99 (ms) | máx (ms) | Resultado |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `GET /locations` | 2000 | 26 | 30 | 32 | 36 | ok |
| `GET /locations?search` | 2000 | 26 | 32 | 34 | 38 | ok |
| `GET /locations/:id/assets` | 2000 | 42 | 48 | 52 | 56 | ok |
| `GET /locations/:id/assets?search&sort=name_asc` | 2000 | 45 | 54 | 59 | 63 | ok |
| `GET /locations/:id/assets?kind=VIDEO&sort=size_desc` | 2000 | 43 | 49 | 53 | 63 | ok |
| `GET /audit-logs` | 2000 | 42 | 49 | 56 | 68 | ok |
| `GET /audit-logs?locationId&action` | 2000 | 39 | 51 | 58 | 70 | ok |
| `GET /users` | 2000 | 31 | 37 | 43 | 55 | ok |
| `GET /users?search` | 2000 | 36 | 42 | 45 | 53 | ok |

**Maior p95: 54 ms (meta: 300 ms).** Outras três execuções (uma delas com a api recém-iniciada) ficaram na mesma faixa (p95 de 29 a 54 ms). Os valores incluem a transação com `set_config` do RLS em cada requisição.

## Índices

Nenhum ajuste: os índices existentes (`assets(location_id, created_at desc)`, `audit_logs(agency_id, created_at desc)`, `locations(agency_id, status)`, `users(agency_id)`) cobrem as consultas; as buscas por texto (`ILIKE '%…%'`) rodam sobre no máximo 2.000 assets por sub-conta e ~5.100 usuários e ficam dentro da meta. Sem migration, `data-model.md` intacto.

## Observações

- Na primeira execução, logo depois do seed de volume, o cenário `GET /locations/:id/assets` teve 2 respostas não-2xx e 10 erros de conexão, e o script abortou (sem detalhe do status: o log foi acrescentado depois). Não reproduziu em quatro execuções seguintes, inclusive com a api recém-iniciada. A hipótese mais provável é o banco ainda sem estatísticas e em autovacuum logo após a carga de 100 mil linhas; **se voltar a acontecer, investigar** (o script agora imprime o código de cada resposta).
- A medição é local e de um cliente só. Em produção a VPS é compartilhada com o Financeiro (ADR-010): repetir `pnpm load` apontando para um ambiente local equivalente antes do primeiro deploy; este relatório não mede a rede nem o Caddy.
