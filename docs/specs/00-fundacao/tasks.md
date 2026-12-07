# 00 — Fundação · Tarefas

> Status: **Aprovado** · Regras: uma tarefa por vez, na ordem; cada tarefa termina com testes passando, `graphify update .` e commit. Marque `[x]` ao concluir.
> As tarefas 1 a 24 rodam 100% local (MVP local). A 25 depende do subdomínio e do SMTP da Hostinger; a conta Cloudflare ficou para depois (ADR-016).

## Base

- [x] 1. Criar o monorepo
  - `pnpm-workspace.yaml` (`apps/server`, `apps/web`, `packages/shared`), `package.json` raiz com `dev` (`pnpm -r --parallel dev`), `build`, `lint`, `typecheck`, `test` (os scripts `db:*` entram nas tarefas 4–5, quando o server existir); `.nvmrc`, `engines`, `packageManager`, `.editorconfig`, Prettier, `tsconfig.base.json` com `strict`.
  - ESLint compartilhado com as regras de segurança: `no-restricted-properties` para `$queryRawUnsafe`/`$executeRawUnsafe`, `no-restricted-syntax` para `Prisma.raw`, `no-restricted-imports` do cliente de sistema fora de `modules/scheduling/**` e `modules/health/**`.
  - Versões estáveis atuais fixadas no lockfile.
  - Testes: arquivos de exemplo em `tooling/eslint-fixtures/` que **devem** falhar no lint (Unsafe, `Prisma.raw`, import proibido) e um que deve passar; script `pnpm test:lint-rules`.
  - _Requisitos: FND-01.1, FND-08.3, FND-06.6_

- [x] 2. Pacote `shared`
  - `enums.ts`, `permissions.ts` (matriz do design + `can()`), `rate-limits.ts`, `media-limits.ts`, `password.ts` (`validatePassword`), `date.ts` (`isValidIanaTimezone`), `schemas/*` (todos os schemas zod do design, `strict()`), tipo `Paginated<T>`, mensagens de validação em pt-BR.
  - Testes Vitest: `can()` para cada célula da matriz; cada schema rejeita chave desconhecida e respeita limites; `validatePassword` (curta, contém e-mail, válida); classificação de MIME e limites por tipo; `sort` fora do enum é rejeitado; fuso inválido rejeitado.
  - _Requisitos: FND-05.6, FND-05.10, FND-08.1, FND-08.2, FND-09.2, FND-04.3, FND-07.1_

- [x] 3. CI
  - `.github/workflows/ci.yml` em push e PR: `pnpm install --frozen-lockfile` → lint (inclui `test:lint-rules`) → typecheck → testes; actions fixadas por commit; Docker do runner disponível para Testcontainers nas próximas tarefas.
  - Badge do CI no `README.md` (criar com instruções de dev).
  - Testes: o próprio pipeline verde no GitHub.
  - _Requisitos: FND-13.1_

- [x] 4. Compose de dev e scaffold do server
  - `infra/docker-compose.dev.yml` (postgres 17 com `infra/postgres/init-roles.sh`, redis 7 `noeviction` + AOF, rustfs + criação do bucket `crm-media` via `amazon/aws-cli` (ADR-013), mailpit), `infra/.env.example`.
  - `apps/server` NestJS com `main.api.ts`, `main.worker.ts`, `main.scheduler.ts` e módulos raiz por processo; `env.schema.ts` (zod) validado no boot de cada processo; `nestjs-pino` com `redact` e `requestId`; `nestjs-cls`; helmet; CORS só `APP_URL`; prefixo `/api/v1`; `json({ limit: '1mb' })`; `ZodValidationPipe` global; `DomainException` + filtro `{ error: { code, message, details } }`; Swagger em `/api/docs` fora de produção; `GET /health` (db, redis).
  - Rodar `/graphify` pela primeira vez ao fim desta tarefa.
  - Testes: processo não sobe com env inválida e lista só os nomes; os três entrypoints sobem; `/health` 200 e 503 com Redis parado; corpo > 1 MB → 413 `PAYLOAD_TOO_LARGE`; logs não contêm `authorization`/`password`/`email`; Swagger ausente com `NODE_ENV=production`.
  - _Requisitos: FND-01.2, FND-01.3, FND-01.4, FND-12.1, FND-12.2 (health), FND-13.2, FND-13.3, FND-07.5, FND-08.1, FND-NF4 (helmet/CORS)_

- [x] 5. Prisma, roles e RLS
  - `schema.prisma` igual ao `data-model.md`; `prisma.config.ts` com `DATABASE_MIGRATE_URL`; migration `0000_roles_and_rls` (grants, `REVOKE CREATE`); migration das tabelas com `ENABLE` + `FORCE ROW LEVEL SECURITY` e políticas por classe.
  - `AppPrismaService` (role `crm_app`) com a extensão de tenant e `tenantTransaction()`; `SystemPrismaService` (role `crm_system`); `tenantContext` e `runInTenant()`; `enqueueForTenant()` tipado.
  - `test/setup-containers.ts` (Postgres com init de roles + Redis via Testcontainers).
  - Testes (`test/security`): como `crm_app` sem contexto → 0 linhas; contexto A → só A; `INSERT` com `location_id` de B → violação; `rls-coverage` (toda tabela com `location_id`/`agency_id` tem RLS forçado e política); `crm_app` não consegue `CREATE TABLE`; job processado com `runInTenant` só vê o próprio tenant e sem tenant não vê nada.
  - _Requisitos: FND-06.4, FND-06.5, FND-06.6, FND-08.5_

- [x] 6. Seed
  - `prisma/seed.ts` idempotente: agência "Mais Pacientes", OWNER de `SEED_OWNER_EMAIL`/`SEED_OWNER_PASSWORD` (política aplicada), sub-contas "Clínica Exemplo A" e "B", usuários `admin@`, `manager@`, `editor@`, `viewer@crmsociais.local` com vínculos.
  - Testes: rodar duas vezes não duplica; senha fraca no env é recusada.
  - _Requisitos: FND-01.5_

## Segurança e acesso (server)

- [x] 7. Rate limit distribuído
  - `redis-throttler.storage.ts` (Lua `INCR` + `PEXPIRE`), cinco throttlers nomeados de `rate-limits.ts`, trackers (IP, usuário, IP+HMAC e-mail, IP+HMAC token, usuário+sub-conta), `trust proxy` restrito, 429 `RATE_LIMITED` com `Retry-After`, log sem dados pessoais; fail-closed (503) para `auth`/`invite` e passagem livre nas demais com Redis fora.
  - Testes (controller de teste só no ambiente de teste): cada limite estoura no valor certo; `Retry-After` presente; duas instâncias da api compartilham o contador; Redis parado → rota `auth` 503 e rota comum 200; contadores sobrevivem a reinício da api.
  - _Requisitos: FND-07.1, FND-07.2, FND-07.3, FND-07.4, FND-NF5_

- [x] 8. Autenticação
  - `POST /auth/login`, `/auth/refresh`, `/auth/logout`, `GET /auth/me`; argon2id com hash fictício para tempo constante; `LockoutService` (10 falhas/15 min → 15 min, por HMAC do e-mail, no banco); refresh opaco com HMAC, rotação e detecção de reuso; cookie `httpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`; `JwtAuthGuard` global com `@Public()`; throttler `auth`.
  - Testes: login ok; senha errada, inativo e convite pendente → mesmo 401 `INVALID_CREDENTIALS`; lockout persiste e responde `ACCOUNT_LOCKED`; refresh rotaciona; reuso revoga tudo; logout revoga e limpa cookie; atributos do cookie; **rotas `@Public()` registradas = lista fechada do design**.
  - _Requisitos: FND-02.1, FND-02.2, FND-02.3, FND-02.4, FND-02.5, FND-02.6, FND-02.7, FND-NF2, FND-NF4 (cookies), FND-NF5_

- [x] 9. Verificação em duas etapas
  - Porte do TOTP do Financeiro (`totp.ts`, RFC 6238, janela ±1, `totp_last_step`); cifra AES-256-GCM com `TOKEN_ENCRYPTION_KEY` e `keyVersion`; `qrcode`; rotas `totp/setup`, `totp/confirm`, `totp/disable`, `login/totp` com `challengeToken` (5 min, `jti` de uso único no Redis); escopo `totp_setup` sem refresh para OWNER/ADMIN sem 2 etapas.
  - Testes: vetores da RFC 6238; cifra/decifra e adulteração detectada; login com TOTP em dois passos; código reusado → `TOTP_INVALID`; `challengeToken` reusado → 401; OWNER sem TOTP recebe escopo setup e qualquer outra rota → 403 `TOTP_SETUP_REQUIRED`; confirm entrega sessão completa; OWNER/ADMIN não desativam (`TOTP_REQUIRED_FOR_ROLE`).
  - _Requisitos: FND-03.1, FND-03.2, FND-03.3, FND-03.4, FND-03.5, FND-03.7, FND-NF3_

- [x] 10. Permissões e auditoria
  - `PermissionsGuard` + `@Requires()` lendo `permissions.ts`; `AuditService.record()` com `redactForAudit`, IP em HMAC, agência/sub-conta/usuário do contexto; eventos de auth já existentes passam a ser gravados; `GET /audit-logs` com filtros (sub-conta, usuário, ação, período no fuso de São Paulo, datas inclusivas).
  - Testes: 403 `FORBIDDEN` para cada papel sem a permissão em uma rota representativa de cada permissão; auditoria de login/falha/logout/reuso/TOTP; `data` nunca contém senha, token, segredo ou código; filtros da consulta.
  - _Requisitos: FND-05.6, FND-05.7, FND-10.1 (auth), FND-10.2, FND-10.3_

- [x] 11. Usuários e papéis
  - `GET /users` (busca, papel, status, ordenação por enum), `PATCH /users/:id`, `deactivate`/`activate`, `reset-totp` (OWNER) e `cli/reset-totp.ts`; regra `LAST_OWNER` com `FOR UPDATE`; `USERS_MANAGE_OWNERS`; revogação dos refresh ao mudar papel ou desativar; auditoria.
  - Testes: `LAST_OWNER` em rebaixar e desativar (inclusive duas requisições concorrentes); ADMIN não cria nem promove OWNER; mudança de papel derruba o refresh; reset de TOTP pela API e pela CLI com auditoria.
  - _Requisitos: FND-05.4, FND-05.7, FND-05.8, FND-05.9, FND-02.8, FND-03.6, FND-10.1 (usuários)_

- [x] 12. Convites e e-mail
  - `SmtpMailAdapter` (Mailpit em dev); fila `mail` com job `invite-email` no worker (5 tentativas, backoff, `removeOnComplete`); `POST /users/invite`, `resend-invite`, `POST /invites/inspect`, `/invites/accept`; token 32 bytes no fragmento, SHA-256 no banco, 72 h, uso único; throttler `invite`.
  - Testes: convite cria usuário pendente e o e-mail chega ao Mailpit com link `#token=`; aceite define senha e invalida o link; expirado, usado e inexistente → mesmo `INVITE_INVALID`; reenvio invalida o anterior; `INVITE_NOT_PENDING`; `EMAIL_IN_USE`; política de senha.
  - _Requisitos: FND-05.1, FND-05.2, FND-05.3, FND-05.4, FND-05.10, FND-10.1 (convites)_

- [x] 13. Sub-contas, membros e isolamento
  - `LocationGuard` (uuid inválido, inexistente, sem vínculo → 404 `LOCATION_NOT_FOUND`; arquivada + escrita → 409 `LOCATION_ARCHIVED`); rotas de `/locations` e `/locations/:locationId/members`; nome único entre ativas; `MEMBER_ONLY`; auditoria.
  - Suíte `test/isolation`: tabela de casos (usuário da sub-conta A contra recursos da B → 404) + **meta-teste** que lista as rotas do Nest com `DiscoveryService` e falha se alguma rota de sub-conta não tiver caso.
  - Testes: CRUD, `LOCATION_NAME_TAKEN`, fuso inválido, arquivar/reativar, lista só com as acessíveis por papel, membros (incluir, trocar papel, remover).
  - _Requisitos: FND-04.1, FND-04.2, FND-04.3, FND-04.4, FND-04.5, FND-05.5, FND-06.1, FND-06.2, FND-06.3, FND-06.7, FND-10.1 (sub-contas)_

- [x] 14. Biblioteca de mídia (server)
  - `S3StorageAdapter` (RustFS em teste via Testcontainers, ADR-013): presign `PUT` com `Content-Type`/`Content-Length`, `HEAD`, `DELETE`; rotas `assets/uploads`, `complete` (idempotente), lista (tipo, busca literal, ordenação por enum, paginação), detalhe, `DELETE`; fila `media` com `delete-object`; throttler `upload`; `publicUrl`; auditoria. Casos novos na suíte de isolamento.
  - Testes: MIME fora da lista e tamanho acima do limite → 422; upload real no RustFS + `complete` → `READY`; tamanho ou tipo divergente → `MEDIA_UPLOAD_MISMATCH` e objeto apagado; `complete` repetido devolve o mesmo asset; envio com tamanho diferente do assinado é recusado pelo storage; exclusão remove linha e objeto; asset da sub-conta B → 404.
  - _Requisitos: FND-09.1, FND-09.2, FND-09.3, FND-09.4, FND-09.6, FND-08.2, FND-10.1 (mídia)_

- [x] 15. Scheduler
  - Trava `scheduler:lock` (NX, PX 60 s) e heartbeat a cada 15 s; segunda instância fica em espera; `GET /health/scheduler` (503 se > 120 s); limpeza diária às 04:00 (America/Sao_Paulo) com o cliente de sistema enfileirando `delete-object` por asset `PENDING` > 24 h.
  - Testes: com duas instâncias, só uma faz heartbeat e a outra assume quando a primeira para; health 503 sem heartbeat; limpeza remove só pendentes antigos e respeita o tenant no worker.
  - _Requisitos: FND-12.2, FND-12.3, FND-09.5, FND-06.6_

- [x] 16. Suíte de injeção
  - `test/security/injection.spec.ts`: payloads (`' OR 1=1 --`, `'; DROP TABLE users; --`, `%`, `_`, byte nulo, unicode, uuid malformado, JSON com chaves extras e `__proto__`) em todo `search`, `sort`, `action`, id de rota e corpo das rotas existentes.
  - Testes: resposta 400 ou busca literal; nenhum erro de banco no log; contagens das tabelas intactas depois da suíte.
  - _Requisitos: FND-08.1, FND-08.2, FND-08.4_

## Web

- [x] 17. Scaffold do web
  - Definir a direção visual com `impeccable` (tokens, tipografia, cores) antes de codar as telas.
  - Vite + React + TS, Tailwind, shadcn/ui, React Router, TanStack Query; `lib/api.ts` (Bearer em memória, refresh com Web Locks e deduplicação, `ApiError`, `redirect` só com caminho interno); `RequireAuth`, `RequirePermission`; `AppLayout` com menu lateral responsivo (gaveta < 768 px) e `LocationSwitcher` (busca, mantém a seção, lembra a última); `states.tsx`; Sentry opcional.
  - Testes de componente: refresh transparente repete a chamada; falha no refresh → `/login?redirect=` e `redirect` externo ignorado; duas abas não disparam refresh duplo; menu e botões por papel; seletor troca `/l/A/midia` → `/l/B/midia`; estados vazio/carregando/erro com "Tentar de novo".
  - _Requisitos: FND-11.2, FND-11.3, FND-11.4, FND-11.5, FND-11.6, FND-13.4 (web)_

- [x] 18. Telas de autenticação e conta
  - `/login`, `/login/2fa`, `/configurar-2fa` (QR + confirmação), `/convite` (lê `#token`, mostra nome e e-mail, define senha com a política), `/conta` (ativar/desativar 2 etapas, sair).
  - Testes de componente: fluxo senha → código; escopo setup força `/configurar-2fa`; mensagens de erro por código (`INVALID_CREDENTIALS`, `ACCOUNT_LOCKED`, `TOTP_INVALID`, `INVITE_INVALID`, `PASSWORD_POLICY`); token do convite nunca vai para a query string.
  - _Requisitos: FND-11.1, FND-03.1, FND-03.3, FND-05.2_

- [x] 19. Telas da agência
  - `/agencia/sub-contas` (criar, renomear, fuso, arquivar/reativar), `/agencia/usuarios` (convidar, reenviar, papel, ativar/desativar, reset de 2 etapas só para OWNER), `/agencia/auditoria` (filtros na URL). Páginas, filtros e ordenação na URL.
  - Testes de componente: formulários com os schemas do `shared`; erros `LOCATION_NAME_TAKEN`, `LAST_OWNER`, `EMAIL_IN_USE`; ADMIN não vê opção de OWNER.
  - _Requisitos: FND-11.7, FND-04.1, FND-05.4, FND-10.2_

- [x] 20. Telas da sub-conta
  - `/l/:locationId/midia`: grade com miniatura de imagem e ícone para vídeo/PDF, upload por arrastar ou botão com progresso (XHR), validação de tipo e tamanho antes de pedir a URL, filtro por tipo, busca, ordenação, excluir com confirmação. `/l/:locationId/configuracoes`: nome e fuso (edição só OWNER/ADMIN), membros (incluir, trocar papel, remover).
  - Testes de componente: upload com progresso e estado final; arquivo inválido barrado no cliente com a mesma regra do `shared`; VIEWER não vê upload nem excluir; sub-conta arquivada mostra aviso e bloqueia ações.
  - _Requisitos: FND-11.7, FND-09.4, FND-04.4, FND-05.5_

- [x] 21. Acessibilidade e Sentry no server
  - Testes `axe` em todas as telas da fundação; foco visível, rótulos ARIA em pt-BR, contraste AA, navegação por teclado (seletor, menus, diálogos, upload). Sentry no server com `SENTRY_DSN` opcional e filtro de dados sensíveis.
  - Testes: `axe` sem violações sérias; teste de teclado no seletor e no upload; evento de erro enviado ao Sentry (transporte simulado) sem dados sensíveis.
  - _Requisitos: FND-11.8, FND-NF6, FND-13.4 (server)_

- [x] 22. Teste de carga local
  - Seed de volume (50 sub-contas, 100 mil assets, usuários) e script (k6 ou autocannon, ADR se nova dependência) medindo p95 das rotas de leitura (`/locations`, `/assets`, `/audit-logs`, `/users`); índices ajustados se preciso (com migration e `data-model.md`).
  - Testes: relatório com p95 < 300 ms anexado ao `docs/testes/carga-fundacao.md`.
  - _Requisitos: FND-NF1_

## Produção (depende de subdomínio, SMTP da Hostinger e conta Cloudflare)

- [x] 23. Artefatos de produção (validados localmente)
  - `Dockerfile` multi-stage (`server` e `web`); `infra/docker-compose.yml` com limites por serviço, `web`/`api` na rede externa `edge`, nada publicado; `infra/edge/` (Caddy de borda com os dois subdomínios, HSTS, `request_body max_size 1MB`, Uptime Kuma em `status.<dominio>`); `deploy.yml` (GHCR com tag do commit → SSH → pull → migrate com `crm_owner` → up → espera health; rollback por `APP_VERSION`); contêiner `backup` (`pg_dump` diário 03:30 + `rclone` para o R2, 30 dias) e `restore-test.sh`; `disk-check.sh`; `docs/deploy.md` com checklist de hardening e o passo a passo da mudança no Financeiro.
  - Testes: stack de produção sobe localmente com o edge e um subdomínio de teste (`*.localhost`); `caddy validate`; backup e restauração com contagens iguais; rollback para a imagem anterior funciona; body > 1 MB barrado no Caddy.
  - _Requisitos: FND-14.1, FND-14.2, FND-14.3, FND-14.4, FND-07.5 (proxy), FND-NF4 (HSTS)_

- [x] 24. Mídia provisória no RustFS da VPS (ADR-016, validada localmente)
  - Serviços `rustfs` e `s3-init` no `infra/docker-compose.yml`; site `media.<dominio>` no Caddy de borda (sem limite de corpo, alias na rede `edge`); `worker` na rede `edge`; CORS para `APP_URL` sem cabeçalho duplicado; `.env` de exemplo e `docs/deploy.md` (monitor, disco, backup sem R2).
  - Testes (manual, registrado em `docs/deploy.md`): stack de produção em `*.localhost` atrás do edge; `caddy validate`; upload pela URL pré-assinada através do Caddy, `complete` pela api (HEAD pelo endereço público) e leitura pública; preflight CORS de `APP_URL` aceito e de outra origem sem cabeçalho; arquivo > 1 MB aceito em `media.` e recusado em `/api`.
  - _Requisitos: FND-14.1, FND-09 (upload em produção)_

- [x] 25. Primeiro deploy na VPS do Financeiro
  - Conferir plano e uso da VPS; criar subdomínios (`app.`, `status.`, `media.`) e DNS; SMTP da Hostinger; segredos do GitHub (`VPS_*`) e login no GHCR; janela combinada para mover o Financeiro para trás do edge (ADR-010); hardening conferido (SSH por chave, firewall 22/80/443, fail2ban, atualizações automáticas, swap); primeiro deploy pelo CI; Kuma com alertas.
  - Testes (manual, registrado em `docs/deploy.md`): os dois sistemas respondem por HTTPS; `/health` e `/health/scheduler` verdes no Kuma; alerta de queda recebido; upload de mídia de ponta a ponta; backup do dia no volume (R2 quando existir); restauração testada.
  - _Requisitos: FND-14.2, FND-14.3, FND-14.4, FND-14.5_
