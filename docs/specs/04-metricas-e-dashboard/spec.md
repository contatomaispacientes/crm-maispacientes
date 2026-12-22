# 04 — Métricas e dashboard (modo entrega) · Spec

> Status: **Aprovado** (14/12/2026, modo entrega) · Prefixo: `MET` · Depende de: 01 (Conexões), 02 (Motor), 03 (Composer, só a miniatura do post) · Marcos: M5 + M6 (primeira entrega)
> Modo entrega (14/12/2026): um documento só (requisitos + design + tarefas), aprovado uma vez. Junta as specs 04 (coleta) e 05 (dashboard) do roadmap numa versão enxuta, para 1–2 dias de trabalho com agentes. O que ficou de fora está listado abaixo e volta numa spec própria.

## 1. Contexto e escopo

Atende o **O2 (estatísticas confiáveis)**: números consistentes entre KPIs, tabela e ranking, e o horário da última sincronização sempre visível. Fecha a parte de estatísticas da definição de pronto do MVP ("dashboard mostra métricas consistentes por rede e por post, com comparação de período e 'atualizado há X min'") para **Instagram e Facebook**.

Referência: seção 10.2 de `docs/reference/spec-gestao-marketing-crm.md` (lacunas S1 inconsistência, S3 seguidores e S5 curva por post; dicionário 10.2.3; pipeline 10.2.4).

**Entra:**
- Coleta das métricas de cada destino **Instagram ou Facebook publicado pelo sistema**, em **T+1h, T+24h e T+7d** (a escada 1h/6h/24h/72h/7d/30d da referência fica enxuta); depois de T+7d o valor congela.
- Coleta **diária por conta** Instagram e Facebook: seguidores (foto do dia), alcance e visualizações do dia.
- Frescor: "Atualizado há X min" e alerta por conta parada, sem permissão ou precisando reconectar.
- Página **Estatísticas** por sub-conta: período com presets, filtro de contas e redes, KPIs com comparação ao período anterior, série diária, tabela de posts com métricas, ranking "Top 5" e linha de total. Consistência KPI × tabela garantida por uma fonte única.

**Fora desta entrega:**
- TikTok e YouTube (a coleta usa o mesmo contrato de adapter; entram numa spec curta depois).
- Posts nativos (feitos fora do sistema) e o "Sincronizar" da referência.
- Heatmap dia × hora, melhor horário, quebras por formato/categoria/origem (spec 06).
- Rollups/tabelas agregadas, TimescaleDB e particionamento (volume não pede: ADR-023 na tarefa 1).
- Drawer do post com a curva 1h/24h/7d (os snapshots ficam guardados para isso), comparação com a mediana da conta.
- Comparação com o ano anterior, presets "este mês"/"trimestre"/"ano", metas, export CSV/PDF, relatórios por e-mail, visão da agência, alertas de queda (spec 07).
- Botão "atualizar agora", métricas nos cards do calendário, cliques em links/encurtador, métricas de Stories e de vídeo (tempo de exibição).

## 2. Métricas da Meta (dicionário desta entrega)

Nomes canônicos (10.2.3). Valor que a rede não oferece fica **nulo** (mostrado "—"), nunca zero. A Meta trocou `impressions` por `views` em 2025 (Instagram, Graph v22) e desativou várias métricas de Página em 15/11/2025: **todo item marcado ⚠ precisa de conferência no app de teste antes do merge da tarefa 3** (`docs/testes/metricas-sandbox.md`). Versão da Graph: a de `meta-graph.ts` (`v27.0`).

### Por post (destino publicado)

| Canônica | Instagram (`GET /{ig-media-id}`) | Facebook (`GET /{page-post-id}`, token da Página) |
| --- | --- | --- |
| `views` | insights `views` ⚠ (feed, carrossel e Reels) | insights `post_media_view` ⚠ (substituta de `post_impressions`) |
| `reach` | insights `reach` | insights `post_total_media_view_unique` ⚠ (substituta de `post_impressions_unique`) |
| `likes` | insights `likes` (fallback: campo `like_count`) | `reactions.summary(total_count)` (todas as reações) |
| `comments` | insights `comments` (fallback: `comments_count`) | `comments.summary(total_count)` |
| `shares` | insights `shares` | campo `shares.count` (ausente = 0 quando o post existe ⚠) |
| `saves` | insights `saved` | — (nulo) |

Não pedir: `impressions`, `plays`, `video_views` (desativadas no Instagram), `post_impressions*` e `page_impressions*` (desativadas no Facebook).

### Por conta (diária)

| Canônica | Instagram (`/{ig-user-id}`) | Facebook (`/{page-id}`) |
| --- | --- | --- |
| `followers` | campo `followers_count` (foto no momento da coleta) | campo `followers_count` |
| `reach` (dia) | insights `reach`, `period=day`, `metric_type=total_value` ⚠ | insights `page_total_media_view_unique`, `period=day` ⚠ |
| `views` (dia) | insights `views`, `period=day`, `metric_type=total_value` ⚠ | insights `page_media_view`, `period=day` ⚠ |

⚠ também: limites de idade dos dados (Instagram guarda insights de conta por até 2 anos e de mídia enquanto ela existir), mínimo de seguidores para alguns insights, e a fronteira do "dia" da Meta (horário do Pacífico, não o fuso da sub-conta). **Decisão a aprovar:** a série diária de alcance e visualizações da conta usa o dia da Meta, rotulado assim no tooltip; KPIs e tabela usam o fuso da sub-conta.

Escopos: já exigidos na conexão (`REQUIRED_SCOPES`: `instagram_manage_insights`, `read_insights`, `pages_read_engagement`). Nada novo no App Review.

### Derivadas (fórmulas fixas, mostradas em tooltip)

- `engagement = likes + comments + shares + saves` (nulos contam como 0; se os quatro forem nulos, nulo).
- `engagementRate = Σ engagement ÷ Σ reach`, só sobre posts com `reach > 0` (por post: `engagement ÷ reach`).
- `followerGrowth = seguidores no fim − seguidores no início` (por conta, só contas com foto nas duas pontas).

## 3. Requisitos (EARS)

### MET-01 — Coleta das métricas do post
- MET-01.1 — QUANDO um destino Instagram ou Facebook chegar a `PUBLISHED` pelo sistema, o sistema DEVE coletar suas métricas nos marcos T+1h, T+24h e T+7d contados de `published_at`, e não coletar mais depois de T+7d.
- MET-01.2 — O sistema DEVE guardar cada coleta (marco, instante e as seis métricas canônicas) e manter o último valor coletado de cada destino; métrica que a rede não oferece fica nula.
- MET-01.3 — SE um ou mais marcos venceram sem coleta (sistema parado, conta reconectada), ENTÃO o sistema DEVE fazer uma única coleta, registrada como o marco vencido mais recente, desde que `published_at` tenha no máximo 8 dias.
- MET-01.4 — SE a rede responder com erro temporário ou limite de uso, ENTÃO o sistema DEVE tentar de novo com espera crescente (15 min, 30 min, 1 h, 2 h), até 5 tentativas por marco; esgotadas, DEVE registrar a falha e seguir para o próximo marco.
- MET-01.5 — SE a rede recusar o token, ENTÃO o sistema DEVE marcar a conta `NEEDS_REAUTH` pela regra da spec 01 e não coletar dessa conta até ela voltar a `ACTIVE`.
- MET-01.6 — SE a rede recusar só por falta de permissão de métricas, ENTÃO o sistema NÃO DEVE mudar o status da conta (a publicação segue) e DEVE registrar `PERMISSION_MISSING` na sincronização da conta.
- MET-01.7 — SE o post não existir mais na rede, ENTÃO o sistema DEVE parar de coletar esse destino e manter o último valor.
- MET-01.8 — Destinos de posts apagados no sistema (`deleted_at`) NÃO DEVEM ser coletados nem exibidos.

### MET-02 — Coleta diária da conta
- MET-02.1 — O sistema DEVE coletar, uma vez por dia, de cada conta Instagram e Facebook `ACTIVE`: seguidores (foto do momento) e alcance e visualizações dos dois últimos dias completos.
- MET-02.2 — O sistema DEVE guardar uma linha por conta e dia; uma nova coleta do mesmo dia substitui os valores, sem duplicar.
- MET-02.3 — Os erros seguem MET-01.4 a MET-01.6.

### MET-03 — Frescor
- MET-03.1 — O dashboard DEVE exibir "Atualizado há X min" com a sincronização bem-sucedida **mais antiga** entre as contas filtradas.
- MET-03.2 — SE uma conta filtrada estiver sem sincronização bem-sucedida há mais de 26 h, ou em `NEEDS_REAUTH`/`DISCONNECTED`, ou com `PERMISSION_MISSING`, ENTÃO o dashboard DEVE mostrar um alerta com o nome da conta e o motivo em pt-BR, com link para Contas quando a ação for reconectar.
- MET-03.3 — Cada linha da tabela de posts DEVE mostrar o marco (1h, 24h, 7d) e o horário da coleta do valor exibido; destino ainda sem coleta mostra "Aguardando primeira coleta".

### MET-04 — KPIs e comparação
- MET-04.1 — O dashboard DEVE filtrar por período (presets 7, 14, 30 e 90 dias e personalizado de até 93 dias; dias no fuso da sub-conta), por contas e por rede (Instagram, Facebook), com os filtros na URL.
- MET-04.2 — O dashboard DEVE mostrar os KPIs: Publicações, Alcance, Visualizações, Curtidas e reações, Comentários, Compartilhamentos, Salvamentos, Engajamento, Taxa de engajamento e Seguidores (valor no fim e crescimento).
- MET-04.3 — Cada KPI DEVE mostrar a variação % contra o período anterior de mesma duração, imediatamente antes, com os mesmos filtros; SE o valor anterior for 0 ou nulo, ENTÃO DEVE mostrar "—" em vez da porcentagem.
- MET-04.4 — Os KPIs de post DEVEM considerar os destinos publicados (`published_at`) dentro do período, com o último valor coletado de cada um.

### MET-05 — Série diária
- MET-05.1 — O dashboard DEVE mostrar, por dia do período: publicações e engajamento dos posts publicados no dia (barras), e seguidores e alcance diário das contas (linhas, seletor).
- MET-05.2 — Dia sem publicação DEVE aparecer como zero; dia sem foto de seguidores ou sem alcance da conta DEVE aparecer como lacuna, sem interpolar.

### MET-06 — Tabela de posts e ranking
- MET-06.1 — O dashboard DEVE listar cada destino publicado no período: miniatura (do nosso storage), começo da legenda, rede, conta, data de publicação, as métricas canônicas, engajamento, taxa e o link do post na rede.
- MET-06.2 — A tabela DEVE ordenar por data, alcance, visualizações, curtidas, comentários, compartilhamentos, salvamentos, engajamento ou taxa (lista fechada), paginada (até 100 por página), com uma linha de total do filtro inteiro.
- MET-06.3 — O dashboard DEVE mostrar um ranking "Top 5 por engajamento" com os mesmos dados da tabela.

### MET-07 — Consistência
- MET-07.1 — Para qualquer período e filtro, cada KPI de soma DEVE ser igual à soma da coluna correspondente da tabela em todas as páginas e à linha de total; a taxa de engajamento do KPI DEVE ser igual à calculada a partir dos totais.
- MET-07.2 — Todo valor exibido DEVE vir de uma coleta guardada com horário; o dashboard NÃO DEVE consultar a rede.

### MET-08 — Acesso, isolamento e limites
- MET-08.1 — Quem tem papel na sub-conta (MANAGER, EDITOR, VIEWER; OWNER e ADMIN como MANAGER) DEVE poder ver as estatísticas; quem não tem acesso DEVE receber 404 `LOCATION_NOT_FOUND`.
- MET-08.2 — SE o filtro trouxer conta de outra sub-conta, ENTÃO o sistema DEVE responder 404 `SOCIAL_ACCOUNT_NOT_FOUND`. Todas as rotas entram na suíte de isolamento.
- MET-08.3 — As rotas DEVEM aplicar o limite `metrics_read`; acima dele, 429 `RATE_LIMITED` com `Retry-After`.

### Não funcionais
- MET-NF1 — As três rotas respondem em p95 < 500 ms e a página completa em < 1,5 s com 93 dias, 10 contas e 1.000 destinos publicados (teste de volume na tarefa 6).
- MET-NF2 — ≥ 98% dos destinos Instagram/Facebook publicados têm a coleta T+1h feita até T+24h (medido pela tarefa 8 com o adapter falso; em produção, pela consulta em `docs/testes/metricas-sandbox.md`).
- MET-NF3 — Nenhum token em payload de job, log ou resposta; jobs levam só ids (CLAUDE.md).
- MET-NF4 — Nenhuma chamada à Meta real nos testes (bloqueio de rede existente, `network-block.spec.ts`).

## 4. Design

### 4.1 Visão geral

```
publish.service ── destino PUBLISHED (published_at) ──┐   (spec 02, sem mudança)
                                                      ▼
scheduler ── metrics-sweep a cada 5 min (crm_system, só ids e horários)
   ├─ destinos IG/FB publicados há ≤ 8 dias com marco vencido ─► fila `metrics`: collect-post {targetId, stage}
   └─ contas IG/FB ACTIVE com next_run_at vencido (ou sem linha) ─► fila `metrics`: collect-account {accountId}
worker (RLS do tenant) ── MetricsCollectService ── GrantTokensService.getCredentials ── adapter integrations/social/insights
   └─ grava post_metric_snapshots + post_metrics (último valor) · account_metrics_daily · metric_syncs (frescor)
api ── /api/v1/locations/:locationId/metrics/{overview,daily,posts} ── MetricsQueryService (uma CTE base para KPI, tabela e ranking)
web ── /l/:locationId/estatisticas (Recharts)
```

Sem mudança no motor: o sweep descobre os destinos publicados pela coluna `published_at`, que já existe.

### 4.2 Dados (entra no `data-model.md` na tarefa 2, depois da aprovação)

Enums novos: `metric_stage` (`T1H`, `T24H`, `T7D`) · `metric_sync_error` (`PERMISSION_MISSING`, `AUTH`, `TEMPORARY`, `RATE_LIMITED`).

Todas **classe Tenant** (`ENABLE` + `FORCE`, política por `app.location_id`), FKs compostas com `location_id` (ADR-018), DML para `crm_app`.

**post_metrics** — último valor de cada destino · PK `target_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id | uuid | FK composta (`target_id`, `location_id`) → post_targets, `ON DELETE CASCADE` |
| location_id | uuid FK → locations | |
| stage | `metric_stage` nulo | Último marco coletado; nulo antes da primeira coleta |
| views, reach, likes, comments, shares, saves | int nulo | CHECK ≥ 0 |
| collected_at | timestamptz nulo | Horário do último valor (MET-03.3) |
| failures | int | 0 a 5 (CHECK); zera a cada marco |
| next_attempt_at | timestamptz nulo | Espera da nova tentativa (MET-01.4) |
| last_error | `metric_sync_error` nulo | |
| done | boolean | `true` depois de T+7d ou com o post sumido na rede (MET-01.7) |
| created_at, updated_at | timestamptz | Índice parcial `next_attempt_at` onde `done = false` |

**post_metric_snapshots** — uma linha por coleta · PK (`target_id`, `stage`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| target_id, location_id | uuid | FK composta → post_targets, cascata |
| stage | `metric_stage` | |
| collected_at | timestamptz | |
| views, reach, likes, comments, shares, saves | int nulo | |

**account_metrics_daily** · PK (`account_id`, `date`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| account_id, location_id | uuid | FK composta → social_accounts (`id`, `location_id`), cascata |
| date | date | `followers`: dia local (fuso da sub-conta) da coleta; `reach`/`views`: dia da Meta |
| followers, reach, views | int nulo | Upsert por coluna: a foto de seguidores não apaga o alcance do mesmo dia |
| collected_at | timestamptz | Índice (`location_id`, `date`) |

**metric_syncs** — frescor por conta · PK `account_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| account_id, location_id | uuid | FK composta → social_accounts, cascata |
| last_success_at | timestamptz nulo | Qualquer coleta da conta (post ou diária) que deu certo |
| next_run_at | timestamptz | Próxima coleta diária: 06:00 do dia seguinte no fuso da sub-conta |
| failures | int | Da coleta diária; 0 a 5 |
| last_error | `metric_sync_error` nulo | Limpo no próximo sucesso |
| last_error_at | timestamptz nulo | |
| updated_at | timestamptz | Índice `next_run_at` |

**Mudanças em tabelas existentes:** índice parcial em `post_targets` (`location_id`, `published_at`) onde `status = 'PUBLISHED'` (dashboard) e (`published_at`) onde `status = 'PUBLISHED' AND platform IN ('INSTAGRAM','FACEBOOK')` (sweep).

**`crm_system` lê (colunas):** `post_targets.published_at` (além das já liberadas), `post_metrics` (`target_id`, `location_id`, `stage`, `next_attempt_at`, `done`), `metric_syncs` (`account_id`, `location_id`, `next_run_at`), `social_accounts.platform`. Nada de valores de métricas nem de `posts`.

Volume: ~50 sub-contas × 4 contas × 60 destinos/mês ≈ 12 mil destinos e 36 mil snapshots por mês, mais ~6 mil linhas diárias de conta. Tabelas comuns bastam: **ADR-023** (tarefa 1) fecha o ADR-009 sem TimescaleDB nem partição.

### 4.3 Permissão, limite e erros

- Permissão nova `METRICS_VIEW` (`location`: MANAGER, EDITOR, VIEWER) em `packages/shared/src/permissions.ts`. Separada de `POSTS_VIEW` para a spec 07 poder abrir as estatísticas a um papel só de leitura de relatórios sem mexer em posts. **Decisão a aprovar** (alternativa: reusar `POSTS_VIEW`).
- Limite novo `metrics_read: { limit: 120, ttlMs: 60_000, key: 'user+location' }` em `rate-limits.ts`.
- Erros de domínio: `LOCATION_NOT_FOUND` (404), `SOCIAL_ACCOUNT_NOT_FOUND` (404, reusa o do motor), `VALIDATION_ERROR` (400: período invertido, > 93 dias, chave desconhecida, ordenação fora da lista), `RATE_LIMITED` (429). Sem código novo.
- Mensagens pt-BR dos alertas (`METRIC_SYNC_MESSAGES` no shared): `STALE` "Sem atualização há mais de 26 h", `NEEDS_REAUTH`/`DISCONNECTED` "Reconecte a conta para voltar a coletar", `PERMISSION_MISSING` "A conta não deu permissão de estatísticas. Reconecte e aceite todas as permissões", `RATE_LIMITED`/`TEMPORARY` "A rede está limitando as consultas; nova tentativa em breve".

### 4.4 Adapter (`apps/server/src/integrations/social/insights/`)

```ts
// social-insights.ts
export type MetricValues = { views: number | null; reach: number | null; likes: number | null;
  comments: number | null; shares: number | null; saves: number | null };
export interface AccountDay { date: string /* YYYY-MM-DD, dia da Meta */; reach: number | null; views: number | null }
export interface SocialInsights {
  readonly platform: 'INSTAGRAM' | 'FACEBOOK';
  postMetrics(credentials: PublishCredentials, externalPostId: string, format: PostFormat): Promise<MetricValues>;
  accountMetrics(credentials: PublishCredentials, since: Date, until: Date): Promise<{ followers: number | null; days: AccountDay[] }>;
}
export class InsightsPermissionError extends Error {}   // códigos 10 e 200 nesta chamada
export class InsightsTargetGoneError extends Error {}   // 100 com subcódigo 33 no id do post
```

- `instagram.insights.ts` e `facebook.insights.ts` usam `MetaGraph.getAs` com um `MetaErrorMap` próprio: `10`/`200` → `InsightsPermissionError` (**não** vira `PERMISSION_REMOVED` nem `NEEDS_REAUTH`, ao contrário da regra geral; **decisão a aprovar**), `100`/`33` no post → `InsightsTargetGoneError` (não é `ACCOUNT_UNAVAILABLE`), `190` segue a regra geral (`ProviderAuthError`), limite e 5xx → `ProviderTemporaryError`.
- Métrica recusada (código 100 sem subcódigo 33, "metric not supported"): uma nova chamada só com `reach` + campos de contagem; o resto fica nulo e o log registra o nome da métrica (sem token).
- `fake.insights.ts` (só em teste, como o publisher falso) e `insights-registry.ts`. Respostas montadas da documentação em `test/fixtures/social/{instagram,facebook}/insights-*.json`, sem ids nem tokens reais.

### 4.5 Jobs e agendamento

| Fila | Job | jobId | Quem enfileira | Retry |
| --- | --- | --- | --- | --- |
| `metrics` | `collect-post` `{ agencyId, locationId, targetId, stage }` | `post-metrics-<targetId>-<stage>-<next_attempt_at em ms, ou 0>` | `metrics-sweep` | nenhum no BullMQ (no banco, MET-01.4) |
| `metrics` | `collect-account` `{ agencyId, locationId, accountId }` | `account-metrics-<accountId>-<YYYYMMDDHH UTC>` | `metrics-sweep` | idem |

- Fila com concorrência `METRICS_CONCURRENCY` (padrão 4) e limitador `METRICS_QUEUE_RATE` (padrão 120 jobs/min); jobs concluídos ficam 24 h para deduplicar.
- **`modules/scheduling/metrics-sweep.ts`** (no `scheduler`, intervalo de 5 min, ao lado do dispatcher; espera o ciclo no desligamento). Com `crm_system`, lote de até 500:
  - destinos: `status = 'PUBLISHED'`, `platform IN (IG, FB)`, `published_at >= now() − 8 dias`, sem `post_metrics` ou com `done = false`, `next_attempt_at` nulo ou vencido, e **marco devido** = o maior entre T1H (≥ 1 h), T24H (≥ 24 h), T7D (≥ 7 d) que seja maior que `stage` (MET-01.3); conta da linha `ACTIVE`;
  - contas: `ACTIVE`, IG/FB, sem `metric_syncs` ou `next_run_at <= now()`.
- **`modules/metrics/collect.service.ts`** (worker, contexto CLS do payload): confere de novo o destino sob RLS (ainda publicado, post não apagado, marco ainda devido), pede `getCredentials(accountId)`, chama o adapter e, numa transação: upsert do snapshot do marco, atualiza `post_metrics` (valores, `stage`, `collected_at`, `failures = 0`, `done` se T7D) e `metric_syncs.last_success_at`. Erros: temporário/limite → `failures + 1`, `next_attempt_at` pela escada; 5ª falha → avança `stage` sem valores novos e registra `last_error` (MET-01.4); `ProviderAuthError` → `ConnectionHealthService.markGrantNeedsReauth` (MET-01.5); `InsightsPermissionError` → `metric_syncs.last_error = PERMISSION_MISSING` (MET-01.6); `InsightsTargetGoneError` → `done = true` (MET-01.7); `AccountNotUsableError` → sem nova tentativa (o sweep só volta quando a conta for `ACTIVE`).
- Coleta diária: `followers` vai para a data local de hoje; `days` (últimos dois dias completos) para as datas da Meta; `next_run_at` = próximo 06:00 local.

### 4.6 API (`modules/metrics/metrics.controller.ts`)

Todas `GET`, `@RequirePermission('METRICS_VIEW')`, `@Throttle('metrics_read')`, query validada por zod `strict()` do shared.

`MetricsFilter` (`packages/shared/src/schemas/metrics.ts`): `{ from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', accountIds?: uuid[] (≤ 25), platforms?: ('INSTAGRAM'|'FACEBOOK')[] }`, `to − from ≤ 92` (93 dias inclusivos), datas no fuso da sub-conta.

| Rota | Resposta |
| --- | --- |
| `GET /api/v1/locations/:locationId/metrics/overview` | `{ range: {from,to,previousFrom,previousTo}, kpis: Record<Kpi, {value, previous, deltaPct}>, freshness: { oldestSuccessAt, accounts: [{accountId, name, platform, lastSuccessAt, alert: null \| 'STALE' \| 'NEEDS_REAUTH' \| 'DISCONNECTED' \| 'PERMISSION_MISSING' \| 'RATE_LIMITED' \| 'TEMPORARY'}] } }` |
| `GET .../metrics/daily` | `{ days: [{ date, posts, engagement, followers \| null, accountReach \| null, accountViews \| null }] }` |
| `GET .../metrics/posts` + `sort` (z.enum: `publishedAt`, `reach`, `views`, `likes`, `comments`, `shares`, `saves`, `engagement`, `engagementRate`), `order` (`asc`/`desc`), `page`, `pageSize` (≤ 100) | `{ items: [{ targetId, postId, accountId, platform, format, publishedAt, captionExcerpt (≤ 120), thumbnail, permalink, stage, collectedAt, views, reach, likes, comments, shares, saves, engagement, engagementRate }], total, totals: MetricTotals }` |

`Kpi` = `posts`, `reach`, `views`, `likes`, `comments`, `shares`, `saves`, `engagement`, `engagementRate`, `followers`, `followerGrowth`. O ranking é `metrics/posts?sort=engagement&order=desc&pageSize=5`.

**Consistência (MET-07):** `MetricsQueryService` monta **uma** CTE base (destinos `PUBLISHED`, IG/FB, `published_at` no intervalo local, post não apagado, filtros) com `LEFT JOIN post_metrics`; `overview.kpis`, `posts.totals` e `posts.items` saem dela (agregado e página). `$queryRaw` com template parametrizado; ordenação por mapa fixo `z.enum → Prisma.sql` (sem `Prisma.raw`, ADR-004), nulos por último. Período anterior = mesma CTE com o intervalo deslocado. Seguidores: soma, entre as contas filtradas, da última foto ≤ fim (e ≤ início para o crescimento). Frescor = `min(last_success_at)` das contas filtradas IG/FB não desconectadas; alerta conforme MET-03.2.

### 4.7 Front (`apps/web/src/features/metrics/`, rota `/l/:locationId/estatisticas`)

- Item "Estatísticas" no menu da sub-conta (visível com `METRICS_VIEW`). Recharts (já no `stack.md`; versão fixada no `package.json`, sem ADR).
- **Cabeçalho:** presets 7/14/30/90 dias + personalizado; contas (multisseleção com avatar); rede; "Atualizado há X min" (`date.ts`, fuso da sub-conta, revalida a cada minuto); alertas de MET-03.2 acima dos KPIs. Filtros na URL (`?de=&ate=&contas=&redes=`).
- **KPIs:** 10 cartões com valor (algarismos tabulares), delta % colorido (verde/vermelho, "—" sem base) e tooltip com a fórmula. Seguidores mostra o valor e o crescimento.
- **Série diária:** dois gráficos lado a lado (um em telas estreitas), cada um com uma escala só: barras (publicações ou engajamento, alternável) e linha (seguidores ou alcance da conta, alternável); lacunas sem interpolar (`connectNulls={false}`). Os mesmos números numa tabela recolhível ("Ver dados por dia em tabela").
- **Top 5 por engajamento** (miniatura, legenda, rede, engajamento, taxa) e **tabela** paginada com ordenação, "—" para nulos, marco e horário da coleta, link "Ver na rede", e linha de total fixa.
- Estados vazios: sem contas IG/FB ("Conecte Instagram ou Facebook para ver estatísticas", link para Contas); sem posts no período; carregando (esqueleto).
- `api-client`: chaves `['metrics', locationId, 'overview'|'daily'|'posts', filtros]`.

### 4.8 Testes

- Shared: schemas (strict, 94 dias recusado, `sort` fora da lista), fórmulas (`engagement` com nulos, taxa sem alcance), `can()` com `METRICS_VIEW`, `metrics_read` estoura no valor certo.
- Banco: `rls-coverage` com as quatro tabelas; A não lê nem grava em B; FK composta recusa métrica de destino/conta de outra sub-conta sem RLS; `crm_system` lê só as colunas liberadas.
- Adapter: respostas gravadas para cada métrica e o fallback; mapa de erros (10/200, 100/33, 190, limite).
- Worker/sweep: marcos certos na fronteira (59 min não, 60 min sim); atraso coleta só o mais recente; escada de espera e 5ª falha; reauth, permissão e post sumido; deduplicação por `jobId`; payload só com ids.
- API: isolamento (A lê B → 404; conta de B no filtro → 404); VIEWER lê; **propriedade de consistência** com dados aleatórios (soma da tabela em todas as páginas = KPI = total, para filtros aleatórios); comparação com período anterior; fuso (post às 23:30 de São Paulo cai no dia local certo); volume (MET-NF1).
- Web: Testing Library com `fetch-mock` (KPIs, "—", alertas, filtros na URL, total = KPI); Playwright: abrir Estatísticas com dados do seed.

## 5. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(metricas): <resumo> [IDs]`. **Onda 1** roda em paralelo; **onda 2** em paralelo depois da tarefa 2 (e da 1 para quem usa o shared); **onda 3** fecha. Os contratos de 4.4, 4.5 e 4.6 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1 (em paralelo)

- [x] 1. **Contratos no shared + ADR-023**
  - `schemas/metrics.ts` (`MetricsFilter`, `MetricsPostsQuery`, respostas de 4.6, `Kpi`, `MetricStage`, `MetricSyncError`), `metrics.ts` (fórmulas `engagementOf`, `engagementRateOf`, `deltaPct`, `METRIC_STAGE_OFFSETS`, `METRIC_RETRY_DELAYS_MIN`, `METRIC_SYNC_MESSAGES` e rótulos/tooltips pt-BR), `METRICS_VIEW`, `metrics_read` ligado ao throttler. ADR-023 (tabelas comuns, fecha o ADR-009).
  - _Requisitos: MET-03.2, MET-04.1, MET-04.3, MET-06.2, MET-08.1, MET-08.3_

- [x] 2. **Schema com RLS**
  - `schema.prisma` + migration `<timestamp>_metricas` (enums, quatro tabelas, CHECKs, índices de 4.2 inclusive os de `post_targets`, `ENABLE`/`FORCE`, políticas, grants por coluna para `crm_system`); `data-model.md` atualizado no mesmo commit.
  - _Requisitos: MET-01.2, MET-02.2, MET-08.2, MET-NF3_

- [x] 3. **Adapter de insights da Meta**
  - `integrations/social/insights/` (contrato de 4.4, Instagram, Facebook, falso, registry), respostas gravadas, mapa de erros, fallback de métrica recusada. Escreve `docs/testes/metricas-sandbox.md` com o roteiro de conferência dos itens ⚠ (fica pendente até o app de teste da Meta, como a tarefa 18 da spec 01).
  - _Requisitos: MET-01.2, MET-01.5, MET-01.6, MET-01.7, MET-02.1, MET-NF4_

### Onda 2 (em paralelo, depois da 2; a 4 também depois da 3)

- [x] 4. **Coleta no worker**
  - Fila `metrics`, processors `collect-post` e `collect-account`, `MetricsCollectService` (4.5), usando o adapter falso nos testes.
  - _Requisitos: MET-01.1–01.8, MET-02.1–02.3, MET-NF3_

- [x] 5. **Sweep no scheduler**
  - `modules/scheduling/metrics-sweep.ts` com `crm_system`, marco devido, lotes, jobIds de 4.5, desligamento limpo.
  - _Requisitos: MET-01.1, MET-01.3, MET-01.5, MET-02.1_

- [x] 6. **API de métricas**
  - `modules/metrics` (controller, `MetricsQueryService` com a CTE única), as três rotas, suíte de isolamento, teste de propriedade de consistência, comparação, fuso e volume.
  - _Requisitos: MET-03.1, MET-03.2, MET-04.2–04.4, MET-05.1, MET-05.2, MET-06.1–06.3, MET-07.1, MET-07.2, MET-08.1–08.3, MET-NF1_

- [x] 7. **Página Estatísticas no web** (precisa só da tarefa 1; pode começar assim que ela fechar)
  - Rota, menu, `api-client`, cabeçalho e filtros na URL, KPIs, gráfico Recharts, Top 5, tabela com total, alertas de frescor e estados vazios, com `fetch-mock`.
  - _Requisitos: MET-03.1–03.3, MET-04.1–04.3, MET-05.1, MET-05.2, MET-06.1–06.3, MET-07.1_

### Onda 3

- [x] 8. **Ponta a ponta e fechamento** (enxuta: Playwright e seed depois)
  - Teste de integração: publicar com o publisher falso → sweep → coleta com o insights falso → dashboard com os valores (e MET-NF2 com 1.000 destinos); seed com métricas de exemplo; Playwright abrindo Estatísticas; revisão `/spec-revisar` (rastreabilidade MET → teste); status desta spec e do README.
  - _Requisitos: MET-NF2, MET-07.1, MET-01.1, MET-03.1_

- [ ] 9. **Conferência em sandbox** (pendente até o app de teste da Meta; não bloqueia o merge)
  - Rodar `docs/testes/metricas-sandbox.md` com uma conta IG e uma Página de teste; ajustar nomes de métricas, a fronteira do dia e o Changelog se algo mudou.
  - _Requisitos: MET-01.2, MET-02.1_

## 6. Decisões para o dono aprovar

1. **Escada de coleta enxuta** T+1h/24h/7d (sem 6h, 72h, 30d) e congelamento em 7 dias; atrasos coletam só o marco mais recente.
2. **Só Instagram e Facebook**; o dashboard filtra só essas redes, e posts de TikTok/YouTube não aparecem nas estatísticas até a próxima spec.
3. **Alcance do KPI = soma do alcance dos posts do período** (consistente com a tabela). O alcance diário da conta (contas únicas, não somável entre dias) aparece só na série, no dia da Meta.
4. **Falta de permissão de métricas não derruba a conta** (diferente da regra geral da spec 01 para os códigos 10/200): a publicação segue e o dashboard avisa.
5. **Permissão nova `METRICS_VIEW`** com os mesmos papéis de `POSTS_VIEW`.
6. **Sem rollups nem TimescaleDB** (ADR-023): consultas diretas nas tabelas com índices, medidas no teste de volume.
7. **Taxa de engajamento só sobre alcance** (sem o fallback por seguidores da referência).

## Changelog

| Data | Mudança |
| --- | --- |
| 14/12/2026 | Versão inicial em modo entrega (junta as specs 04 e 05 do roadmap). `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 14/12/2026 | Tarefa 3: respostas de teste em `test/fixtures/social/{instagram,facebook}/insights-*.json` (junto das demais da rede, em vez de `meta-insights/`); `accountMetrics` espera fronteiras de dia da Meta (`lastCompleteMetaDays`); métrica diária da conta recusada devolve `days: []` e mantém os seguidores. |
| 14/12/2026 | Tarefa 7: a série diária vira dois gráficos de uma escala cada, em vez de um `ComposedChart` de dois eixos (barras e linha têm escalas sem relação; dois eixos confundem a leitura), mais a tabela recolhível dos dias. Filtros na URL também levam `ordem`, `dir` e `pagina` da tabela. |
| 14/12/2026 | Tarefa 5: o `jobId` de `collect-post` usa `next_attempt_at` (em ms, `0` sem espera) no lugar de `failures`, que o `crm_system` não lê; cada falha muda o horário e libera um novo job. A varredura roda no ciclo do scheduler com marca de 5 min no Redis (`scheduler:metrics-sweep:<bucket>`); constantes, payloads e `jobId`s em `modules/metrics/metrics-queue.ts`. |
| 14/12/2026 | Tarefa 8 (enxuta): `test/integration/metrics-e2e.int-spec.ts` com api, worker e scheduler juntos: publicação de IG e FB pelo motor (publisher falso), sweep nos marcos 1h/24h/7d, coleta com o insights falso, coleta diária da conta na série e no KPI de seguidores, falha temporária seguida de sucesso, KPI = soma da tabela = total, e uma segunda sub-conta que não aparece. Ficam para depois: Playwright abrindo Estatísticas, seed de demonstração com métricas, a medição de MET-NF2 com 1.000 destinos e a revisão `/spec-revisar`. Nenhum bug encontrado entre coleta, sweep e API. |
| 22/12/2026 | Correção em produção (MET-04.2, MET-05.1): seguidores, alcance e visualizações diárias da conta deixam de somar contas `DISCONNECTED` quando não há filtro de contas (a Vila Gastro mostrava 16.293 seguidores, soma de quatro contas desconectadas com a ativa); pedidas pelo id, entram, como no frescor. Métricas dos posts já publicados por elas seguem no histórico. |
