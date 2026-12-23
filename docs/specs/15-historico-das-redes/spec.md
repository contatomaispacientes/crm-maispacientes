# 15 — Histórico das redes (posts feitos fora da plataforma) (modo entrega) · Spec

> Status: **Implementado** (23/12/2026, modo entrega; aprovada em 22/12/2026) · Prefixo: `HIS` · Depende de: 01 (Conexões), 04 (Métricas), 10 (Métricas TikTok/YouTube), 12 (Origem) · Afeta: 03 (calendário e lista), 06 (melhor horário), 07 (relatórios e visão da agência), 13 (metas), 14 (conector MCP) · Marco: O2 (estatísticas confiáveis) e O5 (loop inteligente)
> Modo entrega: um documento só (requisitos, design e tarefas), aprovado uma vez. Pedida pelo dono em 22/12/2026, depois de ver a Vila Gastro com "2 publicações" num perfil de 20 posts: "importar os dados de antes da plataforma de todos os perfis de redes sociais". É exceção à regra de não abrir specs antes do piloto, como a spec 14.

## 1. Contexto e escopo

Hoje as Estatísticas só contam os posts **publicados pelo sistema**. A spec 04 deixou de fora os "posts nativos", feitos direto na rede ou em outra ferramenta. O resultado é um painel que não bate com o perfil: KPIs, ranking, "Desempenho por", melhor horário, metas e o PDF mensal enxergam só uma parte do que o cliente publicou. Quem conecta um cliente novo começa com o painel vazio, mesmo que o perfil tenha anos de conteúdo.

**Entra:**
- **Importar o histórico** de cada conta conectada (Instagram, Facebook, TikTok, YouTube):
  - os posts dela num período escolhido (3, 6, 12 ou 24 meses), com legenda, data, formato, link e capa;
  - as métricas atuais de cada post, nas mesmas seis métricas canônicas da spec 04.
- **Histórico diário da conta** nos últimos 90 dias:
  - alcance e visualizações diárias, onde a rede oferece (seção 2);
  - inscritos diários do YouTube, reconstruídos pela Analytics.
- Três formas de começar a importação:
  - por conta, em Contas;
  - em todas as contas da sub-conta;
  - em todas as sub-contas da agência (OWNER e ADMIN).
- **Importação automática** ao conectar uma conta nova, com 12 meses.
- **Novos posts nativos** detectados uma vez por dia em cada conta. Assim o painel não volta a ficar incompleto depois da importação.
- Posts importados entram como **somente leitura**, com a origem "Publicado na rede":
  - aparecem no calendário, na lista, nas Estatísticas, no CSV, no PDF, na visão da agência, no melhor horário e nas metas;
  - podem receber categoria e tags (spec 12);
  - não podem ser editados, reagendados, publicados de novo nem enviados à aprovação;
  - "Remover do CRM" esconde o post do sistema e nunca o apaga da rede.
- Andamento visível (encontrados, importados, ignorados), com opção de cancelar. Uma importação por conta de cada vez.

**Fora desta entrega:**
- Stories (a API só devolve os das últimas 24 h), lives, anúncios e posts de terceiros (marcações, colaborações em que a conta não é dona).
- Conteúdo dos comentários, DMs e demografia do público.
- Histórico de seguidores do Instagram, Facebook e TikTok: nenhuma das três APIs dá o total por dia no passado (decisão 4). Nelas, a série de seguidores começa na conexão.
- Baixar o vídeo ou as imagens em tamanho cheio. Só a capa entra (decisão 5).
- Reimportar ou atualizar as métricas de posts antigos depois da importação. O valor guardado é o do dia da importação (decisão 3).
- Apagar ou editar o post na rede a partir do CRM.

## 2. O que cada rede devolve

Tudo passa pelos adapters de `apps/server/src/integrations/social/insights/*`, com os escopos que a spec 01 já pede. Nenhum escopo novo é necessário.

| Rede | Lista de posts | Métricas do post | Histórico diário da conta (90 dias) |
| --- | --- | --- | --- |
| Instagram | `GET /{ig-user-id}/media`, paginado. Campos: `id`, `caption`, `media_type`, `media_product_type`, `permalink`, `timestamp`, `thumbnail_url`/`media_url`, `like_count`, `comments_count`. Stories e anúncios ficam fora | `postMetrics` atual (insights por mídia). Mídia anterior à conta profissional recusa insights (`#100`, subcódigo `2108006` ⚠): ficam curtidas e comentários dos campos, e o resto fica nulo | `reach` e `views` (total_value) um dia por chamada, a mesma chamada da coleta diária |
| Facebook | `GET /{page-id}/published_posts`, paginado (sem o parâmetro `since`, que troca o cursor por paginação por tempo). Campos: `id`, `message`, `created_time`, `permalink_url`, `full_picture`, `attachments{media_type,type,target{id}}` (o `target.id` é o id alternativo do post, HIS-02.2) | `postMetrics` atual | Métricas diárias atuais do adapter, em janelas de 30 dias |
| TikTok | `POST /v2/video/list/` (escopo `video.list`), por cursor, 20 por página. Campos: `id`, `create_time`, `video_description`, `title`, `share_url`, `cover_image_url`, `view_count`, `like_count`, `comment_count`, `share_count` | Os contadores da própria lista (sem chamada extra) | Não há (seguidores só na foto atual, spec 10) |
| YouTube | `channels.list` (`contentDetails`) para achar a playlist de envios; `playlistItems.list` (50 por página); `videos.list` (`snippet,statistics,status`, 50 por chamada). Só vídeos públicos; transmissões futuras e ao vivo ficam fora. Legenda = título + descrição | `statistics` do `videos.list` | `views`, `subscribersGained` e `subscribersLost` por dia (Analytics), com o saldo pedido até hoje para reconstruir os inscritos |

**Mapa de formato:**

| Rede | Como a rede descreve | `post_format` |
| --- | --- | --- |
| Instagram | `REELS` | `REEL` |
| Instagram | `CAROUSEL_ALBUM` | `CAROUSEL` |
| Instagram | `IMAGE` | `PHOTO` |
| Instagram | `VIDEO` de feed | `VIDEO` |
| Facebook | `photo` | `PHOTO` |
| Facebook | `video` / `video_inline` / `video_autoplay` | `VIDEO` |
| Facebook | `album` | `CAROUSEL` |
| Facebook | `share` / `link` | `LINK` |
| Facebook | sem anexo ou anexo desconhecido | `TEXT` |
| TikTok | qualquer vídeo | `VIDEO` |
| YouTube | qualquer vídeo | `VIDEO` |

**Erros:** os mesmos da coleta da spec 04.
- Falha de autenticação pede reconexão, sem nova tentativa automática.
- Falha temporária ou limite de taxa espera, com nova tentativa crescente, até 5 vezes por página.
- Permissão ausente encerra a importação como `PARTIAL` e explica o motivo em pt-BR.

## 3. Requisitos (EARS)

### HIS-01 — Iniciar e acompanhar
- HIS-01.1 — Em Contas, cada conta `ACTIVE` DEVE ter "Importar histórico", com a escolha do período (3, 6, 12 ou 24 meses; padrão 12). Contas `NEEDS_REAUTH` ou `DISCONNECTED` DEVEM mostrar o botão desabilitado, com o motivo.
- HIS-01.2 — "Importar todas" DEVE aparecer em Contas, para todas as contas `ACTIVE` da sub-conta, e em Agência → Sub-contas (OWNER e ADMIN), para todas as sub-contas ativas. Contas que já têm importação em andamento DEVEM ser puladas e contadas na resposta.
- HIS-01.3 — QUANDO uma conta for conectada pela primeira vez na sub-conta, ou reconectada depois de `DISCONNECTED`, o sistema DEVE iniciar uma importação de 12 meses sem pedir nada.
- HIS-01.4 — SE já houver importação `QUEUED` ou `RUNNING` para a conta, ENTÃO iniciar outra DEVE responder 409 `HISTORY_IMPORT_RUNNING`.
- HIS-01.5 — A tela DEVE mostrar, por conta:
  - a situação (Na fila, Importando, Concluída, Concluída em parte, Falhou, Cancelada);
  - os contadores: posts encontrados, importados e ignorados (já existentes);
  - os dias de histórico gravados;
  - o horário de início e de fim;
  - em `PARTIAL` ou `FAILED`, o motivo em pt-BR.
  A situação DEVE ser atualizada sozinha enquanto a importação roda (consulta a cada 5 s).
- HIS-01.6 — "Cancelar" DEVE parar a importação antes da próxima página. O que já foi importado fica.
- HIS-01.7 — Importar e cancelar exigem a permissão `HISTORY_IMPORT` (OWNER, ADMIN; MANAGER na sub-conta). Ver o andamento exige `METRICS_VIEW`.

### HIS-02 — Posts importados
- HIS-02.1 — Cada post nativo DEVE virar um post com um destino `PUBLISHED`:
  - `published_at` e `run_at` iguais ao horário da rede;
  - `external_id` e link da rede;
  - formato pelo mapa da seção 2;
  - legenda da rede (até 65.000 caracteres; o resto é cortado);
  - `posts.native = true`;
  - autor = quem pediu a importação (na automática e na detecção diária: quem conectou a conta, ou o OWNER mais antigo).
- HIS-02.2 — SE o post da rede já existir na sub-conta, seja publicado pelo sistema ou importado antes (mesma conta e mesmo `external_id`), ENTÃO ele DEVE ser ignorado e contado como "ignorado". Importar duas vezes nunca duplica (HIS-NF2).
- HIS-02.3 — Um post nativo removido do CRM ("Remover do CRM") NÃO DEVE voltar numa importação ou detecção seguinte.
- HIS-02.4 — A capa DEVE ser baixada pelo servidor e gravada no storage com chave gerada no servidor (ADR-006). Regras:
  - no máximo 1 imagem por post, até 2 MB, nos tipos JPEG, PNG ou WebP;
  - a capa nunca é linkada direto do CDN da rede;
  - sem capa, ou se a capa falhar, o post entra sem miniatura, e isso não conta como erro.
- HIS-02.5 — As capas importadas NÃO DEVEM aparecer na Mídia da sub-conta nem em `listar_midia` do conector MCP, e não podem ser usadas em posts novos.
- HIS-02.6 — Posts nativos DEVEM ter a origem "Publicado na rede" (`NATIVE`) no filtro Origem, nas colunas e no "Desempenho por" (spec 12).
- HIS-02.7 — SE alguém tentar editar, reagendar, duplicar para agendar, publicar de novo, enviar à aprovação ou incluir numa ação em massa um post nativo, ENTÃO o sistema DEVE responder 409 `POST_NATIVE_READ_ONLY`. Também vale para `editar_post` e `apagar_post` do conector MCP. Mudar categoria e tags DEVE continuar permitido.
- HIS-02.8 — "Remover do CRM" num post nativo DEVE apagar logicamente só no CRM. A tela DEVE confirmar com o texto "O post continua na rede; ele só deixa de aparecer aqui e nas estatísticas".
- HIS-02.9 — No calendário e na lista, o post nativo DEVE aparecer como publicado, com o selo "Publicado na rede" e o link para o post. O composer abre em modo leitura.

### HIS-03 — Métricas importadas
- HIS-03.1 — Cada post importado DEVE ter as métricas coletadas uma vez na importação, gravadas em `post_metrics` e num snapshot do marco novo `IMPORT`.
- HIS-03.2 — SE o post tiver menos de 7 dias na importação, ENTÃO a coleta DEVE seguir a escada normal da spec 04 até T+7d. SE tiver 7 dias ou mais, ENTÃO o valor da importação é o final (`done = true`).
- HIS-03.3 — Na tabela de posts, o marco `IMPORT` DEVE aparecer como "Na importação", com o dia. A dica DEVE explicar: "Valor acumulado até o dia da importação; posts antigos não são atualizados."
- HIS-03.4 — O histórico diário da conta DEVE gravar até 90 dias em `account_metrics_daily` (alcance e visualizações conforme a seção 2), sem sobrescrever o que a coleta diária já gravou.
- HIS-03.5 — No YouTube, o histórico DEVE gravar os inscritos de cada dia: total atual menos o saldo (`subscribersGained − subscribersLost`) dos dias seguintes. Instagram, Facebook e TikTok NÃO DEVEM ter seguidores inventados para o passado.
- HIS-03.6 — KPIs, tabela, ranking, "Desempenho por", série diária, CSV, PDF mensal, visão da agência, melhor horário (spec 06) e metas (spec 13) DEVEM incluir os posts nativos pela mesma CTE base. A consistência KPI × tabela × grupos (MET-07, CAT-05.3) continua valendo.
- HIS-03.7 — O PDF mensal e o CSV DEVEM ter a origem de cada post, como já acontece com as outras origens.

### HIS-04 — Detecção diária de novos posts nativos
- HIS-04.1 — Junto com a coleta diária de cada conta `ACTIVE` (06:00 no fuso da sub-conta, spec 04), o sistema DEVE buscar os posts da rede publicados depois do mais recente já conhecido, até 50 por dia, e importá-los pelas regras de HIS-02 e HIS-03.
- HIS-04.2 — A detecção só DEVE rodar em contas com pelo menos uma importação concluída (`DONE` ou `PARTIAL`). Isso impede que ela vire uma importação completa disfarçada.
- HIS-04.3 — Um post publicado pelo sistema NUNCA DEVE ser importado de novo pela detecção (HIS-02.2).

### HIS-05 — Acesso, isolamento e limites
- HIS-05.1 — Todas as rotas DEVEM ficar em `/api/v1/locations/:locationId/...`. A rota da agência só enfileira importações, cada uma no contexto da sua sub-conta.
- HIS-05.2 — Conta ou importação de outra sub-conta DEVE responder 404 (`SOCIAL_ACCOUNT_NOT_FOUND` ou `HISTORY_IMPORT_NOT_FOUND`). As rotas entram na suíte de isolamento.
- HIS-05.3 — Os jobs DEVEM levar `locationId` e `agencyId` no payload e rodar no contexto do tenant, com RLS. O cliente de sistema só lê o necessário para retomar importações paradas (seção 4.3).
- HIS-05.4 — Os limites são `history_import` (10 por hora por usuário; "Importar todas" conta 1) para iniciar, `posts_write` para cancelar (cancelar nunca fica preso ao limite de iniciar, HIS-01.6) e `metrics_read` nas leituras. Acima disso, a resposta é 429 `RATE_LIMITED` com `Retry-After`.
- HIS-05.5 — As chamadas às redes DEVEM passar pela mesma limitação de saída por rede da coleta de métricas. A importação usa uma prioridade menor que a publicação e a coleta, para nunca atrasar um post agendado (O1).
- HIS-05.6 — Os logs NUNCA DEVEM conter tokens, legendas inteiras nem URLs assinadas de capa.

### Não funcionais
- HIS-NF1 — Uma conta com 1.000 posts em 24 meses deve terminar em até 60 min sem estourar o limite de nenhuma rede. A publicação agendada no mesmo período não pode atrasar mais que o p99 de 60 s (O1).
- HIS-NF2 — A importação pode ser retomada: se o worker cair no meio, ela continua da última página gravada, sem duplicar. Isso é garantido pelo índice único por conta e `external_id`.
- HIS-NF3 — Os posts nativos não pesam no calendário: a consulta do mês continua abaixo de 300 ms com 2.000 posts nativos na sub-conta.

## 4. Design

### 4.1 Visão geral

```
web ── POST /locations/:id/social-accounts/:accountId/history-imports {months} ─► api
api ── cria history_imports(QUEUED) ─► fila history, job history-page {importId, locationId, agencyId}
worker ── history-page: lista 1 página de 5 posts da rede (adapter.listNativePosts)
        ├─ para cada post: pula se existe (conta, external_id ou id alternativo) → senão cria post + destino PUBLISHED + capa + métricas
        ├─ grava contadores, cursor e o mais recente visto numa transação
        └─ próxima página? enfileira history-page : enfileira history-account-days
worker ── history-account-days: adapter.accountHistory(janela de 10 dias) → account_metrics_daily (sem sobrescrever);
        9 janelas cobrem os 90 dias; a última fecha DONE/PARTIAL
coleta diária (spec 04) ── se a conta tem importação concluída → enfileira history-detect na fila history
worker ── history-detect: 1 página de 5 posts desde o mais recente conhecido; até 50 importados por dia;
        o mais recente conhecido só avança quando a lista acaba
```

A fila `history` é própria (concorrência 1, limitador `HISTORY_QUEUE_RATE`, padrão 12 jobs/min) e roda no worker: a importação nunca ocupa a vez da coleta (fila `metrics`) nem da publicação (HIS-05.5). Cada job faz poucas chamadas (até 1 lista + 5 métricas + 5 capas, ou até 10 dias do histórico diário), então o limite por job vale ~por chamada. Cada página é um job curto. Cancelar, retomar e limitar a taxa funcionam por página. A importação reaproveita os adapters de métricas (`postMetrics`) e a gravação de `post_metrics` da coleta (`collect.service.ts`). Não existe um segundo caminho de gravação de métricas.

**ADR-031** (tarefa 2): o post nativo vira `posts` + `post_targets` comuns, marcados com `posts.native`, em vez de uma tabela paralela. Assim, todas as consultas de Estatísticas, PDF, melhor horário e metas incluem os nativos pela mesma CTE, e a consistência da spec 04 continua de graça. O custo é bloquear a edição em todos os pontos de escrita (HIS-02.7), o que fica centralizado num único `assertNotNative` em `PostsService`.

### 4.2 Contratos

**Adapter** (`social-insights.ts`), novos métodos em `SocialInsights`:
```ts
listNativePosts(credentials, { since: Date; cursor: string | null; limit: number }):
  Promise<{ posts: NativePost[]; nextCursor: string | null }>
accountHistory(credentials, { since: Date; until: Date }): Promise<AccountHistoryDay[]>

interface NativePost {
  externalId: string; publishedAt: Date; caption: string; format: PostFormat;
  aliasIds?: string[];                                 // outros ids do mesmo post (Facebook: id do vídeo do anexo)
  permalink: string | null; coverUrl: string | null;   // URL da rede, só usada para baixar a capa
  metrics: MetricValues | null;                        // quando a lista já traz (TikTok, YouTube)
}
interface AccountHistoryDay { date: string; reach: number | null; views: number | null; followers: number | null }
```
O adapter falso (`fake.insights.ts`) ganha uma lista de posts nativos configurável por conta, com paginação, para os testes.

**Fila `history`** (`history-queue.ts`): jobs `history-page` e `history-account-days` com `{agencyId, locationId, importId}` (o cursor e a fase ficam em `history_imports`: `crm:pages-done` = 1ª janela diária, `crm:days:N` = N janelas gravadas) e `jobId` `history-{importId}-{updated_at}` para qualquer passo e para a retomada; `history-detect` com `{agencyId, locationId, accountId, since, cursor, imported, latest}` (o cursor da rede não é segredo, seção 4.3).

**Shared:**
- `HistoryImportStatus`, `HISTORY_IMPORT_MONTHS = [3, 6, 12, 24]`, `HISTORY_DAYS = 90`, `HISTORY_DAILY_DETECT_LIMIT = 50`;
- schemas zod `strict()` `StartHistoryImportBody { months }` e `HistoryImportView`;
- `POST_ORIGINS` + `NATIVE` (rótulo "Publicado na rede"; `postOriginOf` aceita `native`, que vem antes das outras origens), `METRIC_STAGES` + `IMPORT` (rótulo "Na importação" e a dica de HIS-03.3);
- a escada fica em `METRIC_LADDER_STAGES` (`T1H`, `T24H`, `T7D`): `METRIC_STAGE_OFFSETS`, os jobs `collect-post` e o retorno de `dueMetricStage` usam só ela. `dueMetricStage(publishedAt, now, collected, collectedAt?)` trata `IMPORT` como os marcos já alcançados em `collectedAt` (HIS-03.2); a tarefa 4 passa `post_metrics.collected_at`;
- permissão `HISTORY_IMPORT` e limite `history_import`;
- mensagens pt-BR dos motivos de `PARTIAL` e `FAILED`;
- códigos de erro `HISTORY_IMPORT_RUNNING`, `HISTORY_IMPORT_NOT_FOUND`, `POST_NATIVE_READ_ONLY` e `ACCOUNT_NOT_ACTIVE`;
- `POST_NATIVE_READ_ONLY` também em `BULK_FAILURE_CODES` (falha por item da ação em massa);
- `native?: boolean` em `PostSummary`/`PostDetail`, `CalendarItem` e `MetricsPostItem` (selo e modo leitura da web; o servidor sempre preenche);
- `ReportTopPost.origin` (coluna Origem nos top posts do PDF mensal, HIS-03.7).

**Rotas:**

| Rota | Permissão | Resposta |
| --- | --- | --- |
| `POST /api/v1/locations/:locationId/social-accounts/:accountId/history-imports` | `HISTORY_IMPORT` | 202 `HistoryImportView` · 409 `HISTORY_IMPORT_RUNNING` · 409 `ACCOUNT_NOT_ACTIVE` |
| `POST /api/v1/locations/:locationId/history-imports` (todas da sub-conta) | `HISTORY_IMPORT` | 202 `{ started: n, skipped: n }` |
| `POST /api/v1/agency/history-imports` (todas as sub-contas) | OWNER/ADMIN | 202 `{ started: n, skipped: n }` |
| `GET /api/v1/locations/:locationId/history-imports` | `METRICS_VIEW` | A última importação de cada conta |
| `POST /api/v1/locations/:locationId/history-imports/:importId/cancel` | `HISTORY_IMPORT` (limite `posts_write`) | 204 |

**Respostas de posts** (tarefa 5, lidas pela tarefa 6):
- `PostSummary`, `CalendarItem` e `PostDetail` ganham `native: boolean`; a web também aceita `origin === 'NATIVE'`.
- Os destinos de `PostSummary` e `CalendarItem` de um post nativo trazem `permalink` (texto ou nulo), para o link "Ver na rede" no calendário e na lista sem abrir o post. `PostDetail` já tem `permalink` em cada destino. Sem o campo, a web mostra só o selo.
- O corpo de `POST /api/v1/agency/history-imports` é o mesmo `StartHistoryImportBody`; a web envia `{ months: 12 }`.

### 4.3 Dados (migration `…_historico`, com `data-model.md` no mesmo commit)

- Enum `history_import_status` (`QUEUED`, `RUNNING`, `DONE`, `PARTIAL`, `FAILED`, `CANCELED`). O enum `metric_stage` ganha `IMPORT` (`ALTER TYPE metric_stage ADD VALUE 'IMPORT'`). A origem `NATIVE` é só do shared, porque a origem não é gravada (ADR-028).
- **`history_imports`**, classe Tenant (`ENABLE` + `FORCE`):

  | Coluna | Tipo e regra |
  | --- | --- |
  | `id` | uuid, PK |
  | `location_id` | uuid |
  | `account_id` | FK composta (`account_id`, `location_id`) → `social_accounts`, `ON DELETE CASCADE` |
  | `status` | `history_import_status` |
  | `since` | date |
  | `auto` | boolean |
  | `cursor` | text nulo (cursor da rede, não é segredo) |
  | `posts_found`, `posts_imported`, `posts_skipped`, `days_imported` | int ≥ 0 (CHECK) |
  | `attempts` | int, 0 a 5 |
  | `failure_message` | text nulo (pt-BR, do shared) |
  | `requested_by` | uuid FK → `users` |
  | `created_at`, `started_at`, `finished_at`, `updated_at` | timestamptz |

  Índices:
  - único parcial (`account_id`) onde `status IN ('QUEUED','RUNNING')`, que garante HIS-01.4;
  - (`location_id`, `created_at desc`);
  - (`account_id`), para a FK em cascata.
- **`posts`** ganha `native boolean not null default false`, com CHECK: post nativo não tem `series_id`, `queue_id`, `import_id` nem `is_series_template`.
- **`post_targets`** ganha um índice único parcial (`account_id`, `external_id`) onde `external_id IS NOT NULL`. Ele garante HIS-02.2 e HIS-NF2. Antes de criar o índice, a migration confere se já existem duplicados e falha com uma mensagem clara se houver. Ela não apaga nada.
- **`assets`** ganha `imported boolean not null default false`. As listas de Mídia, o `listar_midia` e a escolha de mídia no composer filtram `imported = false`.
- **`metric_syncs`** ganha `native_seen_at timestamptz` nulo: o `published_at` do post nativo mais recente conhecido (HIS-04.1).
- **Roles:**
  - `crm_app` com DML em `history_imports` e nas colunas novas;
  - `crm_system` lê só `history_imports` (`id`, `location_id`, `status`, `updated_at`), para que o scheduler reenfileire importações `RUNNING` paradas há mais de 15 min (HIS-NF2).

### 4.4 Consultas e telas afetadas

- `metrics.service.ts`, `metrics-csv.ts`, PDF, `best-times.service.ts`, metas e visão da agência: a CTE base já filtra destinos `PUBLISHED`; os nativos entram sem mudança. A origem `NATIVE` é deduzida de `posts.native` na expressão de origem da spec 12.
- **Calendário e lista:** os nativos entram por `coalesce(scheduled_at, planned_at)`, porque `run_at` = `published_at`. Ganham o selo e o filtro de origem.
- **Pontos de escrita que chamam `assertNotNative`** (em `posts.errors.ts`):
  - o `lockPost` do `PostsService`, por onde passam editar (e o `updateWithin` da fila), agendar, reagendar, mover, publicar agora, cancelar, nova tentativa, decidir vencido, adiar e o `cancelAndRemove`;
  - a ação em massa (adiar, cancelar e apagar), que devolve `POST_NATIVE_READ_ONLY` por item; definir categoria e adicionar tags seguem permitidos;
  - a aprovação (`lockForApproval`: enviar, aprovar, pedir ajustes, enviar ao cliente e as decisões do cliente);
  - "Reaproveitar na fila" (`QueuesService.addItem`);
  - `McpToolsService` (`editar_post`, `apagar_post`), antes da conferência de status.
  Os rótulos (categoria e tags) não passam por ele. "Duplicar" não existe no servidor: a web abre um post novo pelo `POST /posts`, que nunca é nativo e recusa a capa importada (`ASSET_NOT_FOUND`).
- **"Remover do CRM"** é o `DELETE` do post: no nativo, só `deleted_at` (auditoria com `native: true`) e a capa importada liberada (sai de `post_media` e volta a `PENDING`; a limpeza diária dos uploads, FND-09.5, apaga a linha e o objeto), sem preparo a descartar nem chamada à rede. Exige `POSTS_PUBLISH`, como apagar qualquer post publicado. Na ação em massa, apagar um nativo é recusado (HIS-02.7).
- **Capas importadas:** a lista de Mídia (e com ela o `listar_midia`) filtra `imported = false`; `assertAssetsReady` do composer (criar e editar, inclusive pela fila, CSV e MCP) trata a capa importada como inexistente (404 `ASSET_NOT_FOUND`); apagar a capa de um nativo ainda no CRM responde `ASSET_IN_USE`.

### 4.5 Web

- **Contas:**
  - botão "Importar histórico" por conta, com um diálogo de período (padrão 12 meses) e o texto "Os posts entram como somente leitura; as métricas são as de hoje";
  - "Importar todas";
  - linha de andamento por conta, com contadores, situação e "Cancelar".
- **Agência → Sub-contas:** "Importar histórico de todas as sub-contas", com confirmação e o resumo `iniciadas` e `puladas`.
- **Estatísticas:** origem "Publicado na rede" nos filtros e no "Desempenho por"; marco "Na importação" na tabela; nota "Inclui posts publicados fora da plataforma (importados)" quando há nativos no período.
- **Calendário, lista e composer:** selo, link para a rede e modo leitura; "Remover do CRM" com o texto de HIS-02.8.

### 4.6 Testes

- **Adapters** com respostas gravadas das quatro redes:
  - paginação e mapa de formato;
  - capa ausente;
  - mídia anterior à conta profissional;
  - reconstrução dos inscritos no YouTube.
- **Integração (Testcontainers, adapter falso):**
  - importação completa com várias páginas;
  - importar duas vezes sem duplicar;
  - post publicado pelo sistema ignorado;
  - removido do CRM não volta;
  - cancelar no meio;
  - retomar depois de matar o job;
  - `PARTIAL` por permissão;
  - escada normal para post com menos de 7 dias;
  - KPIs = tabela = "Desempenho por" com nativos e não nativos misturados;
  - detecção diária com limite de 50;
  - 409 `POST_NATIVE_READ_ONLY` em cada ponto de escrita, inclusive no MCP.
- **Isolamento:** A não importa, não lê e não cancela na B (404). As rotas entram em `test/routes.ts`, e o `rls-coverage` cobre `history_imports`.
- **Web:** diálogo, andamento com consulta periódica, selo e modo leitura.
- **E2E (Playwright):** importar com o adapter falso e ver os posts no calendário e nas Estatísticas.

## 5. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(historico): <resumo> [IDs]`. A **onda 1** roda em paralelo; a **onda 2**, em paralelo depois da 1; a **onda 3** fecha. Os contratos de 4.2 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1 (em paralelo)
- [x] 1. **Shared:** tipos, schemas, constantes, origem `NATIVE`, marco `IMPORT`, permissão, limite, códigos e mensagens (4.2). _HIS-01.7, HIS-02.6, HIS-03.3, HIS-05.4_
- [x] 2. **Dados:** migration `…_historico` (4.3) com RLS, CHECKs, índice único verificado, grants; `data-model.md`; ADR-031. _HIS-02.2, HIS-05.2, HIS-05.3, HIS-NF2_
- [x] 3. **Adapters:** `listNativePosts` e `accountHistory` nas quatro redes e no falso, com testes de resposta gravada (seção 2). _HIS-02.1, HIS-03.1, HIS-03.4, HIS-03.5_

### Onda 2 (em paralelo, depois da 1)
- [x] 4. **Importação no servidor:**
  - rotas (4.2) e serviço;
  - jobs `history-page` e `history-account-days`;
  - capa no storage;
  - deduplicação;
  - métricas pela coleta existente;
  - importação automática ao conectar;
  - retomada pelo scheduler;
  - prioridade baixa na fila;
  - a detecção diária (HIS-04) na coleta diária, porque reaproveita a criação do post nativo.
  _HIS-01.1–01.7, HIS-02.1–02.5, HIS-03.1–03.5, HIS-04.1–04.3, HIS-05.1–05.6, HIS-NF1, HIS-NF2_
- [x] 5. **Somente leitura e consultas:**
  - `assertNotNative` em todos os pontos de escrita, inclusive no MCP e na fila;
  - "Remover do CRM";
  - origem `NATIVE` nas consultas, no CSV e no PDF;
  - `native` nas respostas de post, calendário e métricas;
  - capas fora da Mídia e recusadas em post novo.
  A detecção diária (HIS-04) foi para a tarefa 4, junto da coleta diária.
  _HIS-02.5–02.9, HIS-03.6, HIS-03.7_
- [x] 6. **Web:**
  - Contas (diálogo, andamento, "Importar todas");
  - Agência → Sub-contas;
  - selo e modo leitura no calendário, na lista e no composer;
  - origem e marco nas Estatísticas.
  _HIS-01.1, HIS-01.2, HIS-01.5, HIS-01.6, HIS-02.8, HIS-02.9, HIS-03.3_

### Onda 3
- [x] 7. **Fechamento:**
  - E2E;
  - suíte de isolamento;
  - medição HIS-NF1 e HIS-NF3 com o adapter falso;
  - roteiro `docs/testes/historico-sandbox.md` com contas de teste das quatro redes;
  - deploy;
  - importação real da Vila Gastro, conferindo com o perfil (20 posts);
  - verificação completa e status "Implementado".
  _todos_

## 6. Decisões para o dono aprovar

1. **Período:** escolha de 3, 6, 12 ou 24 meses de posts, com padrão de 12. A série diária da conta volta só 90 dias, porque o painel já mostra no máximo 93 e o Instagram pede uma chamada por dia para as visualizações.
2. **Importação automática ao conectar** (12 meses) e **detecção diária de novos posts nativos**. Sem a detecção, o painel volta a ficar incompleto depois da primeira importação, que é o problema de hoje.
3. **Métricas de posts antigos congeladas no dia da importação**, com o marco "Na importação". Posts com menos de 7 dias seguem a escada normal. Atualizar posts antigos todo dia multiplicaria as chamadas às redes sem mudar quase nada nos números.
4. **Seguidores do passado só no YouTube**, que dá ganhos e perdas por dia. Instagram, Facebook e TikTok não informam o total por dia no passado, e o sistema não inventa esse número: a série de seguidores começa na conexão.
5. **Só a capa** é baixada para o storage, até 2 MB e fora da Mídia, nunca linkada do CDN da rede (ADR-006). Vídeos e imagens em tamanho cheio ficam na rede.
6. **Somente leitura no CRM:** os posts nativos aparecem no calendário e nas Estatísticas e aceitam categoria e tags, mas não são editados, reagendados nem aprovados. "Remover do CRM" só os esconde e nunca apaga da rede.
7. **Modelo de dados:** o post nativo é um post comum com a marca `native` (ADR-031), e não uma tabela separada. Assim todas as estatísticas, o PDF, o melhor horário e as metas passam a incluí-lo sem consultas novas.

## Changelog

| Data | Mudança |
| --- | --- |
| 22/12/2026 | Versão inicial em modo entrega (importação do histórico das quatro redes, detecção diária de novos posts nativos, posts nativos somente leitura). |
| 22/12/2026 | Aprovada pelo dono, com as sete decisões da seção 6. |
| 22/12/2026 | Tarefa 1: shared em `history.ts` e `schemas/history.ts`; `IMPORT` fica fora da escada de coleta (`METRIC_LADDER_STAGES`), e `dueMetricStage` ganha `collectedAt` para seguir a escada depois da importação (HIS-03.2); `NATIVE` vem primeiro em `postOriginOf`; motivos de `PARTIAL`/`FAILED` em `HISTORY_IMPORT_FAILURE_MESSAGES`. |
| 22/12/2026 | Tarefa 3 (adapters): `listNativePosts` e `accountHistory` nas quatro redes e no falso. Ajustes da seção 2: Instagram pede alcance e visualizações na mesma chamada diária da coleta (`total_value`, uma por dia; a janela de 30 dias só do alcance seria uma chamada a mais), pula stories e anúncios, e o `postMetrics` trata a mídia anterior à conta profissional (`#100/2108006` ⚠) devolvendo só curtidas e comentários; Facebook pede também `attachments{type}` (o `media_type` às vezes falta), mapeia `video_autoplay` e `link`, e não usa o parâmetro `since` da Meta (a paginação viraria por tempo, sem cursor); YouTube pede `status` no `videos.list` e importa só vídeos públicos (sem futuras e ao vivo), a legenda junta título e descrição, e o saldo de inscritos vai até hoje (dia sem linha na Analytics conta saldo zero). Erros: permissão negada na lista ou na Analytics do YouTube vira `InsightsPermissionError` (a importação fica `PARTIAL`); relatório indisponível do YouTube devolve histórico vazio; TikTok devolve histórico vazio sem chamar a rede. `limit` vale para o total devolvido e o tamanho de cada página pedida é o que falta para ele. |
| 22/12/2026 | Tarefa 2: migration `20261225000000_historico`, `data-model.md` e ADR-031. Além do que a seção 4.3 fixava: índice (`account_id`) em `history_imports` para a FK em cascata e padrões das colunas (`QUEUED`, `false`, 0). Com `IMPORT` no enum do Prisma, o `seed-demo.ts` passa a usar só os marcos da escada. |
| 22/12/2026 | Tarefa 5: `assertNotNative` em `posts.errors.ts`, chamado no `lockPost` do `PostsService` (toda escrita de conteúdo e agenda), na aprovação, no "Reaproveitar na fila" e no `editar_post`/`apagar_post` do MCP; a ação em massa devolve `POST_NATIVE_READ_ONLY` por item (novo em `BULK_FAILURE_CODES`), inclusive em apagar; "Remover do CRM" só grava `deleted_at`, sem preparo nem rede; origem `NATIVE` por `posts.native` em `postOriginSql`, `originOf` e no filtro do Prisma; `native` nas respostas de post, calendário e métricas e `permalink` nos destinos de `PostSummary` e `CalendarItem` (de todos os posts; opcionais no tipo para os dados de teste da web); coluna Origem nos top posts do PDF; capas importadas fora da Mídia e do `listar_midia`, 404 `ASSET_NOT_FOUND` em post novo e `ASSET_IN_USE` ao apagar. A detecção diária (HIS-04) passou para a tarefa 4. |
| 22/12/2026 | Tarefa 6: telas em `apps/web`. Contas: "Importar histórico" por conta (diálogo de 3, 6, 12 ou 24 meses, padrão 12, com o aviso de somente leitura), desabilitado com o motivo em `NEEDS_REAUTH`/`DISCONNECTED`, "Importar todas", linha de andamento com contadores, dias, início, fim e motivo, consulta a cada 5 s só com importação na fila ou rodando, e "Cancelar"; 409 e 429 em toast pt-BR. Agência → Sub-contas: "Importar histórico de todas as sub-contas" (OWNER/ADMIN) com confirmação e resumo. Estatísticas: "Na importação" com o dia e a dica, nota dos posts importados quando a página traz algum nativo, sem "Reaproveitar na fila" nos nativos. Calendário, lista e composer: selo "Publicado na rede", link "Ver na rede" (prévia do card, lista e composer), card nativo não arrasta, caixa de seleção em massa desabilitada (e fora de "Selecionar página"), composer em modo leitura sem aprovação nem "Reaproveitar na fila", categoria e tags editáveis, "Remover do CRM" com o texto de HIS-02.8. Seção 4.2: `native` e o `permalink` dos destinos nas respostas de posts. |
| 22/12/2026 | Tarefa 4: módulo `history` (rotas da 4.2, `HistoryRunner` no worker) e a detecção diária (HIS-04), que saiu da tarefa 5 porque reaproveita a criação do post nativo. Detalhes além da seção 4: o job leva só `{agencyId, locationId, importId}` (o cursor fica em `history_imports`, e a fase "páginas acabaram" é a marca `crm:pages-done` no cursor), então os dois nomes de job caem no mesmo passo e a retomada só precisa das colunas que o `crm_system` lê; prioridade 10 no BullMQ (a coleta, sem prioridade, passa na frente); páginas de 25 posts; espera entre tentativas de 1, 2, 4 e 8 min (abaixo dos 15 min da retomada); a retomada roda na varredura das métricas (`metrics-sweep`), com `jobId` derivado do `updated_at`; Instagram e Facebook pedem `postMetrics` mesmo com as contagens da lista (seção 2), que ficam só como reserva sem permissão de métricas; post importado com menos de 7 dias ganha `next_attempt_at` no próximo marco da escada, e a coleta passa `collected_at` a `dueMetricStage`; "Importar todas as sub-contas" usa a permissão `LOCATIONS_MANAGE` (OWNER e ADMIN); a importação automática não ganha linha de auditoria própria (a conexão já tem); ações de auditoria `history_import.started` e `history_import.canceled` (com o rótulo no `audit-page` do web). |
| 22/12/2026 | Tarefa 7 (parte técnica): E2E `e2e/tests/history.spec.ts` (sub-conta "E2E Histórico", MANAGER `e2e-historico@e2e.local`, Instagram com grant e token falso): importar 12 meses em Contas até "Concluída" com 5 encontrados, 4 importados e 1 ignorado (o post já publicado pelo CRM), selo no calendário, composer em modo leitura e origem e "Na importação" nas Estatísticas. Como o E2E só sobe a api e o adapter falso guarda os nativos em memória por processo, o teste sobe o worker do build por `e2e/fixtures/history-worker.ts`, que põe os nativos do db-setup no Instagram falso (documentado em `docs/testes/e2e.md`). Medições com o adapter falso em `test/integration/history-performance.int-spec.ts`: HIS-NF1, 1.000 posts em 24 meses em 19,3 s de trabalho do worker, 41 jobs (40 páginas e o histórico diário), 40 listas + 1.000 métricas + 1 histórico, prioridade abaixo da coleta e fila fora das de publicação (o tempo real é ditado pelo limitador de saída, que conta jobs, ≈ 25 chamadas à rede por job); HIS-NF3, Mês com 2.000 posts nativos com p95 de 242 ms. Correções: o composer do post nativo sem capa mostrava "1 problema para corrigir" (a validação de envio do Instagram pedia mídia), agora sem validação no modo leitura; no E2E, o OWNER que entrava em dois arquivos com menos de 30 s de distância caía em "Código inválido ou já usado" (`freshOwnerCode` espera o próximo passo TOTP). Roteiro `docs/testes/historico-sandbox.md` com as quatro redes e o ⚠ do subcódigo `2108006`. Deploy, importação real da Vila Gastro e status "Implementado" ficam pendentes. |
| 22/12/2026 | Revisão de código: fila própria `history` no worker (concorrência 1, limitador `HISTORY_QUEUE_RATE`, padrão 12 jobs/min), sem prioridade na `metrics`; páginas de 5 posts e histórico diário em 9 janelas de 10 dias contadas do dia de início da importação, para cada job ter poucas chamadas (HIS-05.5); a detecção diária (HIS-04) virou jobs `history-detect` de uma página cada, que a coleta diária só enfileira, e o mais recente conhecido (`native_seen_at`) só avança quando a lista acaba: com mais de 50 novos, o dia seguinte recomeça do mesmo ponto e a deduplicação pula os já importados; `native_seen_at` nasce por `INSERT … ON CONFLICT DO NOTHING` e nunca recua, gravado na mesma transação do cursor da página, antes de enfileirar o passo seguinte; a retomada (HIS-NF2) usa o mesmo `jobId` do passo (`history-{importId}-{updated_at}`) e não recoloca a importação cujo passo ainda está na fila, só a que perdeu o job ou terminou sem avançar. |
| 22/12/2026 | Revisão de código: vídeo do Facebook publicado pelo sistema não volta como nativo (HIS-02.2, HIS-04.3). O publisher grava o id do vídeo devolvido pelo `POST /{page}/videos`, e a lista `published_posts` traz o id do post da Página; a lista passa a pedir `attachments{media_type,type,target{id}}` e o `NativePost` ganha `aliasIds` (o `target.id` do anexo, quando difere do id do post); a deduplicação confere o `external_id` e todos os ids alternativos. O publisher não muda (não há como testar a troca do id contra a rede). |
| 22/12/2026 | Revisão de código: destino do sistema ainda sem id definitivo não vira nativo (HIS-02.2, HIS-04.3). A importação e a detecção deixam para depois os posts da rede publicados a partir do envio mais antigo (`send_started_at`, com 5 min de folga de relógio) dos destinos da conta em `PUBLISHING` ou de TikTok `PUBLISHED` nos últimos 7 dias com o `publish_id` ainda no lugar do id do vídeo (id que não é só dígitos; vídeo privado não conta, porque nunca ganha id público); eles não entram em encontrados e o mais recente conhecido não passa deles, então a próxima detecção os pega já resolvidos. Na coleta, ao trocar o `publish_id` pelo id do vídeo, um destino de post nativo com o mesmo id (importado antes desta correção) sai do CRM na mesma transação: post com `deleted_at`, `external_id` liberado (nulo), coleta encerrada e capa liberada; sem isso o índice único recusava a troca e a coleta falhava 5 vezes. A publicação e a verificação não precisam do mesmo: com o adiamento, nenhum nativo nasce com o id de um envio em andamento. |
| 22/12/2026 | Revisão de código: "Cancelar" usa o limite `posts_write` em vez de `history_import` (HIS-01.6, HIS-05.4): com a mesma chave de iniciar, quem já tinha começado 10 importações na hora não conseguia cancelar nenhuma. |
| 22/12/2026 | Revisão de código: a capa importada não fica órfã depois de "Remover do CRM" (HIS-02.4, HIS-02.8). Escolha: liberar no próprio remover, na mesma transação (a ligação em `post_media` sai e o asset `imported` volta a `PENDING`), e deixar a limpeza diária dos uploads não confirmados (FND-09.5) apagar a linha e o objeto, com as novas tentativas da fila `media`. Assim nenhuma dependência nova entra no `PostsService`, e o `crm_system` não precisa ler `posts.deleted_at`. O mesmo vale para o nativo que sai na resolução do `publish_id` do TikTok. Mídia enviada por alguém nunca é tocada. |
| 22/12/2026 | Revisão de código: contadores depois de cancelar e reimportar (HIS-01.5, HIS-01.6). A página de uma importação cancelada no meio continuava criando posts, que a reimportação seguinte via como criados por ela mesma (regra `OWN`) e não contava nem como importados nem como ignorados. Agora cada post só entra se a importação ainda está `RUNNING` (incremento condicional de `posts_imported` na transação que cria o post; sem ele, a transação é desfeita e a página para): cancelar para já no post seguinte, e encontrados = importados + ignorados. |
| 22/12/2026 | Revisão de código, junto com o fechamento técnico: o teste de desempenho (HIS-NF1) passa a conferir a fila própria `history` (fora da `metrics` e das filas de publicação, sem prioridade), as páginas de 5 posts e as 9 janelas do histórico diário; o worker do E2E já consome a fila nova (o `createWorker` registra o `HistoryProcessor`). O `db-setup` do E2E cifra de novo o token do grant do Instagram do histórico a cada execução: um grant que sobrou no banco de dev cifrado com outra chave fazia a importação falhar ao decifrar. |
| 23/12/2026 | Tarefa 7 fechada: deploy de `16f679f` em produção e importação real conferida pelo dono ("Deu certo, funcionou"). Status Implementado. |
