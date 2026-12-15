# 06 — Loop inteligente (modo entrega) · Spec

> Status: **Implementado** (15/12/2026; aprovado em 14/12/2026, modo entrega) · Prefixo: `LOP` · Depende de: 02 (Motor), 03 (Composer e calendário), 04 (Métricas) · Marco: M7 (primeira entrega)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez. O escopo foi escolhido pelo dono em 14/12/2026: melhor horário, recorrência e importação CSV. A fila evergreen fica para uma spec própria.

## 1. Contexto e escopo

Atende o **O5 (loop inteligente)**: as métricas alimentam o "melhor horário", e o trabalho repetitivo da agência (posts fixos da semana, um mês de pauta numa planilha) sai do clique a clique. Cobre a parte de recorrência da definição de pronto do MVP ("agenda um mês de conteúdo pelo calendário, incluindo recorrências").

Referência: seções 10.1.2 (G3: recorrência com dias específicos), 10.1.4 (itens 7 e 9: materialização e fuso), 10.1.5 (melhor horário) e 10.1.7 (CSV) de `docs/reference/spec-gestao-marketing-crm.md`.

**Entra:**
- **Melhor horário:** grade 7 dias × 24 horas por conta, calculada com os posts publicados dos últimos 90 dias e suas métricas (spec 04). No modal de agendar, os 3 melhores horários livres dos próximos 7 dias, com a base ("baseado em N posts dos últimos 90 dias" ou "padrão da rede").
- **Recorrência:** repetir um post em dias da semana escolhidos, no horário do agendamento, até uma data (ou sem fim). As ocorrências das próximas 8 semanas existem como posts de verdade (aparecem no calendário, saem pelo motor). Editar "só esta" ou "esta e as próximas"; encerrar a repetição.
- **Importação CSV:** arquivo com data, hora, contas, legenda, primeiro comentário e formato → validação linha a linha → revisão → cria rascunhos com dia e hora planejados (ou agenda os que já estão prontos). Lista das importações e "desfazer importação".

**Fora desta entrega:**
- Fila evergreen (categorias, slots, reciclagem) e categorias/tags.
- Recorrência mensal ("N-ésimo dia do mês"), vários horários por dia, exceções (pular feriados).
- Melhor horário separado por formato, benchmark do nicho (agregado entre sub-contas), heatmap na página Estatísticas.
- Mídia por URL no CSV (anexada depois no composer: baixar URL de terceiros abre risco de SSRF e não cabe no prazo), colunas `tags`, `categoria`, `link` e ajustes por rede no CSV, edição da grade na tela de revisão (corrige-se na planilha e reenvia).
- Origem do post como dimensão das estatísticas (CSV, recorrente) — fica para a spec 07.

## 2. Requisitos (EARS)

### LOP-01 — Melhor horário
- LOP-01.1 — O sistema DEVE calcular, para cada conta, uma nota de cada célula dia da semana × hora (no fuso da sub-conta) a partir dos destinos publicados pelo sistema nos últimos 90 dias que tenham alcance coletado: taxa de engajamento = (curtidas + comentários + compartilhamentos + salvamentos) ÷ alcance, com peso maior para os posts recentes (meia-vida de 30 dias) e suavização com as horas vizinhas.
- LOP-01.2 — SE a conta tiver menos de 20 posts com alcance na janela (ou a rede ainda não tiver coleta de métricas), ENTÃO o sistema DEVE usar o padrão fixo da rede e informar "padrão da rede".
- LOP-01.3 — QUANDO o usuário abrir o modal de agendar com uma ou mais contas, o sistema DEVE sugerir até 3 horários dos próximos 7 dias (a partir de 15 min depois de agora), em horas cheias, com as maiores notas somadas das contas escolhidas, sem nenhuma hora em que uma dessas contas já tenha post agendado ou publicado, e no máximo um por dia.
- LOP-01.4 — O sistema DEVE mostrar a base da sugestão: "Baseado em N posts dos últimos 90 dias" (com N somado das contas com histórico) e "padrão da rede" para as contas sem histórico.
- LOP-01.5 — QUANDO o usuário escolher uma sugestão, o sistema DEVE preencher a data e a hora do modal, sem agendar sozinho.

### LOP-02 — Criar uma recorrência
- LOP-02.1 — QUANDO o usuário agendar um post com "Repetir" ligado, escolhendo dias da semana (ao menos um, incluindo o dia do primeiro horário) e opcionalmente uma data final, o sistema DEVE agendar o post no horário escolhido e criar a série, com o mesmo horário local nos dias escolhidos.
- LOP-02.2 — O sistema DEVE criar as ocorrências da série até 8 semanas à frente e, todo dia, estender esse horizonte, sem criar a mesma ocorrência duas vezes e sem passar da data final.
- LOP-02.3 — O sistema DEVE calcular cada ocorrência no fuso da sub-conta: 09:00 continua 09:00 local mesmo se o deslocamento UTC mudar.
- LOP-02.4 — SE uma ocorrência não puder ser agendada (conta precisando reconectar, regra da rede, limite diário), ENTÃO o sistema DEVE criá-la como rascunho com o dia e a hora planejados, para aparecer no calendário e ser corrigida.
- LOP-02.5 — SE o pedido tiver "Repetir" com "publicar agora", data final antes do primeiro horário, data final a mais de 365 dias, ou o post já fizer parte de uma série, ENTÃO o sistema DEVE recusar (`VALIDATION_ERROR` ou `POST_ALREADY_IN_SERIES`).
- LOP-02.6 — O calendário e a lista DEVEM marcar os posts de uma série com um ícone de repetição.

### LOP-03 — Editar e encerrar uma série
- LOP-03.1 — QUANDO o usuário salvar uma ocorrência e escolher "Só esta", o sistema DEVE mudar apenas essa ocorrência.
- LOP-03.2 — QUANDO o usuário salvar uma ocorrência e escolher "Esta e as próximas", o sistema DEVE passar o conteúdo dela (legenda, primeiro comentário, mídia, contas, formatos e opções) às ocorrências seguintes ainda não enviadas e às que forem criadas depois; ocorrências seguintes editadas sozinhas antes também recebem o novo conteúdo.
- LOP-03.3 — QUANDO o usuário encerrar a série a partir de uma ocorrência, o sistema DEVE apagar as ocorrências seguintes ainda não enviadas e não criar outras; a ocorrência escolhida e as anteriores ficam.
- LOP-03.4 — Ocorrências já enviadas (em envio, publicadas, com falha) NÃO DEVEM ser mudadas nem apagadas por 03.2 e 03.3.
- LOP-03.5 — Apagar ou cancelar uma ocorrência sozinha NÃO DEVE afetar as outras, e a ocorrência apagada não volta.

### LOP-04 — Importar CSV
- LOP-04.1 — O sistema DEVE aceitar um arquivo CSV de até 1 MB e 500 linhas de dados, separado por `;` ou `,` (detectado pela linha de cabeçalho), em UTF-8 ou Windows-1252 (exportação do Excel em pt-BR), com as colunas `data` (DD/MM/AAAA), `hora` (HH:MM), `contas`, `legenda`, `primeiro_comentario` (opcional) e `formato` (opcional), sem diferenciar maiúsculas nem acentos no cabeçalho.
- LOP-04.2 — QUANDO o arquivo for escolhido, o sistema DEVE mostrar cada linha com o resultado da validação: data e hora válidas e no futuro (no fuso da sub-conta), ao menos uma conta encontrada pelo nome ou pelo @usuário entre as contas conectadas da sub-conta (várias separadas por `|`), formato permitido para cada rede, legenda e comentário dentro dos limites; erro em pt-BR por campo.
- LOP-04.3 — SE uma coluna obrigatória faltar, o arquivo passar dos limites ou não puder ser lido, ENTÃO o sistema DEVE recusar o arquivo inteiro com a mensagem do problema, sem mostrar linhas.
- LOP-04.4 — QUANDO o usuário confirmar, o sistema DEVE criar um post por linha válida (as inválidas ficam de fora, contadas no resumo): no modo "Rascunhos" (padrão) como rascunhos com dia e hora planejados; no modo "Agendar os prontos" agendando as linhas que passam nas regras das redes e deixando as outras como rascunho.
- LOP-04.5 — O sistema DEVE registrar cada importação (arquivo, quem, quando, linhas, posts criados e agendados) e listar as 20 mais recentes.
- LOP-04.6 — QUANDO o usuário desfizer uma importação, o sistema DEVE apagar os posts dela que ainda não foram enviados e informar quantos ficaram por já terem saído.
- LOP-04.7 — Uma linha de cabeçalho de exemplo DEVE poder ser baixada na tela ("Baixar modelo").

### LOP-05 — Acesso, isolamento e limites
- LOP-05.1 — Ver sugestões de horário exige `POSTS_VIEW`; criar, editar e encerrar série e importar no modo "Agendar os prontos" exigem `POSTS_PUBLISH`; importar como rascunhos e desfazer importação exigem `POSTS_EDIT`; falta de permissão responde 403 `FORBIDDEN`.
- LOP-05.2 — Série, importação ou conta de outra sub-conta DEVE responder 404, e as rotas novas entram na suíte de isolamento.
- LOP-05.3 — Toda rota nova DEVE ter limite nomeado, com 429 `RATE_LIMITED` e `Retry-After`.

### Não funcionais
- LOP-NF1 — A sugestão de horários DEVE responder em p95 ≤ 300 ms com 3 contas e 1.000 destinos publicados na janela.
- LOP-NF2 — Criar uma série com 7 dias por semana (56 ocorrências) e importar 500 linhas DEVEM terminar em ≤ 10 s cada.
- LOP-NF3 — A extensão diária das séries NÃO DEVE criar ocorrência duplicada com o scheduler, o worker ou a api rodando ao mesmo tempo (unicidade no banco).

## 3. Design

### 3.1 Visão geral

```
Melhor horário   web (modal) ─ GET best-times ─► api: lê destinos publicados + post_metrics (RLS)
                                                  └─► shared: bestTimeGrid() + pickBestSlots() (funções puras)
Recorrência      web ─ POST posts/:id/schedule {at, repeat} ─► api: agenda, cria modelo oculto + série,
                                                                materializa 8 semanas (síncrono)
                 scheduler (crm_system, a cada hora) ─► fila series: materialize {locationId, seriesId}
                 worker (RLS) ─► SeriesService.materialize(): ocorrências que faltam, uma transação por post
CSV              web: lê o arquivo, parseCsv() do shared ─ POST imports/preview {rows} ─► api valida
                 web ─ POST imports {fileName, mode, rows} ─► api: revalida, cria posts com import_id
```

Sem dependências novas: o parser de CSV e o cálculo das ocorrências são funções pequenas no `packages/shared`, testadas lá (ADR-024).

### 3.2 Dados (entram no `data-model.md` na tarefa 2, depois da aprovação)

Enum novo: `post_import_mode` (`DRAFTS`, `SCHEDULE_READY`).

**`post_series` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| template_post_id | uuid | FK composta (`template_post_id`, `location_id`) → posts; único. O post-modelo oculto (3.4) |
| weekdays | smallint[] | ISO 1 (seg) a 7 (dom), sem repetição, 1 a 7 itens (CHECK) |
| minute_of_day | smallint | 0 a 1439 (CHECK): o horário local |
| starts_on | date | Dia local do primeiro horário |
| until_on | date nulo | Último dia local; nulo = sem fim |
| materialized_until | date | Último dia local já materializado |
| ended_at | timestamptz nulo | Série encerrada |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | Índice parcial `materialized_until` onde `ended_at IS NULL` |

**`post_imports` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| file_name | text | Sanitizado, ≤ 200 |
| mode | `post_import_mode` | |
| row_count, created_count, scheduled_count | int | CHECK ≥ 0 |
| created_by | uuid FK → users | |
| undone_at | timestamptz nulo | |
| created_at | timestamptz | Índice (`location_id`, `created_at desc`) |

**`posts` — colunas novas**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| series_id | uuid nulo | FK composta (`series_id`, `location_id`) → post_series, `ON DELETE SET NULL (series_id)` |
| series_occurrence | timestamptz nulo | Instante previsto da ocorrência; único (`series_id`, `series_occurrence`) parcial onde `deleted_at IS NULL AND NOT is_series_template` |
| is_series_template | boolean | Padrão `false`; o modelo oculto nunca aparece em listas, calendário, busca, conflitos, ações em massa nem estatísticas, e seus destinos ficam sempre `DRAFT` |
| import_id | uuid nulo | FK composta (`import_id`, `location_id`) → post_imports; índice (`import_id`) |

Roles: `crm_app` com DML nas duas tabelas novas; `crm_system` lê só `post_series` (`id`, `location_id`, `materialized_until`, `until_on`, `ended_at`).

### 3.3 Melhor horário

- **Shared (`packages/shared/src/best-time.ts`):**
  - `bestTimeGrid(samples, now)`: `samples` = `{ weekday (1–7), hour (0–23), rate, publishedAt }[]` já no fuso da sub-conta. Peso `0.5 ^ (idadeEmDias / 30)`; média ponderada por célula; suavização circular na semana `0.25·(h−1) + 0.5·h + 0.25·(h+1)` (domingo 23h vizinho de segunda 0h); célula sem dado vale 0. Devolve `number[7][24]`.
  - `DEFAULT_BEST_TIMES: Record<SocialPlatform, number[7][24]>`: padrão interno (não é benchmark): Instagram 12h, 18h–20h nos dias úteis e 10h–11h, 19h no fim de semana; Facebook 9h, 12h, 15h nos dias úteis e 10h no fim de semana; TikTok 18h–21h todos os dias; YouTube 17h–20h todos os dias. Notas de 1 nas horas citadas e 0,5 nas vizinhas.
  - `pickBestSlots(grids, busyHours, from, timeZone, count = 3)`: soma as grades normalizadas (cada uma dividida pelo seu máximo), percorre as horas cheias de `from` a `from + 7 dias`, tira as ocupadas e as de nota 0, e escolhe as maiores, no máximo uma por dia local (desempate: a mais cedo).
- **API:** `GET /api/v1/locations/:locationId/best-times?accountIds=<uuid,…>` (1 a 25; `POSTS_VIEW`; limite `metrics_read`). O service lê, sob RLS, os destinos `PUBLISHED` das contas com `published_at ≥ now − 90 d` e `post_metrics.reach > 0`, monta as amostras no fuso da sub-conta, e as horas ocupadas = `run_at`/`published_at` de destinos não cancelados das contas nos próximos 7 dias (posts não apagados e que não sejam modelo).
  - Resposta `BestTimesResponse`: `{ slots: { at: string }[], accounts: { accountId, source: 'HISTORY' | 'DEFAULT', postCount }[] }`.
- **Web:** no `schedule-dialog.tsx`, abaixo de data e hora, a linha "Sugestões:" com até 3 chips ("ter, 17/12 · 18:00"), a base em texto pequeno e nada quando não há sugestão. A consulta usa as contas dos destinos do post.

### 3.4 Recorrência

- **Regra (`packages/shared/src/recurrence.ts`):** `RepeatRule = { weekdays: number[] (1–7, 1 a 7 itens, sem repetir), until: 'AAAA-MM-DD' | null }`. `occurrences(rule, startsOn, minuteOfDay, fromDate, toDate, timeZone)` devolve os instantes UTC dos dias locais em `[fromDate, toDate]` que caem nos `weekdays` e não passam de `until`, usando `fromZonedParts` (horário de verão: hora local inexistente avança como o `fromZonedParts` já faz).
- **Contrato:** `ScheduleInput` (e o `schedule` de `CreatePostBody`) ganha `repeat?: RepeatRule`. Recusas do zod (`VALIDATION_ERROR`): `repeat` com `now`; `until` inválida. No service: `until` < dia local de `at` ou > dia de `at` + 365, ou dia da semana de `at` fora de `weekdays` → `VALIDATION_ERROR` no campo `repeat`; post com `series_id` → 409 `POST_ALREADY_IN_SERIES`.
- **Criar (`SeriesService.create`, na mesma transação do agendamento):** agenda o post (fluxo atual); cria o post-modelo copiando legenda, comentário, mídia e destinos (todos `DRAFT`, `is_series_template = true`); cria `post_series` com `starts_on` = dia local de `at`, `minute_of_day` de `at`, `materialized_until` = `starts_on`; marca o post com `series_id` e `series_occurrence = at`. Depois do commit, materializa (abaixo) até `hoje + 56 dias`.
- **Materializar (`SeriesService.materialize(locationId, seriesId)`):** lê a série sem trava longa; se encerrada, sai. Para cada instante de `occurrences(… materialized_until + 1 … min(until, hoje + 56))` que ainda esteja no futuro e nunca tenha tido post: numa transação curta própria, com a série em `FOR SHARE` e conferindo que ela segue ativa e com o modelo na versão lida, cria o post copiando o modelo (`series_id`, `series_occurrence`, `planned_at`) e agenda no instante, na mesma transação; se o agendamento recusar com erro de domínio (conta inativa, regra da rede, limite), a transação desfaz e outra cria o rascunho (LOP-02.4); erro inesperado não deixa nada (a próxima rodada tenta de novo); conflito na unicidade = já existe, segue (LOP-NF3). Se a série mudou no meio (encerrada ou modelo trocado), a rodada para sem mexer no horizonte. No fim, grava `materialized_until` com `GREATEST` (nunca recua por corrida), só se a série segue ativa com o mesmo modelo. O autor dos posts é o `created_by` da série; a permissão foi conferida ao criar a série.
- **Extensão diária:** a cada ciclo, com marca horária no Redis (`scheduler:series-sweep:<hora>`), o scheduler lê com `crm_system` as séries não encerradas com `materialized_until < hoje(UTC) + 56` e `until_on` nulo ou maior, e enfileira `series:materialize` com `jobId` `series-<seriesId>-<materialized_until>` e `{ locationId, seriesId }`. O worker abre o contexto do tenant e chama `materialize`.
- **Editar "esta e as próximas":** `PUT /api/v1/locations/:locationId/series/:seriesId` `{ fromPostId }` (`POSTS_PUBLISH`, `posts_write`). Na transação: copia o conteúdo do post `fromPostId` (que precisa ser da série) para o modelo; apaga (lógico, pelo fluxo de `remove`, travando em ordem de id) as ocorrências com `series_occurrence` > a de `fromPostId` **e > agora** cujos destinos estejam todos em `DRAFT`, `SCHEDULED`, `ON_HOLD` ou `CANCELED`, **menos as com todos os destinos `CANCELED`** (canceladas sozinhas: ficam como estão, com o instante, e não são recriadas); as já vencidas (retidas por atraso, rascunhos do LOP-02.4) também ficam; volta `materialized_until` para o dia local de `fromPostId` (o único caso em que ele recua). Depois do commit, materializa. O web chama esta rota logo depois do `PATCH` do post quando o usuário escolhe "Esta e as próximas".
- **Encerrar:** `POST /api/v1/locations/:locationId/series/:seriesId/end` `{ fromPostId }`: `ended_at = now`, `until_on` = o maior entre `starts_on` e o dia local de `fromPostId` (com o fuso da sub-conta mudado, o dia pode cair antes do primeiro), apaga as ocorrências seguintes não enviadas (mesma regra acima: canceladas sozinhas e vencidas ficam). A mídia do post-modelo de série encerrada deixa de contar para `ASSET_IN_USE`; com a série ativa, conta. O post-modelo continua no banco, oculto e sem efeito; a limpeza dos modelos de séries encerradas fica para a spec da fila.
- **Exclusão do modelo:** `is_series_template = false` entra no `where` de `list`, `ids`, `calendar`, `conflicts`, busca, ações em massa, contagens do calendário, `best-times` e da varredura de métricas (por garantia; os destinos do modelo nunca saem de `DRAFT`). `GET /posts/:id` do modelo responde 404 `POST_NOT_FOUND`.
- **Resposta:** `PostSummary` e `PostDetail` ganham `seriesId: string | null`; `PostDetail` ganha `series: { weekdays, until, endedAt } | null`.
- **Web:** no `schedule-dialog.tsx`, a seção "Repetir" (desligada por padrão; desabilitada em "Publicar agora"): botões de seg a dom (o dia do horário escolhido vem marcado e não desmarca), "Até" com data opcional, e o resumo "Toda terça e quinta às 09:00, até 31/03/2027". No composer de uma ocorrência, salvar abre a escolha "Só esta" / "Esta e as próximas"; no menu do post, "Encerrar repetição a partir daqui" com confirmação. Cartão e linha da lista com o ícone `Repeat` (lucide) e `aria-label="Post recorrente"`.

### 3.5 Importação CSV

- **Shared (`packages/shared/src/csv.ts`):** `parseCsv(text)` (RFC 4180: aspas, aspas duplicadas, quebra de linha dentro de aspas, CRLF; delimitador `;` ou `,` pelo que aparece mais na primeira linha fora de aspas; tira o BOM) e `mapImportHeader(headers)` (normaliza minúsculas sem acentos, aceita os sinônimos `date/data`, `time/hora/horario`, `accounts/contas/conta`, `caption/legenda/texto`, `first_comment/primeiro_comentario/comentario`, `format/formato`). Formatos aceitos: `foto`, `carrossel`, `reel`, `texto`, `link`, `video` (→ `PostFormat`); vazio = padrão da rede (`FACEBOOK` TEXT, `INSTAGRAM` PHOTO, `TIKTOK` VIDEO, `YOUTUBE` VIDEO).
- **Leitura no web:** `file.arrayBuffer()` → `TextDecoder('utf-8', { fatal: true })`; se falhar, `TextDecoder('windows-1252')`. Limites (1 MB, 500 linhas, colunas obrigatórias) conferidos no web e de novo na api.
- **Contrato:** `ImportRow = { line: number, date, time, accounts, caption, firstComment, format }` (strings cruas, cada uma com teto; `strict()`), `ImportPreviewBody = { rows: ImportRow[] (1–500, line sem repetição) }`, `ImportCommitBody = { fileName, mode: 'DRAFTS' | 'SCHEDULE_READY', rows }`.
- **API (`modules/imports`):**
  - `POST /api/v1/locations/:locationId/imports/preview` (`POSTS_EDIT`, limite `imports`): devolve `{ rows: { line, ok, errors: { field, message }[], at, accountIds, format }[] }`. Contas resolvidas entre as não `DISCONNECTED` da sub-conta por `username` (sem `@`) ou `name`, sem diferenciar maiúsculas nem acentos; nome ambíguo (duas contas) é erro.
  - `POST /api/v1/locations/:locationId/imports` (`POSTS_EDIT`; `POSTS_PUBLISH` se `SCHEDULE_READY`; limite `imports`): revalida; qualquer linha inválida → 422 `IMPORT_INVALID_ROWS` com as linhas (o web só manda as válidas). Cria `post_imports` e, por linha, um post (`import_id`, `planned_at`) pelo `PostsService.create`; em `SCHEDULE_READY` tenta agendar e, se recusar por erro de domínio, mantém o rascunho. Grava as contagens. Responde `{ importId, created, scheduled, drafts }`.
  - `GET /api/v1/locations/:locationId/imports` (`POSTS_VIEW`, `metrics_read`): as 20 mais recentes.
  - `POST /api/v1/locations/:locationId/imports/:importId/undo` (`POSTS_EDIT`, `posts_write`): apaga os posts da importação cujos destinos não saíram (mesma regra de 3.4), marca `undone_at`, responde `{ removed, kept }`. Importação de outra sub-conta ou desfeita de novo → 404 `IMPORT_NOT_FOUND` / 409 `IMPORT_ALREADY_UNDONE`.
- **Web (`apps/web/src/features/imports/`, rota `/l/:locationId/importar`, botão "Importar CSV" na barra do calendário):** escolher arquivo → tabela de revisão (linha, data/hora, contas, início da legenda, formato, erros em vermelho) com o resumo "X válidas, Y com erro" → modo (rádio "Rascunhos" / "Agendar os prontos", este só para `POSTS_PUBLISH`) → "Importar X posts" → toast com o resultado e link para o calendário no mês da primeira data. Abaixo, "Importações recentes" com "Desfazer" (confirmação). "Baixar modelo" gera o CSV `data;hora;contas;legenda;primeiro_comentario;formato` com uma linha de exemplo.

### 3.6 Permissão, limite e erros

- Sem permissão nova (LOP-05.1).
- Limite novo `imports: { limit: 10, ttlMs: 60_000, key: 'user+location' }`.
- Erros novos: `POST_ALREADY_IN_SERIES` (409), `SERIES_NOT_FOUND` (404), `IMPORT_NOT_FOUND` (404), `IMPORT_ALREADY_UNDONE` (409), `IMPORT_INVALID_ROWS` (422). Reusa `POST_NOT_FOUND`, `VALIDATION_ERROR`, `FORBIDDEN`, `RATE_LIMITED`.

### 3.7 Testes

- Shared: `best-time` (peso, suavização na virada da semana, normalização, ocupados, um por dia), `recurrence` (dias, `until`, horário de verão com um fuso que tenha DST, p. ex. `America/New_York`), `csv` (aspas, `;`/`,`, BOM, CRLF, cabeçalho com acento e sinônimos).
- Server (Testcontainers): sugestão com histórico e com padrão; série criada com 8 semanas; extensão sem duplicar com dois `materialize` em paralelo (LOP-NF3); ocorrência com conta `NEEDS_REAUTH` vira rascunho; "esta e as próximas" e "encerrar" não tocam ocorrências publicadas; modelo fora de lista, calendário e `GET`; importação nos dois modos e desfazer; isolamento A × B nas rotas novas; 429.
- Web: chips de sugestão; seção "Repetir"; escolha "Só esta / Esta e as próximas"; tela de importação com arquivo válido, com erros e com coluna faltando (Windows-1252 incluso).

## 4. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(loop): <resumo> [IDs]`. **Onda 1** em sequência curta (1 e 2 juntas num agente); **onda 2** em paralelo; **onda 3** fecha. Os contratos de 3.3–3.6 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1

- [x] 1. **Contratos no shared + ADR-024**
  - `best-time.ts`, `recurrence.ts`, `csv.ts` (com testes), schemas (`RepeatRule`, `repeat` em `ScheduleInput`, `BestTimesQuery/Response`, `ImportRow`, `ImportPreviewBody`, `ImportCommitBody` e respostas, `SeriesUpdateBody`, `SeriesEndBody`), `seriesId`/`series` em `PostSummary`/`PostDetail`, limite `imports`, códigos de erro e mensagens pt-BR. ADR-024 (recorrência materializada com post-modelo oculto; CSV e RRULE sem biblioteca).
  - _Requisitos: LOP-01.1, LOP-01.2, LOP-02.3, LOP-02.5, LOP-04.1, LOP-05.3_
- [x] 2. **Schema com RLS**
  - `schema.prisma` + migration `<timestamp>_loop` (enum, `post_series`, `post_imports`, colunas de `posts`, FKs compostas, CHECKs, índice único parcial, `ENABLE`/`FORCE`, políticas, grants por coluna para `crm_system`); `data-model.md` no mesmo commit.
  - _Requisitos: LOP-02.2, LOP-05.2, LOP-NF3_

### Onda 2 (em paralelo, depois da 1 e da 2)

- [x] 3. **Melhor horário na api**
  - Rota `best-times`, service, teste de integração com histórico/padrão/ocupados, isolamento e LOP-NF1.
  - _Requisitos: LOP-01.1–01.4, LOP-05.1–05.3, LOP-NF1_
- [x] 4. **Recorrência na api, no worker e no scheduler**
  - `SeriesService` (criar, materializar, atualizar, encerrar), `repeat` no agendamento, exclusão do modelo nas consultas, fila `series` e processor, varredura no scheduler, rotas de série, testes (inclusive LOP-NF2 e LOP-NF3) e isolamento.
  - _Requisitos: LOP-02.1–02.5, LOP-03.2–03.5, LOP-05.1–05.3, LOP-NF2, LOP-NF3_
- [x] 5. **Importação CSV na api**
  - `modules/imports` (preview, commit, lista, desfazer), testes nos dois modos, 500 linhas (LOP-NF2), isolamento.
  - _Requisitos: LOP-04.2–04.6, LOP-05.1–05.3, LOP-NF2_
- [x] 6. **Web: sugestões e recorrência**
  - Chips no `schedule-dialog`, seção "Repetir", escolha "Só esta / Esta e as próximas", "Encerrar repetição", ícone no cartão e na lista, testes de componente.
  - _Requisitos: LOP-01.3–01.5, LOP-02.1, LOP-02.6, LOP-03.1–03.3_
- [x] 7. **Web: importação CSV**
  - Rota, botão na barra do calendário, leitura com fallback de codificação, revisão, modos, resultado, recentes com desfazer, "Baixar modelo", testes.
  - _Requisitos: LOP-04.1–04.7_

### Onda 3

- [x] 8. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor, conferência manual no navegador (sugestão, série de 8 semanas no calendário, importação de um CSV do Excel), status desta spec e do `README.md`.
  - _Requisitos: LOP-01.3, LOP-02.2, LOP-04.4_

## 5. Decisões para o dono aprovar

1. **Escopo:** melhor horário, recorrência semanal e CSV; fila evergreen, recorrência mensal, vários horários por dia e exceções ficam para depois.
2. **Melhor horário só com histórico de Instagram e Facebook** (as redes com métricas); TikTok e YouTube usam sempre o padrão da rede até a coleta delas existir.
3. **Sem benchmark do nicho:** abaixo de 20 posts vale um padrão fixo por rede, rotulado "padrão da rede".
4. **Ocorrências como posts de verdade** materializados 8 semanas à frente, com um post-modelo oculto guardando o conteúdo da série; "esta e as próximas" sobrescreve inclusive ocorrências seguintes editadas sozinhas.
5. **Ocorrência que não pode ser agendada vira rascunho** no calendário, em vez de falhar em silêncio.
6. **CSV sem mídia:** os posts entram como rascunhos com dia e hora (padrão); a mídia é anexada no composer. Linhas inválidas ficam de fora (corrige-se na planilha e reenvia).
7. **Sem dependências novas** (parser de CSV e regra de repetição próprios, ADR-024).

## Changelog

| Data | Mudança |
| --- | --- |
| 14/12/2026 | Versão inicial em modo entrega (melhor horário, recorrência semanal, importação CSV). `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 14/12/2026 | Aprovada pelo dono, com as sete decisões da seção 5. |
| 14/12/2026 | Tarefa 1: contratos detalhados no shared sem mudar o acordo. `pickBestSlots` devolve as sugestões em ordem cronológica; a taxa usa `engagementOf`/`engagementRateOf` de `metrics.ts` (a mesma do dashboard). `csv.ts` ganha `readImportCsv` (arquivo → linhas cruas com as recusas de LOP-04.3), `parseImportFormat`, `parseImportDateTime`, `splitImportAccounts` e `IMPORT_TEMPLATE_CSV`; `recurrence.ts` ganha `repeatRuleProblem` (regras de LOP-02.5 para o service) e `describeRepeat` (resumo do modal). `ImportRow.line` ≥ 2 (o cabeçalho é a linha 1); `firstComment` e `format` opcionais (vazio). Lista de importações em `ImportListResponse { items }`. |
| 14/12/2026 | Tarefa 2: ações das FKs que a seção 3.2 não fixava — `post_series.template_post_id` `ON DELETE CASCADE` (apagar o modelo de fato leva a série e solta as ocorrências) e `posts.import_id` `ON DELETE RESTRICT`; CHECK `until_on >= starts_on`; dias sem repetição conferidos por função imutável. `PostSummary.seriesId` e `PostDetail.series` já vêm das colunas novas. |
| 15/12/2026 | Tarefa 7 (web da importação): "Baixar modelo" grava `IMPORT_TEMPLATE_CSV` com BOM UTF-8, para o Excel abrir os acentos (a leitura tira o BOM); o tamanho é conferido antes de ler o arquivo; a coluna "Contas" da revisão mostra o texto da célula (a prévia só devolve ids); o "link para o calendário" é a ação "Ver no calendário" do toast, no mês da data mais cedo entre as linhas válidas; o botão "Importar CSV" da barra lê a permissão `POSTS_EDIT` pelo `useCan` dentro da própria barra. |
| 15/12/2026 | Tarefa 6 (web): `CalendarItem` ganha `seriesId?: string \| null` (opcional no shared; a api do calendário passa a preenchê-lo, senão o cartão não mostra o ícone). Sugestões de horário e "Repetir" só no modal de agendar/reagendar do composer (não no mover do calendário nem no reagendar de um destino). "Publicar agora" é um diálogo à parte: mostra "Repetir" desabilitada e nunca envia `repeat`. Ocorrência de série não mostra "Repetir" (`POST_ALREADY_IN_SERIES`). A linha de passos de 5 min do modal passou a se chamar "Ajustar para:" ("Sugestões:" ficou para o melhor horário). A escolha "Só esta / Esta e as próximas" aparece no "Salvar alterações" de ocorrência de série ativa; o salvar automático antes de agendar vale só para a ocorrência. Se o `PUT` da série falhar depois do `PATCH`, um toast avisa que só a ocorrência foi salva. "Encerrar repetição a partir daqui" fica nas ações do post (painel "Destinos do post", junto de Cancelar/Apagar), com `POSTS_PUBLISH`. |
| 15/12/2026 | Tarefa 5: detalhes que a seção 3.5 não fixava. Validação: data e hora conferidas cada uma no seu campo, horário passado é erro em `date`; legenda vazia é aceita (o "texto obrigatório" do Facebook fica para o agendar, como no composer) e o preview não confere mídia nem opções; conta com `@` no `username` também casa. Commit: os rascunhos são criados pelo `PostsService.create` 4 por vez (LOP-NF2: 500 linhas com duas contas em ~5 s), o agendamento do modo "Agendar os prontos" vem depois, um por vez na ordem do arquivo (limite diário contado no banco), e o `import_id` é gravado num `updateMany` no fim, junto das contagens, mesmo se algo inesperado parar no meio (o `PostsService` não mudou; o `PostsModule` passou a exportá-lo). Desfazer: posts com destino `SCHEDULED`/`ON_HOLD` são cancelados antes de apagar (o `remove` só apaga rascunho, cancelado ou encerrado); como no apagar de um post, EDITOR recebe 403 `FORBIDDEN` se algum post a apagar não for só rascunho, sem mudar nada; a importação é marcada antes de apagar, e um post que sai para publicação nesse meio fica e conta em `kept`. Auditoria: a de cada post (`post.created`, `post.scheduled`, `post.canceled`, `post.deleted`); ações próprias da importação ficam para a tarefa 7, porque o rótulo de cada ação na tela de auditoria do web é obrigatório. |
| 15/12/2026 | Tarefa 4 (recorrência na api, no worker e no scheduler): `SeriesService` em `modules/posts` (o `PostsService` ganha `applySchedule` público e o `SeriesService` se registra nele para materializar depois do commit; assinaturas de `create`/`schedule` inalteradas). As rotas de série devolvem o `PostDetail` da ocorrência de partida. A trava da série é `FOR NO KEY UPDATE` (compatível com a FK das ocorrências), mantida durante a materialização, que cria cada ocorrência numa transação e agenda em outra (o erro de domínio deixa o rascunho, LOP-02.4). LOP-03.5: a ocorrência apagada sozinha guarda `series_occurrence` e a materialização pula instantes que já tiveram post (apagado ou não); as apagadas por "esta e as próximas"/"encerrar" perdem o instante (ficam `NULL`) para serem recriadas. Essas ocorrências seguintes têm os destinos vivos cancelados antes do apagar lógico. A materialização usa o "hoje" no fuso da sub-conta; a varredura, o de UTC (como na seção 3.4), e o `jobId` por horizonte absorve a diferença. Sem ações novas de auditoria (a lista é exaustiva no web): criar/editar/encerrar série registram `post.updated` com `data.series`, e as ocorrências `post.created`/`post.deleted` com `seriesId`. A varredura de métricas não filtra o modelo: o `crm_system` não lê `posts.is_series_template` e os destinos do modelo nunca saem de `DRAFT`. `tenantTransaction` aceita prazos (`maxWait`, `timeout`). |
| 15/12/2026 | Revisão do desfazer da importação (LOP-04.6). Cada post é desfeito numa transação própria que trava o post e os destinos (a ordem de `lockPost`), reconfere que todos estão em `DRAFT`/`SCHEDULED`/`ON_HOLD`/`CANCELED` e só então cancela os vivos e apaga (lógico), com o preparado descartado depois do commit; o que saiu nesse meio conta em `kept` sem nada mudar (o outro destino não é cancelado). EDITOR continua recebendo 403 antes de qualquer mudança se algum post a apagar não for só rascunho; um post agendado por outra pessoa depois dessa conferência fica em `kept`. A importação é reivindicada (`undone_at`) num `updateMany` atômico antes de apagar e, se um erro inesperado parar o laço, `undone_at` volta a `NULL` para o pedido poder ser repetido (o já apagado não volta). Commit: o `import_id` é gravado logo depois de cada post nascer, numa transação que trava a importação com `FOR SHARE` e confere `undone_at` (o desfazer espera a ligação, ou a ligação vê a importação desfeita e o post recém-criado é apagado); antes de cada linha e de cada agendamento, o commit para se a importação foi desfeita, e as contagens ficam com os posts ligados. `ImportPreviewBody`/`ImportCommitBody` recusam `line` repetido (400 `VALIDATION_ERROR`, "Linha N repetida") e a api casa a linha crua pela posição. O `ImportsModule` importa o `PostsDispatchModule`; o `PostsService` não mudou. |
| 15/12/2026 | Revisão de código da recorrência (sem migration): a materialização não segura mais transação longa (esgotava o pool com ~10 pedidos simultâneos); cada ocorrência é criada e agendada numa transação curta (com a série em `FOR SHARE` e a versão do modelo conferida), erro de domínio vira rascunho (LOP-02.4) e erro inesperado não deixa nada; `materialized_until` avança com `GREATEST` e só recua em "esta e as próximas" (LOP-NF3 continua pela unicidade). "Esta e as próximas" e "encerrar" não apagam nem recriam ocorrências canceladas sozinhas (todos os destinos `CANCELED`) nem as já vencidas (`series_occurrence` <= agora), e travam as seguintes em ordem de id (mesma ordem do `holds.service`, sem deadlock). Encerrar grava `until_on` = maior entre `starts_on` e o dia local da ocorrência (fuso mudado não viola o CHECK). `ASSET_IN_USE` ignora o post-modelo de série encerrada. O `PostsService` ganha `scheduleWithin` (agendar na transação de quem chama). |
| 15/12/2026 | Tarefa 8 (fechamento): a conferência no navegador virou o E2E `e2e/tests/loop.spec.ts`, numa sub-conta própria ("E2E Loop", só o Facebook falso, usuário `e2e-loop@e2e.local`): sugestões e chip que só preenche dia e hora (LOP-01.3, 01.5), série de dois dias por semana com o ícone na Lista e no Mês do mês seguinte (LOP-02.1, 02.2, 02.6) e CSV `;` em Windows-1252 com uma linha válida e uma com conta inexistente, importado como rascunho e desfeito (LOP-04.1, 04.2, 04.4). O `db-setup` do E2E também apaga as importações. Sem bug de produto. Observado: a captura `fullPage` do Chromium redimensiona a janela, o composer troca de layout (`PreviewLayout`, 1280 px) e o modal de agendar aberto remonta, perdendo dia, hora e "Repetir" (o mesmo vale para quem redimensionar a janela através de 1280 px com o modal aberto); o teste usa capturas só da área visível. |
| 15/12/2026 | Correções de tela observadas na tarefa 8 (só web e E2E). (1) LOP-02.1: o `PreviewLayout` passa a manter a mesma árvore nas duas larguras (Tabs do Radix sempre montado; a 1280 px ou mais some a lista de abas e os painéis viram duas colunas, o da prévia com `role="complementary"`), então cruzar 1280 px não desmonta o formulário nem o modal de agendar aberto: dia, hora e "Repetir" ficam. Teste de componente com `matchMedia` controlável. (2) LOP-04.4: o `Toaster` (sonner) sai do canto superior direito, onde cobria "Importar CSV" e a troca de visão do calendário, para o inferior direito; o app não tem barra fixa embaixo (a de ações em massa fica no topo da Lista). Teste de componente da posição e, no E2E da importação, o contorno de voltar pela URL deu lugar ao clique em "Importar CSV", com a conferência de que o toast do desfazer fica abaixo do botão. |
