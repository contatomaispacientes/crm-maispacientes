# 00 — Fundação · Design

> Status: **Aprovado** · Implementa: `FND-01` … `FND-14`, `FND-NF1` … `FND-NF6`
> Base: SisteminhaFinanceiro (auth, TOTP, auditoria, filas, CI). O que é portado está marcado com **[porte]**; o resto é novo ou adaptado à tenancy.

## Visão geral

```
apps/server/
├── prisma/{schema.prisma, migrations/, seed.ts}
│   └── migrations/0000_roles_and_rls/       roles, grants e funções de apoio ao RLS (SQL puro)
├── src/
│   ├── main.api.ts · main.worker.ts · main.scheduler.ts        (FND-12.1)
│   ├── app/{api.module.ts, worker.module.ts, scheduler.module.ts, core.module.ts}
│   ├── config/env.schema.ts                                     (FND-01.4) [porte]
│   ├── common/
│   │   ├── tenant/{tenant-context.ts, location.guard.ts, run-in-tenant.ts}   (FND-06)
│   │   ├── auth/{jwt-auth.guard.ts, permissions.guard.ts, public.decorator.ts, requires.decorator.ts}
│   │   ├── throttling/{throttler.config.ts, redis-throttler.storage.ts, trackers.ts}   (FND-07)
│   │   ├── pipes/zod-validation.pipe.ts                         (FND-08.1) [porte]
│   │   └── filters/domain-exception.filter.ts                   [porte]
│   ├── prisma/{app-prisma.service.ts, system-prisma.service.ts, tenant-extension.ts}
│   ├── integrations/{storage/s3-storage.adapter.ts, mail/smtp-mail.adapter.ts}
│   ├── queues/{queues.module.ts, mail.processor.ts, media.processor.ts}
│   ├── modules/
│   │   ├── auth/      login, refresh, logout, TOTP, lockout, convites   [porte + convites]
│   │   ├── users/     usuários da agência, papéis
│   │   ├── locations/ sub-contas e membros
│   │   ├── media/     uploads, biblioteca
│   │   ├── audit/     registro e consulta                             [porte + location_id]
│   │   ├── health/    /health, /health/scheduler e /health/worker
│   │   └── scheduling/ heartbeat e trava de instância única (Fase 1)
│   └── cli/reset-totp.ts                                         (FND-03.6, último OWNER sem celular) [porte]
└── test/{integration/, isolation/, security/, setup-containers.ts}

apps/web/src/
├── main.tsx · router.tsx
├── lib/{api.ts, auth.ts, query.ts, permissions.ts}
├── layouts/{AppLayout.tsx, AuthLayout.tsx}
├── components/{ui/ (shadcn), states.tsx, location-switcher.tsx, page-header.tsx, pagination-bar.tsx}
└── features/{auth, agency-locations, agency-users, audit, media, location-settings, account}

packages/shared/src/
├── enums.ts · permissions.ts · rate-limits.ts · media-limits.ts · password.ts · date.ts
└── schemas/{auth, users, locations, media, audit, pagination}.ts

infra/
├── docker-compose.dev.yml   postgres (com init de roles), redis, rustfs (+ criação do bucket via aws-cli), mailpit   (FND-01.2)
├── docker-compose.yml       produção: web, api, worker, scheduler, postgres, redis, backup              (FND-14.1)
├── edge/{docker-compose.yml, Caddyfile}   proxy de borda compartilhado com o Financeiro (ADR-010)
├── postgres/init-roles.sh   cria crm_owner, crm_app, crm_system a partir de variáveis
└── scripts/{backup.sh, restore-test.sh, disk-check.sh}
```

## Dados

Tabelas e políticas conforme `docs/architecture/data-model.md`. Sem mudança de schema neste design.

**Roles e conexões**

| Variável | Role | Usado por |
| --- | --- | --- |
| `DATABASE_MIGRATE_URL` | `crm_owner` | `prisma migrate` (CI, deploy, dev) |
| `DATABASE_URL` | `crm_app` | api, worker |
| `DATABASE_SYSTEM_URL` | `crm_system` | scheduler |

A migration `0000_roles_and_rls` concede:
```sql
ALTER DEFAULT PRIVILEGES FOR ROLE crm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO crm_system;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;          -- crm_app não cria nada (FND-08.5)
```

**Política RLS padrão** (escrita à mão em cada migration que cria tabela de tenant ou de agência):
```sql
ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON assets
  USING      (location_id = nullif(current_setting('app.location_id', true), '')::uuid)
  WITH CHECK (location_id = nullif(current_setting('app.location_id', true), '')::uuid);
```
Classe Agência (`agencies` por `id`; `locations`, `location_users`, `audit_logs` por `agency_id`): mesma forma com `app.agency_id`. Classe Sistema (`users`, `user_invites`, `refresh_tokens`, `auth_lockouts`): sem RLS; só os módulos `auth`, `users`, `locations` (membros) e `audit` (apenas `id` e `name` de `users`, para o nome do autor) as tocam, sempre filtrando por `agency_id` no service.

Um teste de schema (`test/security/rls-coverage.spec.ts`) lê `pg_class`/`pg_policies` e falha se alguma tabela com coluna `location_id` ou `agency_id` estiver sem `relrowsecurity` + `relforcerowsecurity` + política (FND-06.4).

## Contexto do tenant e RLS (FND-06)

**Contexto** (`nestjs-cls`): `{ requestId, userId, agencyId, agencyRole, tokenScope, locationId?, locationRole? }`.

**Extensão do Prisma** (`tenant-extension.ts`), aplicada ao `AppPrismaService`:
```ts
query: {
  $allOperations: async ({ args, query }) => {
    const { agencyId = '', locationId = '' } = tenantContext.get();
    const [, , result] = await base.$transaction([
      base.$executeRaw`SELECT set_config('app.agency_id', ${agencyId}, true)`,
      base.$executeRaw`SELECT set_config('app.location_id', ${locationId}, true)`,
      query(args),
    ]);
    return result;
  },
}
```
- Valores sempre como parâmetro (FND-08.3).
- Para várias operações atômicas, o service usa `db.tenantTransaction(async (tx) => …)`: abre uma transação interativa, roda os dois `set_config` e entrega `tx`.
- Sem contexto (string vazia), as políticas comparam com `NULL` e não retornam linhas (FND-06.4).

**`LocationGuard`** (rotas com `:locationId`):
1. Valida `:locationId` como uuid; inválido → 404 `LOCATION_NOT_FOUND` (não 400, para não diferenciar).
2. Busca a sub-conta com o contexto de agência. Não existe → 404.
3. Papel efetivo: OWNER/ADMIN → `MANAGER`; MEMBER → `location_users.role`; sem vínculo → 404 (FND-06.2).
4. Se a sub-conta está `ARCHIVED` e o método não é GET (exceto `POST .../unarchive`) → 409 `LOCATION_ARCHIVED` (FND-04.4).
5. Grava `locationId` e `locationRole` no contexto.

Recurso de outra sub-conta: o RLS faz o `findUnique` voltar `null` e o service responde 404 `NOT_FOUND` (FND-06.3).

**Jobs** (FND-06.5): `enqueueForTenant(queue, name, data)` exige `{ agencyId, locationId }` no payload (tipado). O processor chama `runInTenant(job.data, () => handler(job))`, que abre o contexto antes de tocar no banco.

**Cliente de sistema** (FND-06.6): `SystemPrismaService` (sem extensão) só pode ser importado de `src/modules/scheduling/**` e `src/modules/health/**`. Regra `no-restricted-imports` no ESLint com override só para essas pastas.

## Permissões (FND-05.6)

`packages/shared/permissions.ts`: matriz única usada pelo `PermissionsGuard` (`@Requires('MEDIA_UPLOAD')`) e pelo `can()` do front.

| Permissão | OWNER | ADMIN | MANAGER | EDITOR | VIEWER |
| --- | --- | --- | --- | --- | --- |
| `LOCATIONS_MANAGE` (criar, renomear, fuso, arquivar) | ✔ | ✔ | — | — | — |
| `USERS_MANAGE` (convidar, papel, ativar/desativar, membros) | ✔ | ✔ | — | — | — |
| `USERS_MANAGE_OWNERS` (criar/promover/rebaixar OWNER) | ✔ | — | — | — | — |
| `USERS_RESET_TOTP` | ✔ | — | — | — | — |
| `AUDIT_VIEW` | ✔ | ✔ | — | — | — |
| `LOCATION_VIEW` (entrar na sub-conta, ver configurações e membros) | ✔ | ✔ | ✔ | ✔ | ✔ |
| `MEDIA_VIEW` | ✔ | ✔ | ✔ | ✔ | ✔ |
| `MEDIA_UPLOAD` | ✔ | ✔ | ✔ | ✔ | — |
| `MEDIA_DELETE` | ✔ | ✔ | ✔ | ✔ | — |

As colunas MANAGER/EDITOR/VIEWER valem para MEMBER dentro de uma sub-conta; OWNER/ADMIN atuam como MANAGER em todas. Permissões de publicar, aprovar e conectar redes entram nas specs 01–03.

## API

Base `/api/v1`. Paginação: `?page` (≥1) e `?pageSize` (1–100, padrão 20) → `Paginated<T> = { items, page, pageSize, total }`. Rate limit por nome (ver Regras 6).

| Método | Rota | Acesso | Corpo / query | Resposta | Requisitos |
| --- | --- | --- | --- | --- | --- |
| POST | `/auth/login` | público · `auth` | `{ email, password }` | 200 `{ accessToken, user }` \| 200 `{ step: 'TOTP', challengeToken }` \| 200 `{ step: 'TOTP_SETUP', accessToken (escopo setup) }` | FND-02.1, 02.2, 02.5, 03.2, 03.3 |
| POST | `/auth/login/totp` | público · `auth` | `{ challengeToken, code }` | 200 `{ accessToken, user }` | FND-03.2, 03.4 |
| POST | `/auth/refresh` | cookie · `auth` | — | 200 `{ accessToken }` + cookie novo | FND-02.3, 02.4 |
| POST | `/auth/logout` | autenticado | — | 204, cookie limpo | FND-02.7 |
| GET | `/auth/me` | autenticado (inclui escopo setup) | — | `{ user, agencyRole, totpEnabled, totpRequired }` | FND-11.4 |
| POST | `/auth/totp/setup` | autenticado (inclui escopo setup) | — | `{ otpauthUrl, qrDataUrl, secret }` | FND-03.1 |
| POST | `/auth/totp/confirm` | autenticado (inclui escopo setup) · `auth` | `{ code }` | 200 `{ accessToken, user }` (sessão completa) | FND-03.1, 03.3 |
| POST | `/auth/totp/disable` | autenticado · `auth` | `{ code }` | 204 | FND-03.1 |
| POST | `/invites/inspect` | público · `invite` | `{ token }` | `{ name, email }` | FND-05.2, 05.3 |
| POST | `/invites/accept` | público · `invite` | `{ token, password }` | 204 | FND-05.2, 05.3, 05.10 |
| GET | `/locations` | autenticado | `?status&search&page&pageSize` | `Paginated<Location>` (só as acessíveis) | FND-04.5 |
| POST | `/locations` | `LOCATIONS_MANAGE` | `{ name, timezone? }` | 201 `Location` | FND-04.1–04.3 |
| GET | `/locations/:locationId` | `LOCATION_VIEW` | — | `Location` + `myRole` | FND-06.1, 06.2 |
| PATCH | `/locations/:locationId` | `LOCATIONS_MANAGE` | `{ name?, timezone? }` | `Location` | FND-04.1–04.3 |
| POST | `/locations/:locationId/archive` · `/unarchive` | `LOCATIONS_MANAGE` | — | `Location` | FND-04.1, 04.4 |
| GET | `/locations/:locationId/members` | `LOCATION_VIEW` | — | `Member[]` | FND-11.7 |
| PUT | `/locations/:locationId/members/:userId` | `USERS_MANAGE` | `{ role }` | `Member` | FND-05.5 |
| DELETE | `/locations/:locationId/members/:userId` | `USERS_MANAGE` | — | 204 | FND-05.5 |
| GET | `/users` | `USERS_MANAGE` | `?search&agencyRole&status&page&pageSize&sort` | `Paginated<User>` | FND-05.4 |
| POST | `/users/invite` | `USERS_MANAGE` (`USERS_MANAGE_OWNERS` se OWNER) | `{ name, email, agencyRole }` | 201 `User` | FND-05.1, 05.9 |
| POST | `/users/:id/resend-invite` | `USERS_MANAGE` | — | 204 | FND-05.4 |
| PATCH | `/users/:id` | `USERS_MANAGE` | `{ name?, agencyRole? }` | `User` | FND-05.4, 05.8, 05.9, 02.8 |
| POST | `/users/:id/deactivate` · `/activate` | `USERS_MANAGE` | — | `User` | FND-05.4, 05.8, 02.8 |
| POST | `/users/:id/reset-totp` | `USERS_RESET_TOTP` | — | 204 | FND-03.6 |
| GET | `/audit-logs` | `AUDIT_VIEW` | `?locationId&userId&action&from&to&page&pageSize` | `Paginated<AuditLog>` | FND-10.2 |
| POST | `/locations/:locationId/assets/uploads` | `MEDIA_UPLOAD` · `upload` | `{ fileName, mime, sizeBytes }` | 201 `{ assetId, uploadUrl, requiredHeaders, expiresAt }` | FND-09.1, 09.2 |
| POST | `/locations/:locationId/assets/:assetId/complete` | `MEDIA_UPLOAD` | — | `Asset` | FND-09.3 |
| GET | `/locations/:locationId/assets` | `MEDIA_VIEW` | `?kind&search&sort&page&pageSize` | `Paginated<Asset>` | FND-09.4 |
| GET | `/locations/:locationId/assets/:assetId` | `MEDIA_VIEW` | — | `Asset` | FND-09.4 |
| DELETE | `/locations/:locationId/assets/:assetId` | `MEDIA_DELETE` | — | 204 | FND-09.4 |
| GET | `/health` | público · `anonymous` | — | `{ db, redis }` (503 se algum falhar) | FND-12.2 |
| GET | `/health/scheduler` | público · `anonymous` | — | `{ lastBeatAt }` (503 se > 120 s) | FND-12.2 |
| GET | `/health/worker` | público · `anonymous` | — | `{ lastHeartbeatAt }` (503 se > 120 s) | FND-12.2 |

`Asset` inclui `publicUrl = MEDIA_PUBLIC_URL + '/' + storage_key` (FND-09.6).

## Schemas (packages/shared)

```ts
const email = z.string().trim().toLowerCase().email().max(254);
const uuid = z.string().uuid();

export const LoginSchema = z.object({ email, password: z.string().min(1).max(200) }).strict();
export const TotpCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
export const TotpLoginSchema = TotpCodeSchema.extend({ challengeToken: z.string().min(20).max(2000) }).strict();

export const InviteTokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export const InviteAcceptSchema = InviteTokenSchema.extend({ password: z.string().max(200) }).strict();
// política em password.ts: validatePassword(password, email) → [] | ['TOO_SHORT' | 'CONTAINS_EMAIL']  (FND-05.10)

export const AgencyRoleEnum = z.enum(['OWNER', 'ADMIN', 'MEMBER']);
export const LocationRoleEnum = z.enum(['MANAGER', 'EDITOR', 'VIEWER']);
export const UserInviteSchema = z.object({ name: z.string().trim().min(2).max(120), email, agencyRole: AgencyRoleEnum }).strict();
export const UserUpdateSchema = z.object({ name: z.string().trim().min(2).max(120), agencyRole: AgencyRoleEnum })
  .partial().strict().refine((v) => Object.keys(v).length > 0);
export const MemberUpsertSchema = z.object({ role: LocationRoleEnum }).strict();

export const TimezoneSchema = z.string().refine(isValidIanaTimezone);   // Intl.supportedValuesOf('timeZone')
export const LocationCreateSchema = z.object({ name: z.string().trim().min(2).max(120), timezone: TimezoneSchema.default('America/Sao_Paulo') }).strict();
export const LocationUpdateSchema = LocationCreateSchema.partial().strict();

export const PaginationSchema = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) });
export const SearchSchema = z.string().trim().max(100).optional();   // texto literal, nunca identificador

export const AssetKindEnum = z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']);
export const AssetSortEnum = z.enum(['created_desc', 'created_asc', 'name_asc', 'size_desc']);       // FND-08.2
export const AssetUploadSchema = z.object({ fileName: z.string().trim().min(1).max(200), mime: z.string().max(100), sizeBytes: z.number().int().positive() }).strict();
export const AssetListQuerySchema = PaginationSchema.extend({ kind: AssetKindEnum.optional(), search: SearchSchema, sort: AssetSortEnum.default('created_desc') }).strict();

export const UserSortEnum = z.enum(['name_asc', 'created_desc', 'last_login_desc']);
export const AuditQuerySchema = PaginationSchema.extend({
  locationId: uuid.optional(), userId: uuid.optional(), action: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(),
  from: z.string().date().optional(), to: z.string().date().optional(),
}).strict();
```

`media-limits.ts` (FND-09.2):

| Tipo | MIME permitidos | Máximo |
| --- | --- | --- |
| IMAGE | `image/jpeg`, `image/png`, `image/webp` | 30 MB |
| VIDEO | `video/mp4`, `video/quicktime` | 1 GB |
| DOCUMENT | `application/pdf` | 100 MB |

`rate-limits.ts` (FND-07.1): `anonymous 60/60s por IP`, `authenticated 300/60s por usuário`, `auth 5/60s por IP+hmac(email)`, `invite 5/900s por IP+hmac(token)`, `upload 60/60s por usuário+sub-conta`.

## Regras e algoritmos

**1. Login** (FND-02.1, 02.2, 02.5, 03.2, 03.3) [porte, adaptado]
1. Rate limit `auth` (Regra 6). Normaliza o e-mail.
2. `LockoutService.check(hmac(email))`: bloqueado → 429 `ACCOUNT_LOCKED` com `retryAfterMinutes` (10 falhas em 15 min → 15 min; tabela `auth_lockouts`, sobrevive a reinício — FND-NF5).
3. Busca o usuário; senha conferida com argon2id **sempre** (com hash fictício quando o usuário não existe, para tempo constante). Falha, inativo ou sem senha (convite pendente) → registra falha, 401 `INVALID_CREDENTIALS`.
4. Senha certa então segue um de três caminhos. O contador zera quando o login se completa: já nesta etapa sem TOTP; com TOTP, só depois do código (FND-03.7).
   - TOTP ativo → devolve `challengeToken` (JWT de 5 min, `purpose: 'totp'`, `jti` de uso único guardado no Redis).
   - OWNER/ADMIN sem TOTP → access token com `scope: 'totp_setup'`, **sem refresh**. O `JwtAuthGuard` só aceita esse escopo em `/auth/me`, `/auth/totp/setup`, `/auth/totp/confirm` e `/auth/logout`; qualquer outra rota → 403 `TOTP_SETUP_REQUIRED`.
   - Caso contrário → sessão completa.
5. Sessão completa = access JWT (15 min, `{ sub, agencyId, agencyRole, scope: 'full' }`) + refresh opaco (32 bytes) guardado como HMAC-SHA256 em `refresh_tokens`, cookie `refresh_token` `httpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`.
6. Auditoria `auth.login` ou `auth.login_failed` (`{ reason }`, sem senha).

**2. Refresh** (FND-02.3, 02.4) [porte]: token encontrado e válido → revoga, emite novo par. Token revogado reutilizado → revoga todos do usuário, auditoria `auth.refresh_reuse`, 401. Inatividade > 7 dias → 401. No front, a renovação é serializada entre abas com Web Locks e deduplicada na aba (lição do Financeiro: duas abas renovando juntas disparavam a detecção de reuso).

**3. TOTP** (FND-03) [porte do ADR-017 do Financeiro]: RFC 6238, SHA1, 6 dígitos, 30 s, janela ±1, segredo de 20 bytes cifrado com AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, obrigatória — sem a derivação de fallback do Financeiro). `totp_last_step` impede reuso (FND-03.4). Setup grava o segredo com `totp_enabled_at = null`; `confirm` com código válido define `totp_enabled_at`. `disable` para OWNER/ADMIN → 409 `TOTP_REQUIRED_FOR_ROLE`. Código errado ou reusado em `login/totp`, `confirm` e `disable` → 401 `TOTP_INVALID` e conta uma falha no mesmo bloqueio da senha (chave: HMAC do e-mail); bloqueado, as três rotas respondem 429 `ACCOUNT_LOCKED` (FND-03.7). Ação que não combina com o estado da conta é recusada: `setup` ou `confirm` com as 2 etapas já ativas → 409 `TOTP_ALREADY_ENABLED` (senão um `setup` apagaria a proteção sem pedir código); `confirm` sem `setup` → 409 `TOTP_SETUP_MISSING`; `disable` sem 2 etapas ativas → 409 `TOTP_NOT_ENABLED`. O `challengeToken` é consumido só quando o código está certo: errar a digitação não volta para a tela de senha. `reset-totp` (OWNER) limpa segredo e revoga sessões do alvo; se o alvo é OWNER/ADMIN, ele reconfigura no próximo login. Para o único OWNER sem celular: `cli/reset-totp.ts <email>` no servidor, com auditoria de origem CLI. Sem códigos de recuperação nesta spec.

**4. Convites** (FND-05.1–05.4)
1. `invite`: e-mail já existe → 409 `EMAIL_IN_USE`. Cria `users` (`password_hash = null`, `active = true`) e `user_invites` (token = 32 bytes base64url; guarda SHA-256; expira em 72 h). Enfileira e-mail (Jobs).
2. Link: `${APP_URL}/convite#token=...` — o token vai no fragmento, que o navegador não envia ao servidor nem no `Referer`.
3. `inspect`/`accept`: procura por SHA-256; ausente, expirado ou `used_at` preenchido → 400 `INVITE_INVALID` (mesma resposta para os três). `accept` valida a senha (`PASSWORD_POLICY` com os motivos), grava argon2id, marca `used_at`. Não faz login automático.
4. `resend-invite`: marca convites abertos do usuário como usados e cria outro. Usuário que já tem senha → 409 `INVITE_NOT_PENDING`.

**5. Papéis e último OWNER** (FND-05.4, 05.8, 05.9, 02.8): alterar papel, desativar ou rebaixar roda em transação com `SELECT ... FOR UPDATE` nos OWNER ativos da agência; se a operação deixaria zero → 409 `LAST_OWNER`. Mexer em OWNER (criar, promover, rebaixar, desativar) exige `USERS_MANAGE_OWNERS`. "OWNER ativo" é quem consegue entrar (ativo e com senha; convite pendente não conta). Reativar um OWNER também exige a permissão. Na mesma transação, depois da trava, o papel de quem age é relido do banco (inativo → 401; sem a permissão → 403), porque o do access token pode ter até 15 min. Mudar papel ou desativar revoga todos os refresh do usuário, **apagando** as linhas: um token só marcado como revogado contaria como reuso (FND-02.4) na próxima renovação. Quem deixa de ser MEMBER perde os vínculos de `location_users`. `reset-totp` é só para outro usuário (a própria conta → 403). Vincular a sub-conta só aceita MEMBER (`MEMBER_ONLY` para OWNER/ADMIN).

**6. Rate limit** (FND-07)
- `@nestjs/throttler` com cinco throttlers nomeados; storage Redis próprio (`redis-throttler.storage.ts`, `INCR` + `PEXPIRE` em script Lua atômico, chaves `rl:{nome}:{tracker}`), compartilhado entre réplicas (FND-07.3).
- Trackers: `anonymous` = IP; `authenticated` = `userId`; `auth` = IP + HMAC(e-mail do corpo); `invite` = IP + HMAC(token); `upload` = `userId` + `locationId`. Requisição sem usuário no contexto usa `anonymous`; com usuário, `authenticated`; `@RateLimit('auth' | 'invite' | 'upload')` soma o limite específico. Sem e-mail no corpo (refresh, TOTP), `auth` usa IP + `userId` quando há sessão e só o IP quando não há; `invite` sem token usa só o IP. O HMAC usa `HASH_SECRET`. O guard de autenticação precisa ser registrado antes do `RateLimitGuard`.
- IP: `trust proxy` configurado só para a rede do proxy; em dev, IP do socket.
- Excedeu → 429 `RATE_LIMITED`, `Retry-After` em segundos, log `rate_limited` com nome do limite e tracker em hash (FND-07.2).
- Redis indisponível: rotas com `auth` ou `invite` → 503 `SERVICE_UNAVAILABLE`; demais rotas seguem sem contar e o `/health` acusa (FND-07.4).
- Corpo máximo de 1 MB: `request_body max_size 1MB` no Caddy para `/api/*` e `json({ limit: '1mb' })` no Nest (vale também em dev) → 413 `PAYLOAD_TOO_LARGE` (FND-07.5).

**7. SQL injection e validação** (FND-08)
- `ZodValidationPipe` global em params, query e corpo; schemas `strict()` → 400 `VALIDATION_ERROR` com `details` (campo, mensagem em pt-BR) (FND-08.1).
- Rota sem `@Query` recusa qualquer query, e rota sem `@Body` recusa corpo com conteúdo (inclusive o que não é JSON), com o mesmo 400 `VALIDATION_ERROR`; `{}` vale como sem corpo. É o `UndeclaredInputInterceptor` global, que roda depois dos guards: 401, 404 e 403 vêm antes (FND-08.1).
- Ordenação: `AssetSortEnum`/`UserSortEnum` mapeados no servidor para objetos `orderBy` fixos. Nenhum campo do cliente vira identificador (FND-08.2).
- Busca: `contains` do Prisma com `mode: 'insensitive'` (parametrizado). Caracteres `%` e `_` escapados para busca literal.
- ESLint (`no-restricted-properties` + `no-restricted-syntax`) proíbe `$queryRawUnsafe`, `$executeRawUnsafe` e `Prisma.raw`; o CI roda o lint (FND-08.3).
- `crm_app` sem `CREATE` em schema e sem ser dono de tabelas (FND-08.5).

**8. Upload de mídia** (FND-09)
1. `uploads`: classifica o `mime` pela tabela de `media-limits` (fora → 422 `MEDIA_TYPE_NOT_ALLOWED`; acima do máximo → 422 `MEDIA_TOO_LARGE`). Cria `assets` `PENDING` com `storage_key = locations/{locationId}/assets/{assetId}` (o `fileName` só é guardado sanitizado para exibição). Gera URL pré-assinada `PUT` (15 min) com `Content-Type` e `Content-Length` assinados: o storage recusa um envio diferente.
2. Front envia o arquivo direto ao storage (XHR, para mostrar progresso) e chama `complete`.
3. `complete`: `HEAD` no objeto. Ausente, tamanho ou tipo diferentes → apaga objeto e linha, 422 `MEDIA_UPLOAD_MISMATCH`. Confere → `READY`. Já `READY` → devolve o asset (idempotente).
4. `DELETE`: apaga a linha e enfileira a remoção do objeto (idempotente).
5. Largura, altura e duração ficam nulas nesta spec (extração entra no composer).
6. Bucket de mídia com leitura pública por chave e listagem desabilitada; chaves com uuid v4 (FND-09.6). CORS do bucket só para `APP_URL`, métodos `PUT`/`GET`.

**9. Scheduler** (FND-12.3): ao subir, tenta a trava `SET scheduler:lock <instanceId> NX PX 60000`; sem trava → loga e fica em espera, tentando a cada 30 s. Com trava, a cada 15 s renova a trava e grava `scheduler:heartbeat = now`. `/health/scheduler` lê o heartbeat: mais de 120 s ou ausente → 503.

**10. Variáveis de ambiente** (FND-01.4) [porte]: `env.schema.ts` (zod) valida no boot de cada processo; falha imprime só os nomes e o problema (`TOKEN_ENCRYPTION_KEY: deve ter 64 caracteres hex`), nunca o valor, e encerra com código 1.

**11. Auditoria** (FND-10): `AuditService.record({ action, entity, entityId, data })` lê agência, sub-conta e usuário do contexto. `data` passa por `redactForAudit()` (remove `password`, `token`, `secret`, `code`; e-mail mascarado `g***@d***.com`). IP gravado como HMAC. Ações: `auth.login`, `auth.login_failed`, `auth.logout`, `auth.refresh_reuse`, `auth.totp_enabled`, `auth.totp_disabled`, `auth.totp_reset`, `location.created`, `location.updated`, `location.archived`, `location.unarchived`, `user.invited`, `user.invite_resent`, `user.invite_accepted`, `user.updated`, `user.deactivated`, `user.activated`, `member.upserted`, `member.removed`, `asset.uploaded`, `asset.deleted`. Falha de login de e-mail sem conta não vira linha (sem agência): só log. A consulta devolve `userName` junto de `userId`; o `ipHash` não sai na resposta.

**12. Base de segurança** (FND-02.6, FND-NF2, FND-NF3, FND-NF4)
- `JwtAuthGuard` global; só `@Public()` libera, e apenas em: `auth/login`, `auth/login/totp`, `auth/refresh`, `invites/inspect`, `invites/accept`, `health`, `health/scheduler`, `health/worker`. Um teste lista as rotas públicas registradas e compara com essa lista fechada (FND-02.6).
- Senhas com argon2id (parâmetros padrão da lib, ≥ 19 MiB de memória). `.env` no `.gitignore`; `.env.example` versionado sem valores reais (FND-NF2).
- `TOKEN_ENCRYPTION_KEY` (64 hex) só em variável de ambiente, nunca no banco; cifra AES-256-GCM com IV aleatório por valor e `keyVersion` no texto cifrado, para permitir rotação futura (FND-NF3, FND-03.5).
- helmet, CORS só para `APP_URL` com `credentials`, HSTS no Caddy, cookies `Secure` (FND-NF4).

**13. Logs** (FND-13.3) [porte]: `nestjs-pino` com `redact` em `req.headers.authorization`, `req.headers.cookie`, `*.password`, `*.token`, `*.challengeToken`, `*.code`, `*.secret`, `*.email`; campos `requestId` (`x-request-id`), `userId`, `locationId` vindos do contexto.

## Jobs e eventos

| Fila | Job | Quem enfileira | Tenant | Retry | Requisitos |
| --- | --- | --- | --- | --- | --- |
| `mail` | `invite-email` | users (convite/reenvio) | agência | 5 tentativas, backoff exponencial 30 s | FND-05.1 |
| `media` | `delete-object` | media (DELETE, `complete` falho) e scheduler (limpeza) | sub-conta | 5 tentativas | FND-09.4, 09.5 |

- Limpeza diária (FND-09.5): o scheduler, com o cliente de sistema, busca às 04:00 (America/Sao_Paulo) `assets` `PENDING` com mais de 24 h (só `id` e `location_id`) e enfileira um `delete-object` por asset com o tenant; o worker apaga objeto e linha dentro do tenant.
- O job `invite-email` carrega o token em claro (necessário para montar o link): `removeOnComplete: true`, `removeOnFail: { age: 86400 }`. Redis só na rede interna.
- Ids de job sem `:` (lição do Financeiro, ADR-010 de lá).

## Erros

| Código | HTTP | Quando |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | zod falhou (`details`) — FND-08.1 |
| `INVITE_INVALID` | 400 | convite inexistente, expirado ou usado — FND-05.3 |
| `PASSWORD_POLICY` | 400 | senha fora da política (`details.reasons`) — FND-05.10 |
| `INVALID_CREDENTIALS` | 401 | FND-02.2 |
| `UNAUTHORIZED` | 401 | sem token, token inválido/expirado, refresh inválido |
| `TOTP_INVALID` | 401 | código errado ou reusado — FND-03.2, 03.4 |
| `FORBIDDEN` | 403 | permissão insuficiente — FND-05.7 |
| `TOTP_SETUP_REQUIRED` | 403 | sessão de escopo setup fora das rotas permitidas — FND-03.3 |
| `LOCATION_NOT_FOUND` | 404 | sub-conta inexistente ou sem acesso — FND-06.2 |
| `NOT_FOUND` | 404 | recurso inexistente ou de outra sub-conta — FND-06.3 |
| `EMAIL_IN_USE` | 409 | FND-05.1 |
| `LOCATION_NAME_TAKEN` | 409 | FND-04.2 |
| `LOCATION_ARCHIVED` | 409 | escrita em sub-conta arquivada — FND-04.4 |
| `LAST_OWNER` | 409 | FND-05.8 |
| `MEMBER_ONLY` | 409 | vincular OWNER/ADMIN a sub-conta — FND-05.5 |
| `INVITE_NOT_PENDING` | 409 | reenviar convite de quem já tem senha — FND-05.4 |
| `TOTP_REQUIRED_FOR_ROLE` | 409 | OWNER/ADMIN tentando desativar — FND-03.3 |
| `TOTP_ALREADY_ENABLED` | 409 | `setup` ou `confirm` com as 2 etapas já ativas — FND-03.1 |
| `TOTP_SETUP_MISSING` | 409 | `confirm` sem `setup` antes — FND-03.1 |
| `TOTP_NOT_ENABLED` | 409 | `disable` sem 2 etapas ativas — FND-03.1 |
| `PAYLOAD_TOO_LARGE` | 413 | corpo > 1 MB — FND-07.5 |
| `MEDIA_TYPE_NOT_ALLOWED` | 422 | FND-09.2 |
| `MEDIA_TOO_LARGE` | 422 | FND-09.2 |
| `MEDIA_UPLOAD_MISMATCH` | 422 | FND-09.3 |
| `ACCOUNT_LOCKED` | 429 | FND-02.5 (`details.retryAfterMinutes`) |
| `RATE_LIMITED` | 429 | FND-07.2 (`Retry-After`) |
| `INTERNAL_ERROR` | 500 | inesperado; detalhes só no log e no Sentry |
| `SERVICE_UNAVAILABLE` | 503 | Redis fora em rota de auth — FND-07.4; health com falha |

Formato: `{ error: { code, message, details? } }` [porte].

## Front

**Rotas** (FND-11.1, 11.3, 11.7)

| Rota | Tela | Permissão |
| --- | --- | --- |
| `/login`, `/login/2fa` | Login e código TOTP | público |
| `/configurar-2fa` | QR code + confirmação (escopo setup ou conta) | autenticado |
| `/convite` | Aceite de convite (lê `#token`) | público |
| `/` | Redireciona para a última sub-conta usada; sem ela, para `/agencia/sub-contas` (quem tem `LOCATIONS_MANAGE`) ou para a primeira sub-conta liberada (MEMBER); sem nenhuma, avisa que não há sub-conta liberada | autenticado |
| `/agencia/sub-contas` | Lista, criar, renomear, fuso, arquivar | `LOCATIONS_MANAGE` |
| `/agencia/usuarios` | Lista, convidar, papel, ativar/desativar, reset 2 etapas | `USERS_MANAGE` |
| `/agencia/auditoria` | Filtros na URL | `AUDIT_VIEW` |
| `/l/:locationId/midia` | Biblioteca: grade, upload com progresso, filtros, busca, excluir | `MEDIA_VIEW` |
| `/l/:locationId/configuracoes` | Nome e fuso (editar só OWNER/ADMIN), membros | `LOCATION_VIEW` |
| `/conta` | Dados, ativar/desativar 2 etapas, sair | autenticado |

- **Seletor de sub-conta** (FND-11.2, 11.3): combobox com busca no topo do menu lateral; trocar de sub-conta mantém a seção (`/l/A/midia` → `/l/B/midia`); a última usada fica em `localStorage` (só o id).
- **`lib/api.ts`** [porte]: base `/api/v1`, Bearer em memória, uma tentativa de refresh no 401 (com Web Locks), `ApiError { code, message, details }`. Falha no refresh → `/login?redirect=<rota>`; `redirect` aceito só como caminho interno (sem `//` nem URL absoluta) (FND-11.4).
- **Estados** (FND-11.6): `states.tsx` com `EmptyState`, `LoadingState` (skeleton) e `ErrorState` (botão "Tentar de novo" que chama `refetch`).
- **Permissões** (FND-11.5): menu e botões filtrados por `can()` do `shared`; uma rota sem permissão mostra 404 da aplicação.
- **Layout** (FND-11.2, 11.8, NF6): menu lateral vira gaveta abaixo de 768 px; utilizável a 375 px; foco visível, rótulos ARIA em pt-BR (textos escritos direto, sem chaves de tradução), contraste AA. O visual é definido com `impeccable`/`ui-ux-pro-max` na tarefa de UI.
- **Filtros e páginas na URL** (`?pagina`, `?busca`, `?tipo`, `?ordem`), como no Financeiro.
- **Componentes shadcn**: Button, Input, Select, Combobox (Command + Popover), Dialog, AlertDialog, Sheet, Table, Badge, Tabs, Skeleton, Progress, DropdownMenu, sonner.

## Infraestrutura

**Dev** (FND-01.1, 01.2, 01.3, 01.5)
- Workspaces pnpm: `apps/server`, `apps/web`, `packages/shared` (`pnpm-workspace.yaml`), Node LTS em `.nvmrc` e `engines`.
- `infra/docker-compose.dev.yml`: `postgres:17` (com `init-roles.sh` em `/docker-entrypoint-initdb.d`), `redis:7` (`noeviction`, AOF), `rustfs` (ADR-013) + serviço `amazon/aws-cli` que cria o bucket `crm-media` com leitura pública por chave, `mailpit`. Portas publicadas só em `127.0.0.1` e diferentes das do SisteminhaFinanceiro, para os dois ambientes de dev coexistirem.
- `pnpm dev` = `pnpm -r --parallel dev` (lição do Financeiro: `&` roda em série no Windows): web (Vite), server em 3 processos (`nest start --watch` com entrypoints diferentes).
- `postinstall` na raiz compila o `shared` e roda `prisma generate`.
- `pnpm db:seed`: agência "Mais Pacientes", OWNER `SEED_OWNER_EMAIL`/`SEED_OWNER_PASSWORD` (política aplicada), sub-contas "Clínica Exemplo A" e "Clínica Exemplo B", usuários `admin@`, `manager@`, `editor@`, `viewer@` (`*.crmsociais.local`) com vínculos à "Clínica Exemplo A" (a B fica sem membros, para conferir o isolamento). Os usuários de exemplo usam a senha de `SEED_OWNER_PASSWORD`. Com `NODE_ENV=production`, cria só a agência e o OWNER. Idempotente: só cria o que falta e nunca sobrescreve o que existe (nem senhas); a agência tem ID fixo e o seed roda como `crm_app`, com o RLS valendo.
- Callbacks OAuth das próximas specs em dev: túnel (cloudflared) para a api local.

**Produção** (FND-14 — executada quando houver subdomínio, ADR-010)
- `Dockerfile` multi-stage na raiz: alvo `server` (os 3 processos; `node dist/main.<processo>.js`) e alvo `web` (Caddy servindo o build estático na porta 80, sem TLS).
- `infra/docker-compose.yml`: `web`, `api`, `worker`, `scheduler` (mesma imagem), `postgres`, `redis`, `backup`; limites de CPU e memória por serviço; `web` e `api` na rede externa `edge`; nenhuma porta publicada.
- `infra/edge/`: Caddy de borda (único com 80/443) roteando `app.<dominio>` → `/api/*`, `/oauth/*`, `/ws/*` para `crm-api:3000`, resto para `crm-web:80`; e o domínio do Financeiro para o `web` dele. `caddy validate` antes de recarregar. HSTS, `request_body max_size 1MB` (FND-NF4, 07.5).
- **CI** (FND-13.1): `.github/workflows/ci.yml` em todo push e PR: `pnpm install --frozen-lockfile` → lint → typecheck → testes unitários → integração, isolamento e segurança com Testcontainers (Postgres e Redis reais) → build. Actions fixadas por commit. Entra já na primeira tarefa, antes do domínio existir.
- **Deploy** (FND-14.2): `deploy.yml` (main após CI verde): build e push das imagens no GHCR com tag do commit → SSH na VPS → `docker compose pull` → `docker compose run --rm migrate` (imagem `tools`, `prisma migrate deploy` com `DATABASE_MIGRATE_URL`) → `up -d` → espera `/health` saudável. Rollback: `APP_VERSION=<sha anterior> docker compose up -d`. Build fora da VPS para não disputar CPU com o Financeiro.
- **Mídia provisória** (ADR-016): serviço `rustfs` (volume próprio, console desligado, sem porta) na rede `edge` com o alias `crm-media`; serviço `s3-init` (mesmo `init-bucket.sh` do dev) cria o bucket com leitura pública por chave e o CORS de `APP_URL`. O Caddy de borda serve `media.<dominio>` → `crm-media:9000`, sem o limite de corpo do app, e tem o domínio de mídia como alias na rede `edge`: api e worker (que também entra na `edge`) chegam ao RustFS pelo mesmo endereço público assinado na URL, sem sair da VPS. `S3_ENDPOINT=https://media.<dominio>`, `MEDIA_PUBLIC_URL=https://media.<dominio>/<bucket>`. Nenhuma linha de código muda; voltar ao R2 é trocar variáveis.
- **Backup** (FND-14.3): contêiner `backup` com `pg_dump -Fc` diário às 03:30 e `rclone` para o R2 (retenção de 30 dias). Até a conta Cloudflare existir: cópia local em volume (30 dias) + snapshot semanal da Hostinger. `restore-test.sh` restaura num contêiner descartável e compara contagens; procedimento em `docs/deploy.md`.
- **Monitoramento** (FND-14.4): Uptime Kuma (no Compose do edge, rota `status.<dominio>` com basic auth) checando `/api/v1/health`, `/api/v1/health/scheduler` e `/api/v1/health/worker`; `disk-check.sh` (cron) envia push ao Kuma só com disco < 80% (sem push = alerta). Alertas por e-mail/Telegram.
- **Hardening** (FND-14.5): checklist da seção 11.10 da referência em `docs/deploy.md`, conferido na tarefa de produção (a VPS já é do Financeiro; só se ajusta o que faltar).
- Sentry (FND-13.4): `SENTRY_DSN` opcional no server e `VITE_SENTRY_DSN` no web; sem DSN, desligado.
- OpenAPI em `/api/docs` só com `NODE_ENV !== 'production'` (FND-13.2).

## Testes

| Nível | O que cobre | Requisitos |
| --- | --- | --- |
| Unit (shared) | schemas (strict, limites), `validatePassword`, `can()` com a matriz inteira, `media-limits`, timezone | FND-05.6, 05.10, 08.1, 09.2, 04.3 |
| Unit (server) | env schema; TOTP com vetores da RFC 6238; cifra AES-GCM; `redactForAudit`; trackers do rate limit; mapa de ordenação | FND-01.4, 03.4, 03.5, 10.3, 07.1, 08.2, NF3 |
| Integração (rotas públicas) | lista de rotas `@Public()` registradas = lista fechada do design; cookies `Secure`/`SameSite=Strict`; cabeçalhos do helmet e CORS | FND-02.6, NF4 |
| Integração (server, Testcontainers) | login (todos os ramos), refresh com rotação e reuso, logout, lockout persistente, TOTP (setup, confirm, escopo setup, reuso, reset), convites (aceite, expirado, usado, reenvio), papéis e `LAST_OWNER`, sub-contas (CRUD, nome único, arquivada), membros, auditoria e filtros, upload (presign, complete ok e divergente, idempotência, limpeza), health e heartbeat | FND-02.*, 03.*, 04.*, 05.*, 09.*, 10.*, 12.2, 12.3, NF5 |
| **Isolamento** (`test/isolation`) | Uma tabela de casos com **toda** rota que tem `:locationId` ou recurso de sub-conta: usuário de A lê/escreve recurso de B → 404. Um meta-teste lista as rotas registradas no Nest (`DiscoveryService`) e **falha se alguma rota de sub-conta não estiver na tabela** | FND-06.1–06.3, 06.7 |
| **RLS** (`test/security`) | Conectado como `crm_app`: sem contexto → 0 linhas; contexto da sub-conta A → só A; `INSERT` com `location_id` de B → violação de política; `rls-coverage` (toda tabela com tenant tem RLS forçado); job sem tenant não lê nada; `crm_app` não consegue `CREATE TABLE` | FND-06.4, 06.5, 08.5 |
| **Rate limit** | cada limite nomeado estoura no valor certo e devolve `Retry-After`; contadores compartilhados entre duas instâncias da api; Redis parado → auth 503 e demais rotas 200; corpo > 1 MB → 413 | FND-07.1–07.5 |
| **Injeção** | payloads (`' OR 1=1 --`, `'; DROP TABLE users; --`, `%`, `_`, byte nulo, unicode, uuid malformado) em `search`, `sort`, `action`, ids de rota e corpo → 400 ou busca literal sem erro de banco; contagens intactas depois | FND-08.1–08.4 |
| Lint (CI) | regra de `Unsafe`/`Prisma.raw` e de importação do cliente de sistema tem teste próprio (arquivo de exemplo deve falhar) | FND-06.6, 08.3 |
| Componente (web) | login + TOTP, escopo setup força `/configurar-2fa`, refresh transparente e retorno ao login com `redirect`, menu por papel, seletor mantém a seção, estados vazio/carregando/erro, upload com progresso | FND-11.* |
| Acessibilidade (web) | `axe` nas telas da fundação | FND-11.8, NF6 |
| Carga (script, antes da produção) | p95 de leitura com 50 sub-contas e 100 mil assets (seed de volume) | FND-NF1 |
| Manual documentado | deploy, rollback, restauração de backup, alerta do Kuma, hardening | FND-14.* |

Cada teste cita o ID: `it('[FND-06.7] toda rota de sub-conta tem caso de isolamento')`.

## Decisões e alternativas

- **RLS via `set_config` por transação** em vez de um pool de conexões por tenant (inviável com muitas sub-contas) ou de só filtrar no código (sem defesa em profundidade). Custo: uma transação curta por operação.
- **Login em duas etapas com `challengeToken`** em vez de mandar senha e código juntos: a tela pede o código só para quem tem TOTP e não revela isso antes da senha correta.
- **Escopo `totp_setup` sem refresh** para OWNER/ADMIN sem 2 etapas: força a configuração sem criar um estado de sessão a mais no banco.
- **Token do convite no fragmento da URL**: não vai para logs do servidor nem `Referer`.
- **Heartbeat e trava do scheduler no Redis** em vez de tabela: barato, com expiração nativa.
- **Build das imagens no CI (GHCR)** em vez de build na VPS (como no Financeiro): a VPS é compartilhada.
- Dependências novas em relação ao Financeiro: `nestjs-cls`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` — registradas no ADR-011.

## Changelog

| Data | Mudança |
| --- | --- |
| 30/11/2026 | Versão inicial. |
| 30/11/2026 | Aprovado. Confirmados: sem códigos de recuperação do TOTP nesta spec (reset por OWNER ou CLI) e EDITOR pode excluir mídia. |
| 30/11/2026 | Tarefa 4: MinIO trocado por RustFS em dev e testes, bucket criado com `amazon/aws-cli` (as imagens `minio/minio` e `minio/mc` saíram do Docker Hub; ADR-013). Portas de dev só em 127.0.0.1, sem colidir com o Financeiro. |
| 30/11/2026 | Tarefa 4: (a) logs não mascaram `*.code` (esconderia códigos de erro como `VALIDATION_ERROR`); o código TOTP não vaza porque o corpo não é logado e `req.body` é mascarado por garantia. (b) O 404 do Nest só cobre o prefixo `/api/v1`: um fallback registrado no bootstrap responde `NOT_FOUND` no formato da API em qualquer outro caminho. (c) CORS com a origem em lista, para o cabeçalho só sair quando a origem bate. (d) Health espera a conexão Redis ficar pronta dentro do prazo de 2 s (a conexão não tem fila offline, de propósito). (e) Até a tarefa 5, o health consulta o Postgres por um `pg.Pool` mínimo; depois passa ao cliente Prisma de sistema. (f) Server compilado com `tsc` (sem o CLI do Nest); `pnpm dev` = `tsc --watch` + `node --watch` por processo. |
| 30/11/2026 | Tarefa 5: (a) migrations com nomes no padrão do Prisma (`20261130000000_roles_and_rls`, `20261130000100_fundacao`); a primeira aborta se não rodar como `crm_owner`. (b) Aplicar com `prisma migrate deploy`; criar novas com `prisma migrate diff` — o `migrate dev` exige CREATEDB, que o `crm_owner` não tem de propósito. (c) Prisma 7.10.1 fixado (a tag `latest` é release candidate; ADR-012). (d) `TenantJobData.locationId` é chave obrigatória: `uuid` ou `null` explícito para jobs da agência; `processInTenant` recusa job sem tenant antes de tocar no banco. (e) A extensão de tenant intercepta também SQL cru (`$allOperations` no nível do cliente). (f) Testes de integração usam o mesmo `init-roles.sh` do Compose e aplicam as migrations como `crm_owner`. (g) `DATABASE_SYSTEM_URL` entra no ambiente; o health usa o cliente de sistema e o `pg.Pool` temporário saiu. |
| 30/11/2026 | Tarefa 6: o design não dizia a senha dos usuários de exemplo nem o comportamento do seed em produção. Definido: mesma senha do OWNER fora de produção; em produção só agência e OWNER. Vínculos só na "Clínica Exemplo A"; ID fixo da agência. |
| 30/11/2026 | Tarefa 7: (a) nova variável obrigatória `HASH_SECRET` (≥ 32 caracteres), exclusiva para HMAC e separada de `TOKEN_ENCRYPTION_KEY`. (b) `auth` sem e-mail no corpo: IP + `userId`, ou só IP sem sessão. (c) `@RateLimit(nome)` no lugar de `@Throttle`: o guard da biblioteca aplica todos os throttlers a todas as rotas, e o decorator próprio diz quais específicos valem na rota. (d) Contador em janela fixa, com prazo de 1 s no comando: Redis travado conta como indisponível. |
| 01/12/2026 | Tarefa 8: (a) o guard de autenticação virou dois: `AuthIdentityGuard` (só identifica, antes do rate limit) e `JwtAuthGuard` (recusa sem sessão, depois do rate limit). Com um guard só antes do limite, chamadas sem token a rotas protegidas responderiam 401 sem nunca contar (FND-07.1). O `LocationGuard` (tarefa 13) e o `PermissionsGuard` (tarefa 10) entram depois do `JwtAuthGuard`. (b) Nova variável obrigatória `JWT_SECRET` (≥ 32 caracteres, diferente do `HASH_SECRET`); access token HS256. (c) Refresh e e-mail do bloqueio usam HMAC com `HASH_SECRET` e prefixos próprios (`refresh:`, `lockout:`). (d) `totpRequired` no `/auth/me` = o papel exige 2 etapas. (e) O cookie só é limpo no refresh quando a resposta é 401. (f) Até a tarefa 9, o escopo `totp_setup` é recusado em toda rota e o login ainda não ramifica por TOTP; até a tarefa 10, o reuso de refresh sai só no log (`auth.refresh_reuse`). |
| 01/12/2026 | Tarefa 9: (a) código TOTP errado conta no bloqueio e o contador só zera no login completo (FND-03.7), com três erros 409 novos para ações fora de estado; aprovado pelo dono. (b) `login/totp`, `confirm` e `disable` travam a linha do usuário (`SELECT ... FOR UPDATE`): sem isso, uma rajada paralela passaria do bloqueio e o mesmo código valeria duas vezes. (c) `refresh` de OWNER/ADMIN sem 2 etapas ativas → 401. (d) `confirm` revoga o refresh do cookie antes de abrir a sessão nova. (e) As rotas do escopo `totp_setup` são marcadas com `@AllowTotpSetup()` e um teste compara com a lista fechada. (f) `TOKEN_ENCRYPTION_KEY` tem de ser diferente de `HASH_SECRET` e `JWT_SECRET`. (g) Até a tarefa 10, `auth.totp_enabled` e `auth.totp_disabled` saem só no log. |
| 01/12/2026 | Tarefa 10: (a) falha de login de e-mail sem conta fica só no log; a consulta devolve `userName`, e o módulo `audit` passa a ler `id` e `name` de `users` filtrando pela agência; aprovado pelo dono. (b) `auth.login` só é gravado quando o login se completa (com TOTP, depois do código; no escopo de configuração, no `confirm`). (c) Motivos de `auth.login_failed`: `WRONG_PASSWORD`, `INACTIVE`, `INVITE_PENDING`, `WRONG_TOTP_CODE`. Tentativa com a conta já bloqueada e código errado em `confirm`/`disable` não geram linha. (d) O `AuthIdentityGuard` põe o IP no contexto; o `ipHash` é HMAC com o prefixo `ip:`. Rotas públicas de auth põem no contexto a conta em questão antes de gravar, para o RLS. (e) `PermissionsGuard` fica no `AccessModule`, depois do `JwtAuthGuard`; o `LocationGuard` (tarefa 13) entra entre os dois. |
| 01/12/2026 | Tarefa 11: (a) último OWNER conta só quem está ativo e tem senha; reativar um OWNER exige `USERS_MANAGE_OWNERS`. (b) As alterações de usuário releem do banco o papel de quem age, dentro da transação travada: um OWNER recém-rebaixado não volta atrás com o access ainda válido. (c) A revogação por ação de outra pessoa apaga os refresh, para não gerar `auth.refresh_reuse` falso. (d) Promover um MEMBER apaga os vínculos dele (`removedMemberships` na auditoria). (e) `reset-totp` na própria conta → 403. (f) A CLI fica em `src/cli/reset-totp.ts` (entra no build e na imagem) e a auditoria grava `data.source` = `api` ou `cli`. |
| 01/12/2026 | Tarefa 12 (convites): conta desativada não está pendente, então o link dela responde `INVITE_INVALID` e o reenvio `INVITE_NOT_PENDING`; reenviar ou criar convite de OWNER exige `USERS_MANAGE_OWNERS` (quem age é relido do banco, como na Regra 5); no `accept`, a transação trava o usuário antes de usar o convite (mesma ordem do reenvio, sem deadlock); se o e-mail não entrar na fila em 3 s, o usuário e o convite ficam gravados e a resposta é 503 `SERVICE_UNAVAILABLE` orientando o reenvio; job id `invite-email-<inviteId>`; falha de SMTP vira `MailDeliveryError` sem o endereço do destinatário; variáveis novas obrigatórias `SMTP_URL` e `MAIL_FROM`; o Mailpit roda nos testes via Testcontainers. |
| 01/12/2026 | Tarefa 13: `GET /locations` sem `?status` devolve só as ativas, para a arquivada não depender do front para sumir do seletor (FND-04.4); as arquivadas vêm com `status=ARCHIVED`. `Member` = `{ userId, name, email, status, role }`; `GET .../members` ordena por nome. |
| 01/12/2026 | Tarefa 14 (mídia): (a) variáveis novas obrigatórias `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET_MEDIA` e `MEDIA_PUBLIC_URL`; `S3_REGION` tem padrão `auto` (R2). (b) A lista traz só assets `READY`; o detalhe devolve qualquer situação. (c) O job `delete-object` leva só o `assetId`; o consumidor monta a chave com o tenant do job, remove a linha apenas se ainda estiver `PENDING` e não apaga objeto de asset `READY` (envio confirmado entre o enfileiramento da limpeza e a execução). (d) Se a fila recusar a exclusão, a api apaga o objeto na hora; se também falhar, log `media_orphan_object` com os ids. (e) `AssetDto` não expõe `storageKey`. (f) Nos testes, o bucket é criado pelo mesmo `init-bucket.sh` do Compose. (g) Limite conhecido: a URL pré-assinada continua válida até vencer (15 min) mesmo após `complete` ou `DELETE`; quem a pediu ainda pode regravar a chave com o mesmo tipo e tamanho, e um envio feito depois de excluir um asset pendente deixa objeto sem linha. |
| 01/12/2026 | Tarefa 15: (a) pegar e renovar a trava, junto com o heartbeat, é um script Lua atômico (mesma semântica do `SET NX PX`); ao encerrar, a instância solta a trava. (b) A limpeza não usa timer próprio: a cada ciclo, depois das 04:00 de São Paulo, roda se o dia ainda não tiver a marca `scheduler:cleanup:<dia>`, gravada só após enfileirar tudo; um scheduler fora do ar às 04:00 recupera ao voltar. (c) Além de `id` e `location_id`, a busca lê o `agency_id` da sub-conta, exigido no payload do job. |
| 01/12/2026 | Tarefa 16 (ajuste): o pipe só validava a query e o corpo que o handler declarava; o que sobrava era ignorado, contra o FND-08.1. Novo `UndeclaredInputInterceptor` global recusa essas sobras (Regra 7); aprovado pelo dono. Rota nova que precise de query (ex.: callback OAuth) tem de declarar `@Query` com schema. |
| 01/12/2026 | Tarefa 17, aprovada pelo usuário: `/` leva o MEMBER sem última sub-conta à primeira liberada (a lista da agência daria 404 para ele). Dependências do web no ADR-014. |
| 01/12/2026 | Tarefa 18: `lib/api.ts` não renova a sessão nem repete a chamada quando o 401 é `TOTP_INVALID` (`totp/confirm` e `totp/disable`); repetir contaria duas falhas no bloqueio (FND-03.7) e deslogaria a pessoa. |
| 07/12/2026 | ADR-016 (tarefa 24): mídia de produção no RustFS da VPS até a volta ao R2. Detalhe não previsto no ADR: o domínio de mídia é alias do Caddy na rede `edge` e o `worker` entra nessa rede, para api e worker alcançarem o storage pelo host assinado sem depender de hairpin NAT. |
| 02/12/2026 | Tarefa 23 (produção): (a) migrations e seed rodam num alvo `tools` do Dockerfile (Prisma CLI e tsx), nos serviços `migrate` e `seed` do Compose (perfil `tools`), em vez de `dist/db/migrate.js` na imagem da api, que fica só com dependências de produção; o `deploy.yml` publica três imagens (`server`, `tools`, `web`). (b) Variáveis da aplicação em `infra/app.env`, separadas do `infra/.env` do Compose, para a api não receber as senhas do Postgres e do R2. (c) O `backup` faz `pg_dump` como superusuário: as tabelas têm `FORCE RLS` e o `crm_owner` não enxergaria as linhas. (d) O rollback é automático: `infra/scripts/deploy.sh` volta para a versão anterior se a api não ficar saudável em 120 s; migrations só andam para a frente (mudança destrutiva em duas versões). (e) Com o R2, o volume de backup guarda 7 dias; sem R2, 30. (f) O Caddy de borda lê `ACME_EMAIL` (obrigatório) e importa `sites/*.caddy` para outros sites da VPS. |
| 07/12/2026 | Tarefa 25 (primeiro deploy): (a) no `status.`, `/api/push/*` fica fora do basic auth (o token na URL é o segredo); com o basic auth, o cron do disco e o backup recebiam 401 e os monitores Push cairiam. (b) O serviço `seed` do Compose não exige mais `SEED_OWNER_*` com `:?`: depois do seed a senha sai do `.env`, e a variável obrigatória quebrava todo `docker compose`, inclusive o `deploy.sh`; o seed continua validando e-mail e política de senha. (c) Comandos manuais do Compose exportam `APP_VERSION` de `.current-version` (as imagens só têm a tag do commit). |
| 14/12/2026 | Diagnóstico de deploy: o `worker` não tinha nenhum sinal de vida. Ganha `worker:heartbeat` no Redis a cada 15 s e a rota pública `GET /health/worker` (mesma regra do scheduler: 503 sem batimento em 120 s). `worker` e `scheduler` regravam um arquivo de vida em `/tmp` a cada ciclo com o Redis, lido pelo healthcheck do Compose; o `deploy.sh` espera api, worker e scheduler saudáveis antes de dar o deploy por bom. |
