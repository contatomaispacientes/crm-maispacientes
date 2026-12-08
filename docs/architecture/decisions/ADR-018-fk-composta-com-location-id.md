# ADR-018 — Referência entre tabelas de tenant usa chave estrangeira composta com `location_id`

**Status:** Aceito · 08/12/2026 · Spec 01, tarefa 2 (aprovado pelo usuário)

## Contexto
O Postgres confere chaves estrangeiras sem aplicar o RLS. Com uma FK simples (`social_accounts.grant_id → social_grants.id`), o banco aceita uma linha da sub-conta A apontando para a linha de B, mesmo que A não consiga lê-la. Só o código impediria a referência cruzada.

## Decisão
Nas tabelas da spec 01, a referência entre tabelas de tenant leva o `location_id`: `(grant_id, location_id) → social_grants (id, location_id)`, com único `(id, location_id)` no alvo. Tabelas de tenant novas seguem a mesma regra.

## Consequências
- Referência cruzada entre sub-contas falha no próprio banco, como mais uma camada além do RLS.
- Um índice único `(id, location_id)` a mais em cada tabela referenciada.
- O Prisma não expressa `ON DELETE SET NULL (coluna)`: a FK `social_accounts.grant_id` é ajustada à mão na migration e declarada como `NoAction` no schema, com comentário. Um `migrate diff` futuro vai propor trocar essa ação, e a proposta deve ser descartada.
