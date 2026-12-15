# Stack e convenções

> Status: **Aprovado** · 30/11/2026 · Versões: fixar a última estável/LTS de cada pacote no scaffold (tarefa da spec 00) e registrar no `package.json`. Sem versões beta. Base de referência: SisteminhaFinanceiro (mesma stack, já testada).

## Estrutura

```
crmsociais/
├── apps/
│   ├── web/                  React + Vite (SPA)
│   └── server/               NestJS: um código, três entrypoints
│       └── src/
│           ├── main.api.ts         REST /api/v1 (+ WebSocket e callbacks OAuth nas próximas specs)
│           ├── main.worker.ts      consumidores BullMQ
│           ├── main.scheduler.ts   processo único: heartbeat, depois dispatcher e coletas
│           ├── modules/            tenancy · auth · users · audit · media · health · (social, scheduling, publishers, analytics…)
│           ├── common/             guards · pipes · filters · tenant-context (CLS) · throttling
│           ├── integrations/       storage (S3/R2) · mail · (redes sociais)
│           └── prisma/             cliente do app (crm_app) e cliente de sistema (crm_system)
├── packages/
│   └── shared/               schemas zod, enums, matriz de permissões, limites de rate limit, utilitários de data
├── infra/                    docker-compose.yml · Caddyfile · scripts/backup.sh · .env.example
├── docs/                     product · architecture (+ decisions) · specs · integrations · reference
├── .claude/skills/           skills do fluxo SDD (spec-*)
└── CLAUDE.md
```

Monorepo com **pnpm workspaces**, sem Turborepo (ADR-001).

## Backend — `apps/server`

| Camada | Escolha | Observação |
| --- | --- | --- |
| Runtime | Node.js LTS ativo | `engines` + `.nvmrc` |
| Framework | NestJS + TypeScript `strict` | Módulos por domínio; o mesmo build gera os 3 processos (ADR-005) |
| Banco | PostgreSQL 17 | `timestamptz` para instantes; RLS em toda tabela de tenant (ADR-002) |
| ORM | Prisma (driver adapter `@prisma/adapter-pg`) | Migrations versionadas; políticas RLS escritas em SQL nas migrations; `$queryRawUnsafe`/`$executeRawUnsafe` proibidos (ADR-004) |
| Contexto do tenant | `nestjs-cls` (AsyncLocalStorage) | Guarda `agencyId`, `locationId` e `userId` da requisição ou do job |
| Validação | zod (`packages/shared`) + `ZodValidationPipe` | Objetos `strict()`; mesmos schemas no front |
| Filas / jobs | BullMQ + Redis (`@nestjs/bullmq`) | Redis com `noeviction` + AOF |
| Rate limit | `@nestjs/throttler` com storage Redis | Limites em `packages/shared/rate-limits.ts` (ADR-003) |
| Auth | JWT de acesso 15 min + refresh rotativo em cookie httpOnly; argon2id; TOTP | Portado do SisteminhaFinanceiro |
| Storage | S3 API: Cloudflare R2 em produção, RustFS em dev e testes | Upload direto por URL pré-assinada (ADR-006, ADR-013) |
| E-mail | Nodemailer (SMTP); Mailpit em dev | Convites e notificações |
| PDF | `pdfkit` | Relatório mensal da spec 07, sem navegador no servidor (ADR-025) |
| Logs | `nestjs-pino`, JSON com `requestId`, `locationId`, `userId` | Mascarar e-mail, tokens, segredos |
| Segurança HTTP | helmet, CORS só para `APP_URL` | |
| Docs da API | `@nestjs/swagger` em `/api/docs` fora de produção | |
| Erros | Sentry | Front e back |

## Frontend — `apps/web`

| Camada | Escolha |
| --- | --- |
| Base | React + Vite + TypeScript `strict` (ADR-008) |
| Rotas | React Router, com o tenant na URL: `/l/:locationId/...` |
| Dados | TanStack Query |
| Formulários | react-hook-form + zod (schemas do `shared`) |
| UI | Tailwind CSS + shadcn/ui; ícones lucide |
| Notificações | sonner |
| Gráficos | Recharts (a partir da spec de estatísticas) |
| Calendário | definido na spec do composer/calendário (ADR próprio) |

## Testes

| Onde | Ferramentas |
| --- | --- |
| server | Vitest + Supertest + **Testcontainers** (Postgres e Redis reais: o RLS precisa valer nos testes) |
| shared | Vitest |
| web | Vitest + Testing Library |
| E2E | Playwright, a partir da spec do composer |

Todo teste de critério cita o ID no nome: `it('[FND-06.3] usuário da sub-conta A recebe 404 ao ler asset da B')`.

## Convenções

- Interface em **português do Brasil**. Código, tabelas, colunas e variáveis em **inglês**.
- Tabelas em `snake_case` plural (`locations`, `location_users`), mapeadas no Prisma com `@@map`.
- IDs `uuid`. Datas de instante em UTC; o fuso de exibição é o da sub-conta (`location.timezone`, padrão `America/Sao_Paulo`).
- Erros de domínio com códigos estáveis em MAIÚSCULAS (`LOCATION_NOT_FOUND`, `RATE_LIMITED`).
- Commits: `feat(<modulo>): <resumo> [IDs]`.
- Nova dependência fora desta lista exige ADR.

## Comandos (depois da fundação)

```bash
pnpm install
docker compose -f infra/docker-compose.dev.yml up -d   # postgres, redis, rustfs, mailpit
pnpm db:migrate
pnpm db:seed
pnpm dev                 # web + api + worker + scheduler
pnpm test                # unitários e integração
pnpm lint && pnpm typecheck
graphify update .        # depois de mudar código
```
