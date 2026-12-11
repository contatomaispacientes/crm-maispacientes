# @crmsociais/server

NestJS com três entrypoints do mesmo build: `api`, `worker` e `scheduler` (ADR-005). Stack e
convenções em `docs/architecture/stack.md`.

## Testes

| Comando | O que roda | Precisa |
| --- | --- | --- |
| `pnpm test:unit` | Unitários e contratos dos adapters (`src/**/*.spec.ts`) | — |
| `pnpm test:integration` | Integração com Postgres, Redis, Mailpit e RustFS reais (`test/**/*.int-spec.ts`) | Docker |
| `pnpm test` | Os dois acima | Docker |
| `pnpm test:chaos` | Teste de caos do motor de agendamento (`test/chaos/`), fora do `pnpm test` | Docker; ~10 a 15 min |
| `pnpm test:load:publish` | Teste de carga do motor de agendamento (`test/load/`), fora do `pnpm test` | Docker; ~25 min |

### Teste de caos (`pnpm test:chaos`, spec 02, tarefa 17)

Compila o server (`pnpm run build`) e sobe, a partir de `dist`, uma `api`, dois `worker` e um
`scheduler` como processos filhos (`test/chaos/child.cjs`), com Postgres e Redis em contêiner. Todos
publicam numa "rede" de caos compartilhada: cada post que sai fica em `chaos.network_posts`, no
Postgres de teste e fora do RLS da aplicação, e o `verify` consulta essa tabela.

Cenário: 1.000 destinos (texto no Facebook e foto no Instagram, 50 contas em 5 sub-contas) no mesmo
minuto. Durante a execução:

1. `SIGKILL` do scheduler no meio do despacho (já há destino reservado) e outro sobe no lugar;
2. `SIGKILL` de um worker no meio dos envios e outro sobe no lugar;
3. reinício do Redis **sem persistência** com jobs na fila (pior que a produção, que tem AOF).

Confere no fim:

- cada destino publicado **exatamente uma vez** na rede (ou `FAILED` com `PUBLISH_UNCONFIRMED`), com
  o `external_id` do post que saiu;
- nenhum destino perdido: todos `PUBLISHED` ou `FAILED`;
- varredura dos logs de todos os processos (inclusive dos que caíram), de `audit_logs` e de tudo que
  está no Redis (antes do reinício e no fim) atrás dos tokens das contas, das legendas, de links
  assinados (`X-Amz-Signature`, `X-Amz-Credential`) e dos segredos do ambiente: nenhum achado.

O tempo vem do prazo de 5 min dos envios interrompidos antes da verificação. `CHAOS_TARGETS=100 pnpm test:chaos` roda um cenário
menor. A linha do tempo dos eventos e a pasta dos logs saem no fim da execução; os logs ficam em
`%TEMP%/crm-chaos-<instante>` (ou `/tmp`) para conferência.

### Teste de carga (`pnpm test:load:publish`, spec 02, tarefa 18)

O mesmo harness do caos (`test/chaos/harness.ts` e `child.cjs`), sem quedas: dois `worker` e um
`scheduler` a partir de `dist`, a "rede" falsa com 200 ms de latência e a mistura 46% Instagram, 46%
Facebook, 6% TikTok e 2% YouTube (100 contas em 20 sub-contas).

1. **Pico:** 500 destinos no mesmo minuto.
2. **Sustentado:** 1.000 destinos por hora por 3 horas em tempo comprimido: cada hora dura
   `LOAD_HOUR_MS` (padrão 6 min, 10× a taxa real), e ao fim de cada uma (mais 1 min de folga) não pode
   sobrar destino vencido em aberto.

Confere p99 de `started_at - run_at` ≤ 60 s (AGE-NF1), sucesso ≥ 99,5% e nenhuma duplicidade na rede.
O resumo (p50, p95, p99, máximo, por rede) sai no console e em `load-report.json` na pasta dos logs.
`LOAD_PEAK`, `LOAD_PER_HOUR`, `LOAD_HOURS` e `LOAD_HOUR_MS` ajustam o tamanho. Resultado registrado
em `docs/testes/agendamento-carga.md`.
