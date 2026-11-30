# crmsociais

[![CI](https://github.com/contatomaispacientes/crm-maispacientes/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/contatomaispacientes/crm-maispacientes/actions/workflows/ci.yml)

Plataforma da agência Mais Pacientes para agendar posts e acompanhar estatísticas das redes sociais dos clientes. Cada cliente é uma sub-conta isolada.

- Visão do produto: [docs/product/visao.md](docs/product/visao.md)
- Arquitetura: [docs/architecture/overview.md](docs/architecture/overview.md) · [stack](docs/architecture/stack.md) · [decisões](docs/architecture/decisions/README.md)
- Specs e roadmap: [docs/specs/README.md](docs/specs/README.md)
- Regras para quem programa (inclusive o Claude Code): [CLAUDE.md](CLAUDE.md)

## Requisitos

- Node 24 (`.nvmrc`)
- pnpm 12 (`corepack enable` usa a versão do `packageManager`)
- Docker (a partir da tarefa 4 da spec 00: Postgres, Redis, RustFS e Mailpit em dev; Testcontainers nos testes de integração)

## Comandos

```bash
pnpm install          # instala todos os workspaces
pnpm lint             # ESLint (inclui as regras de segurança: SQL não parametrizado, cliente sem RLS)
pnpm format:check     # Prettier (código e configuração; Markdown fica de fora)
pnpm build            # compila os pacotes
pnpm typecheck        # TypeScript em todos os workspaces
pnpm test             # testes das regras de lint + testes de cada workspace
```

Os comandos de banco (`db:migrate`, `db:seed`) e o `pnpm dev` com API e web entram nas tarefas 4 a 6 da spec 00.

## Estrutura

```
apps/server        NestJS: api, worker e scheduler (a partir da tarefa 4)
apps/web           React + Vite (a partir da tarefa 17)
packages/shared    schemas zod, permissões, limites (usado pela API e pelo web)
tooling/           testes das regras de lint e fixtures
docs/              visão, arquitetura, ADRs, specs e referência
```

## Fluxo de trabalho

O projeto segue Spec-Driven Development: nada é implementado sem spec aprovada em `docs/specs/NN-modulo/`. O CI roda em todo push e PR; uma tarefa só fecha com lint, typecheck e testes verdes.
