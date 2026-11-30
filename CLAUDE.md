# CLAUDE.md — crmsociais

Plataforma da agência Mais Pacientes para **agendar posts e acompanhar estatísticas** das redes sociais dos clientes. Cada cliente (médico/clínica) é uma **sub-conta** isolada dentro da agência. Referência de mercado: Social Planner do CRM Macro (white-label do HighLevel).

Este projeto é feito com **Spec-Driven Development (SDD)**: nada é implementado sem uma spec aprovada.

## Leia antes de qualquer tarefa

- Visão e escopo: @docs/product/visao.md
- Stack e convenções: @docs/architecture/stack.md
- Arquitetura e fluxos: @docs/architecture/overview.md
- Modelo de dados (fonte da verdade): @docs/architecture/data-model.md
- Índice e status das specs: @docs/specs/README.md

Leia sob demanda (não carregue sempre):
- Mapeamento completo do original e spec de referência: `docs/reference/spec-gestao-marketing-crm.md` (seção 10 = agendamento e estatísticas; seção 11 = VPS)
- Decisões de arquitetura: `docs/architecture/decisions/`
- Revisões das plataformas (Fase 0): `docs/integrations/revisoes-plataformas.md`

## Fluxo SDD (obrigatório)

Cada módulo vive em `docs/specs/NN-modulo/` com `requirements.md` (o quê, EARS + IDs) → `design.md` (como) → `tasks.md` (sequência).

- **Não escreva código de um módulo cujo `requirements.md` e `design.md` não estejam `Aprovado`.** Se o usuário pedir, avise e ofereça fechar a spec antes.
- Implemente **uma tarefa de `tasks.md` por vez**, na ordem. Ao terminar, marque `[x]` e informe os IDs cobertos.
- Se a implementação mostrar que a spec está errada ou incompleta, **pare, atualize a spec primeiro** (e o `Changelog`) e só então continue.
- O modelo de dados só muda via `docs/architecture/data-model.md` + migration Prisma (com a política RLS) no mesmo commit.
- Toda decisão relevante e não óbvia vira um ADR em `docs/architecture/decisions/`.
- Skills do projeto: `/spec-novo`, `/spec-design`, `/spec-tarefas`, `/spec-implementar`, `/spec-revisar`, `/spec-status`.

## Stack (resumo — detalhes em stack.md)

- Monorepo **pnpm workspaces**: `apps/server` (NestJS, entrypoints api/worker/scheduler), `apps/web` (React + Vite), `packages/shared` (zod, enums, permissões, rate limits).
- **PostgreSQL 17** + **Prisma** com **RLS**. **Redis** + **BullMQ**. Mídia no **R2** (RustFS em dev e testes, ADR-013).
- Front: React Router, TanStack Query, react-hook-form + zod, Tailwind + shadcn/ui.
- Testes: Vitest + Supertest + Testcontainers (server), Vitest + Testing Library (web), Playwright (a partir da spec 03).
- Produção: VPS Hostinger com Docker Compose + Caddy (ADR-007).

## Regras de código que não se negociam

- **Tenant em tudo.** Rota de dados de cliente sempre em `/api/v1/locations/:locationId/...`; front em `/l/:locationId/...`. Todo job leva `locationId` no payload e roda no contexto dele.
- **RLS em toda tabela de tenant** (`ENABLE` + `FORCE`). A aplicação usa o role `crm_app`; o cliente Prisma de sistema (`crm_system`, sem RLS) só pode ser importado em `modules/scheduling` e `modules/health`.
- **Recurso de outra sub-conta responde 404**, nunca 403. Toda rota nova entra na suíte de isolamento (usuário da sub-conta A tentando ler e escrever na B).
- **SQL injection:** proibidos `$queryRawUnsafe`, `$executeRawUnsafe` e `Prisma.raw` (lint falha o CI). Ordenação, filtros e agrupamentos só por `z.enum` de campos permitidos. Schemas zod `strict()` em toda entrada (ADR-004).
- **Rate limit** em toda rota, com os limites nomeados de `packages/shared/rate-limits.ts`; resposta 429 `RATE_LIMITED` com `Retry-After` (ADR-003).
- **Segredos cifrados** (TOTP e, depois, tokens OAuth) com AES-256-GCM; nunca enviados ao front.
- **Nunca logar** senhas, tokens, segredos, e-mails completos ou payloads inteiros de cliente.
- **Mídia:** upload direto ao storage por URL pré-assinada, chave gerada no servidor, nunca linkar mídia do CDN das redes (ADR-006).
- Toda chamada externa (redes sociais, e-mail, storage) passa por um adapter em `apps/server/src/integrations/*`, nunca direto de um service de domínio.
- Erros de domínio com códigos estáveis em MAIÚSCULAS, listados no `design.md` de cada spec.
- Interface em **pt-BR**; código, tabelas e variáveis em **inglês**.

## Definição de pronto (por tarefa)

- Critérios de aceite dos IDs cobertos têm teste automatizado com o ID no nome.
- `pnpm lint`, `pnpm typecheck` e `pnpm test` passam.
- Migration (com RLS) criada se o schema mudou; `data-model.md` atualizado.
- `graphify update .` rodado depois de mudar código.
- `tasks.md` marcado; commit no formato `feat(<modulo>): <resumo> [IDs]`.

## Não faça

- Não chame APIs de produção das redes sociais em testes ou em dev; use contas e apps de teste, e mocks nos testes automatizados.
- Não crie migrations destrutivas sem avisar.
- Não adicione dependências fora de `stack.md` sem registrar um ADR.
- Não implemente o que está em "Fora de escopo" em `visao.md`.

## Skills base

Mapeadas dos projetos locais em 30/11/2026. As globais ficam em `~/.claude/skills` e nos plugins: **não copie para `.claude/skills`** (duplica e polui o grafo do graphify, como aconteceu no PedidoAI). Em `.claude/skills` ficam só as `spec-*`.

| Grupo | Skills |
| --- | --- |
| Núcleo | `graphify` · fluxo SDD `spec-*` · `superpowers:brainstorming`, `superpowers:test-driven-development`, `superpowers:systematic-debugging`, `superpowers:verification-before-completion` · `senior-architect` · `clean-code` |
| Backend | `senior-backend` · `senior-fullstack` · `claude-api` (se houver IA) · `n8n-*` (se automações rodarem no n8n) |
| Front | `senior-frontend` · `react-best-practices` · `tailwind-patterns` · `impeccable:impeccable` · `ui-ux-pro-max` · `frontend-design` · `ui-design-system` · `dataviz` (estatísticas) · `ux-researcher-designer` |
| Segurança | `vibesec` · `security-best-practices` · `top-web-vulnerabilities` · `vulnerability-scanner` · `senior-security` |
| Qualidade | `webapp-testing` · `code-reviewer` · `superpowers:requesting-code-review` · `/code-review` · `/simplify` |
| Domínio | `anthropic-skills:agendar-posts-crm`, `anthropic-skills:agendar-lote-crm-redes`, `anthropic-skills:social-media-pauta-generator`, `anthropic-skills:monthly-content-calendar`, `anthropic-skills:previa-aprovacao-instagram` (fluxo atual da agência no CRM Macro) |

Fora do escopo: `3d-web-experience`, `scroll-experience`, `seo-optimizer`, `nextjs-best-practices`, `fabrica-jogo`, skills de vídeo, reels e `filme-*`.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
