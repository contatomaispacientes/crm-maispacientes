# ADR-002 — Tenancy agência → sub-contas com RLS no Postgres

**Status:** Aceito · 30/11/2026

## Contexto
Cada cliente da agência é uma sub-conta com tokens OAuth, posts e métricas próprios. Um vazamento entre clientes é o pior incidente possível. Filtrar por `location_id` só no código depende de nunca esquecer um `where`.

## Decisão
- Hierarquia `agency → location → dados`, com `location_id` em toda tabela de tenant.
- Tenant na URL (`/api/v1/locations/:locationId/...` e `/l/:locationId/...` no front). O `LocationGuard` confere o acesso e grava o tenant no contexto (`nestjs-cls`).
- **Row-Level Security** com `FORCE` em toda tabela de tenant. As políticas leem `current_setting('app.location_id')` / `app.agency_id`.
- Uma extensão do Prisma executa cada operação numa transação que chama `set_config(..., true)` com o tenant do contexto. Sem tenant, nenhuma linha passa.
- Três roles: `crm_owner` (migrations), `crm_app` (api/worker, sujeito ao RLS), `crm_system` (`BYPASSRLS`, só no scheduler, importação restrita por lint).
- Recurso de outra sub-conta responde **404** (não 403).

## Consequências
- Cada operação do Prisma vira uma transação curta: custo pequeno de latência, aceito.
- Toda migration de tabela nova precisa da política RLS; o `/spec-revisar` confere.
- Testes de integração rodam com Postgres real (Testcontainers) e role `crm_app`, senão o RLS não é testado.
- Suíte de isolamento obrigatória: toda rota de tenant é testada com usuário de outra sub-conta.
