# ADR-023 — Métricas em tabelas comuns do Postgres, sem TimescaleDB nem partição

**Status:** Aceito · 14/12/2026 · Spec 04 (aprovada pelo usuário em modo entrega) · Fecha o [ADR-009](ADR-009-timescale-adiado.md)

## Contexto
O ADR-009 adiou para a spec de métricas a escolha entre TimescaleDB e tabelas particionadas por mês. A spec 04 guarda, por destino Instagram/Facebook publicado, o último valor (`post_metrics`) e uma linha por marco T+1h/24h/7d (`post_metric_snapshots`), mais uma linha por conta e dia (`account_metrics_daily`) e o frescor por conta (`metric_syncs`).

Volume estimado (seção 4.2 da spec): ~50 sub-contas × 4 contas × 60 destinos/mês ≈ 12 mil destinos e 36 mil snapshots por mês, e ~6 mil linhas diárias de conta. Em cinco anos, pouco mais de 2 milhões de snapshots: dezenas de MB com os índices.

## Decisão
- **Tabelas comuns** do Postgres 17 (imagem oficial `postgres:17`, mantida), com RLS como as demais (ADR-002) e FKs compostas com `location_id` (ADR-018).
- **Sem TimescaleDB, sem particionamento e sem rollups.** O dashboard consulta direto `post_targets` + `post_metrics` com índices parciais por (`location_id`, `published_at`) e uma CTE única para KPI, tabela e ranking (consistência, MET-07.1).
- A medida de aceite é o teste de volume da tarefa 6 (MET-NF1: p95 < 500 ms com 93 dias, 10 contas e 1.000 destinos).

## Consequências
- Nenhuma mudança de imagem, de backup nem de extensão; o RLS e os grants por coluna seguem o padrão do projeto.
- Se o volume crescer uma ordem de grandeza (venda como SaaS, coleta de posts nativos, escada longa de marcos) ou o teste de volume falhar, reavaliar em novo ADR: primeiro rollups diários por conta, depois partição por mês de `post_metric_snapshots`. TimescaleDB só com migração de volume planejada.
