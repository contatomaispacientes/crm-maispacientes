# ADR-015 — autocannon para o teste de carga local

**Status:** Aceito · 02/12/2026 · Spec 00, tarefa 22 (FND-NF1)

## Contexto
O FND-NF1 pede p95 < 300 ms nas rotas de leitura com 50 sub-contas e 100 mil assets. A tarefa permite k6 ou autocannon (ADR se for dependência nova).

## Decisão
`autocannon` 9.0.0 como **devDependency de `apps/server`**, usado só por `apps/server/load/run.mjs` (`pnpm load`).

- **Por que não k6:** é um binário externo (não entra no `pnpm install`, nem no CI sem passo extra) e o roteiro em JS dele não roda em Node.
- **Por que autocannon:** é um pacote Node, e o script reaproveita o `JWT_SECRET` do `.env` para assinar tokens.
- O autocannon não expõe p95 (só p90 e p97,5); o script coleta o tempo de cada resposta pelo evento `response` e calcula o p95 exato.
- Não entra no build nem na imagem de produção (devDependency).

## Consequências
- O script só fala com localhost e exige `JWT_SECRET`; não serve para medir produção.
- O limite `authenticated` (300 req/min por usuário) continua ligado: os tokens rodam entre os ADMIN do seed de volume, e o script aborta se alguma resposta não for 2xx.
