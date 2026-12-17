# 13 — Metas e alertas (modo entrega) · Spec

> Status: **Implementado** (17/12/2026; aprovado em 17/12/2026, modo entrega) · Prefixo: `MTA` · Depende de: 04 (Métricas), 07 (Relatórios e visão da agência), 09 (Notificações), 10 (Métricas de TikTok e YouTube) · Marco: M8 (relatórios e agência)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez.

## 1. Contexto e escopo

A agência combina com cada cliente o que espera do mês ("8 posts", "engajamento de 3%") e hoje acompanha isso de cabeça. Esta entrega grava as **metas do mês** da sub-conta, mostra o **progresso** nas Estatísticas e no PDF mensal, e avisa a equipe no sino e por e-mail quando algo pede ação: **sub-conta sem posts agendados**, **queda de engajamento** e **metas abaixo do ritmo**. Fecha a lacuna S9 (metas) e os alertas da seção 10.3 de `docs/reference/spec-gestao-marketing-crm.md`, que a spec 07 deixou para depois.

**Entra:**
- **Metas mensais por sub-conta** (todas as redes juntas), até uma por indicador: Posts publicados, Alcance, Taxa de engajamento e Novos seguidores.
- **Progresso** do mês: valor atual, valor esperado para o dia (ritmo) e situação ("Atingida", "No ritmo", "Abaixo do ritmo", "Sem dados").
- Cartão **"Metas do mês"** nas Estatísticas (mês atual ou um mês passado) e seção **"Metas do mês"** no PDF mensal.
- **Alertas** novos no sino e por e-mail, num grupo novo "Alertas" das preferências:
  - **Sem posts agendados** nos próximos N dias (padrão 5);
  - **Queda de engajamento** do mês fechado contra o anterior (padrão 30%);
  - **Metas abaixo do ritmo** no dia 20.
- Configuração das metas e dos alertas na página **Configurações** da sub-conta.

**Fora desta entrega:**
- Metas por rede ou por conta conectada, metas por categoria, metas semanais ou trimestrais.
- Histórico das metas (o mês passado usa as metas atuais).
- Metas e alertas na visão da agência (ela continua com o selo "Sem posts agendados nos próximos 7 dias" da spec 07).
- Alerta para o cliente (médico): os alertas vão só para a equipe.
- Relatório semanal e alertas por WhatsApp ou Slack.

## 2. Requisitos (EARS)

### MTA-01 — Metas
- MTA-01.1 — O sistema DEVE permitir definir, por sub-conta, até uma meta mensal para cada indicador: Posts publicados (inteiro, 1 a 1.000), Alcance (inteiro, 1 a 100.000.000), Taxa de engajamento (percentual, 0,1 a 100, até 2 casas) e Novos seguidores (inteiro, 1 a 1.000.000), e remover qualquer uma.
- MTA-01.2 — Os indicadores DEVEM usar exatamente a mesma conta dos KPIs das Estatísticas para o mês no fuso da sub-conta, todas as contas e redes, sem filtros (MET e MTY-03.2): Posts publicados = KPI "Posts", Alcance = KPI "Alcance", Taxa de engajamento = KPI "Taxa de engajamento", Novos seguidores = KPI "Novos seguidores".
- MTA-01.3 — Toda mudança de metas DEVE gravar auditoria `goals.updated` com antes e depois.

### MTA-02 — Progresso
- MTA-02.1 — Para cada meta, o sistema DEVE informar o valor atual do mês, o valor esperado para hoje (meta × dias decorridos ÷ dias do mês, contando hoje; no mês fechado, a meta inteira) e a situação:
  - **Atingida:** atual ≥ meta;
  - **No ritmo:** atual ≥ esperado;
  - **Abaixo do ritmo:** nos demais casos;
  - **Sem dados:** o indicador é nulo (ex.: nenhuma conta com alcance).
  Na Taxa de engajamento, que não acumula, o esperado é a própria meta.
- MTA-02.2 — As Estatísticas DEVEM mostrar o cartão "Metas do mês" logo depois dos KPIs, com uma barra de progresso, o atual, a meta e a situação de cada meta, para o mês atual ou um dos 12 meses anteriores (escolha no cartão, independente do período da barra). Sem metas, o cartão convida a definir (para quem pode) ou some (para quem não pode).
- MTA-02.3 — O PDF mensal DEVE ter a seção "Metas do mês" com cada meta, o resultado do mês e "Atingida" ou "Não atingida", quando a sub-conta tiver metas.

### MTA-03 — Alertas
- MTA-03.1 — Todo dia, a partir das 09:00 no fuso da sub-conta, SE o alerta estiver ligado e a sub-conta ativa não tiver nenhum destino agendado (`SCHEDULED`) ou em nova tentativa (`RETRYING`) com horário (`run_at` ou `next_attempt_at`) entre agora e as próximas N × 24 h (N de 1 a 14, padrão 5; sem posts apagados nem modelos ocultos), ENTÃO o sistema DEVE notificar "Sem posts agendados", no máximo uma vez por semana local (segunda a domingo) por sub-conta. A notificação leva ao calendário.
- MTA-03.2 — No dia 8, a partir das 09:00 locais, SE o alerta estiver ligado e a taxa de engajamento do mês que fechou tiver caído X% ou mais em relação ao mês anterior a ele (X de 10 a 90, padrão 30; queda relativa), com ao menos 5 posts publicados em cada um dos dois meses, ENTÃO o sistema DEVE notificar "Queda de engajamento" com as duas taxas, uma vez por mês. A notificação leva às Estatísticas.
- MTA-03.3 — No dia 20, a partir das 09:00 locais, SE o alerta estiver ligado e houver metas "Abaixo do ritmo", ENTÃO o sistema DEVE notificar "Metas abaixo do ritmo" com essas metas (atual e meta), uma vez por mês. A notificação leva às Estatísticas.
- MTA-03.4 — As notificações de alerta DEVEM ir para os destinatários das aprovações da sub-conta (MANAGERs dela, mais OWNER e ADMIN, como na spec 09), no sino e por e-mail, e o e-mail DEVE respeitar o grupo novo "Alertas" das preferências (NOT-04).
- MTA-03.5 — O sistema DEVE permitir ligar e desligar cada alerta e ajustar N e X por sub-conta; sem ajuste, os três ficam ligados com os padrões.

### MTA-04 — Acesso, isolamento e limites
- MTA-04.1 — Ver metas, progresso e alertas exige `METRICS_VIEW`; mudar metas e alertas exige `REPORTS_MANAGE`; falta de permissão responde 403 `FORBIDDEN`.
- MTA-04.2 — Metas e alertas de outra sub-conta DEVEM responder 404, e as rotas novas entram na suíte de isolamento.
- MTA-04.3 — Toda rota nova DEVE ter limite nomeado, com 429 `RATE_LIMITED` e `Retry-After`.

### Não funcionais
- MTA-NF1 — O progresso do mês DEVE responder em p95 ≤ 500 ms com 5.000 destinos publicados no mês.
- MTA-NF2 — A varredura dos alertas DEVE enfileirar 1.000 sub-contas em até 5 s, e duas varreduras na mesma hora NÃO DEVEM gerar notificação repetida.

## 3. Design

### 3.1 Visão geral
- **Metas:** tabela `location_goals` (uma linha por sub-conta e indicador). O progresso é calculado na leitura pelo `MetricsService.overview` do mês, sem gravar números (a fonte é a mesma dos KPIs; MTA-01.2).
- **Alertas:** tabela `location_alert_settings` (uma linha por sub-conta; sem linha = padrões). Uma varredura nova do scheduler, de hora em hora, enfileira um job por sub-conta ativa que já passou das 09:00 locais (um por dia local). O worker, no contexto do tenant e com RLS, confere os três alertas e chama o `NotificationsService.notify`.
- **Sem estado de alerta gravado:** a repetição é contida pela `dedupe_key` da notificação, montada com o período (semana ISO local, mês). Isso vira o ADR-029.

### 3.2 Dados (migration `20261223000000_metas`)
- Enum `goal_metric` (`POSTS`, `REACH`, `ENGAGEMENT_RATE`, `FOLLOWER_GROWTH`).
- **`location_goals`** — classe Tenant:
  - `location_id` uuid FK → locations;
  - `metric` `goal_metric`;
  - `target` numeric(14,4), CHECK `> 0`;
  - `updated_by` uuid FK → users;
  - `updated_at` timestamptz.
  - PK (`location_id`, `metric`).
  - Os limites de cada indicador ficam no zod.
- **`location_alert_settings`** — classe Tenant, PK `location_id`:
  - `no_posts_enabled` boolean, padrão `true`;
  - `no_posts_days` smallint, padrão 5, CHECK 1 a 14;
  - `engagement_drop_enabled` boolean, padrão `true`;
  - `engagement_drop_pct` smallint, padrão 30, CHECK 10 a 90;
  - `goals_behind_enabled` boolean, padrão `true`;
  - `updated_by` uuid FK → users;
  - `updated_at` timestamptz.
- **RLS:** `ENABLE` + `FORCE` nas duas, com política por `app.location_id`. `crm_app` tem DML; `crm_system` fica sem acesso (`REVOKE`). A varredura só lê `locations`, que o `crm_system` já lê.
- **Notificações:**
  - `notification_kind` + `NO_POSTS_SCHEDULED`, `ENGAGEMENT_DROP`, `GOALS_BEHIND`;
  - `notification_group` + `ALERTS` (`ALTER TYPE … ADD VALUE`).

### 3.3 Contratos no shared
- `goals.ts`:
  - `GOAL_METRICS`, `GOAL_METRIC_LABELS` ("Posts publicados", "Alcance", "Taxa de engajamento", "Novos seguidores"), `GOAL_LIMITS` (mínimo, máximo e casas por indicador);
  - `GOAL_STATUSES` (`ACHIEVED`, `ON_TRACK`, `BEHIND`, `NO_DATA`) e `GOAL_STATUS_LABELS`;
  - `goalProgress({ metric, target, current, dayOfMonth, daysInMonth, closed })` → `{ expected, status, ratio }`, função pura usada pelo servidor (progresso, PDF, alerta) e pelos testes;
  - `ALERT_DEFAULTS` e `ALERT_LIMITS`;
  - `engagementDropOf(prevRate, rate)` → queda relativa ou `null`;
  - `ENGAGEMENT_DROP_MIN_POSTS = 5`.
- A Taxa de engajamento vai como percentual na interface e na meta (`3` = 3%). O shared converte a fração dos KPIs (`engagementRateOf`).
- `schemas/goals.ts`:
  - `GoalsBody` (strict): `{ goals: { metric, target }[] (0 a 4, sem repetir indicador, alvo dentro do limite), alerts: { noPostsEnabled, noPostsDays, engagementDropEnabled, engagementDropPct, goalsBehindEnabled } }`;
  - `GoalsResponse` = o mesmo, com `updatedAt` e `updatedBy` (nome) ou nulos;
  - `GoalsProgressQuery` (strict): `{ month?: 'YYYY-MM' }`, do mês atual até 12 meses antes;
  - `GoalsProgressResponse`: `{ month, closed, dayOfMonth, daysInMonth, goals: { metric, target, current: number | null, expected, status }[], freshness }`.
- **Notificações:**
  - `NOTIFICATION_KINDS`, `KIND_GROUP` (os três vão para `ALERTS`), `NOTIFICATION_GROUP_LABELS.ALERTS` = "Alertas", com descrição;
  - `NotificationDataSchemas`:
    - `NO_POSTS_SCHEDULED { days }`;
    - `ENGAGEMENT_DROP { month, previousRate, rate, dropPct }`;
    - `GOALS_BEHIND { month, goals: { metric, current, target }[] (1 a 4) }`;
  - `TITLES` e o detalhe em pt-BR;
  - `KIND_TARGET` ganha `'calendar'` (`/l/:id/calendario`), usado em `NO_POSTS_SCHEDULED`;
  - os três entram em `NOTIFICATION_EMAIL_KINDS`.
- **Auditoria:** `goals.updated`.

### 3.4 Rotas (`/api/v1/locations/:locationId`)
| Rota | Permissão | Limite | Resposta |
| --- | --- | --- | --- |
| `GET goals` | `METRICS_VIEW` | `metrics_read` | `GoalsResponse` (padrões quando não há linha) |
| `PUT goals` | `REPORTS_MANAGE` | `posts_write` | `GoalsResponse`; substitui as metas inteiras e grava os alertas numa transação |
| `GET goals/progress?month=` | `METRICS_VIEW` | `metrics_read` | `GoalsProgressResponse`; mês fora da janela → 400 `VALIDATION_ERROR` |

### 3.5 Servidor
- **`modules/goals`:**
  - `GoalsService` (ler e substituir; auditoria);
  - `GoalsProgressService`: lê as metas, chama `MetricsService.overview` com o mês local (do dia 1 às 00:00 até o fim do mês, ou até agora no mês atual) e aplica `goalProgress`. É usado pela rota, pelo `ReportsService.monthData` (PDF) e pelo job de alertas.
- **PDF:** `monthly-report.pdf.ts` ganha a seção "Metas do mês" depois do top 5 e antes de "Desempenho por categoria". Pode quebrar para a página seguinte, como a de categorias.
- **Varredura `alerts-sweep.ts` (scheduling):**
  - de hora em hora, com marca `alertsSweepKey(hour)` no Redis por 3 h, no modelo de `reports-sweep.ts`;
  - lê as sub-contas `ACTIVE` em lotes de 500 com o cliente de sistema;
  - para cada sub-conta cuja hora local é 9 ou mais, enfileira `ALERTS_CHECK_JOB` com `{ agencyId, locationId, localDate }` e `jobId` `alerts-<locationId>-<localDate>`. A hora das 09:00 sem varredura (deploy, troca de líder) ou um fuso de meia hora não perdem o dia: a próxima varredura do dia local enfileira; o `jobId`, com o job concluído guardado 2 dias (mais que o resto do dia), segura a repetição.
- **Job no worker (`modules/alerts`, com o próprio `AuditService` se precisar):**
  - lê `location_alert_settings` (ou os padrões);
  - confere MTA-03.1 todo dia, MTA-03.2 no dia 8 (posts do fim do mês fechado já em T+7d) e MTA-03.3 no dia 20;
  - chama `notifyOrThrow` com `recipients.approvers(locationId)`: uma falha ao gravar o sino faz o job falhar e tentar de novo (a `dedupe_key` torna a nova tentativa segura); o `notify` dos outros chamadores segue sem lançar;
  - "Metas abaixo do ritmo" usa o `GoalsProgressService.goalsOf` e o `progressOf` (o mesmo cálculo do cartão), com o relógio do dia local do job;
  - `dedupeKey`: `no-posts:<locationId>:<isoWeek>`, `engagement-drop:<locationId>:<month>` e `goals-behind:<locationId>:<month>`;
  - falha de coleta (métrica nula) não gera alerta.
- **Destinos que contam como "agendados" (MTA-03.1):** `SCHEDULED` e `RETRYING` com `run_at` (ou `next_attempt_at`) na janela de agora a agora + N × 24 h, post não apagado e `is_series_template = false`. A consulta também aceita `QUEUED` e `PUBLISHING`, mas eles já têm o horário vencido e, na prática, não entram na janela.

### 3.6 Web
- **Configurações** (`pages/location/settings-page.tsx`): seção "Metas e alertas" depois de "Aprovação".
  - Uma linha por indicador, com campo e "Remover";
  - os três alertas com chave liga/desliga e os campos N (dias) e X (%);
  - "Salvar" só para `REPORTS_MANAGE`; os outros veem só leitura.
- **Estatísticas:** componente `GoalsCard` depois de `KpiCards`.
  - Escolha do mês (atual e 12 anteriores);
  - barra de progresso com a marca do esperado e o rótulo da situação (cor e texto, nunca só cor);
  - link "Editar metas" para quem pode.
- **Notificações:** o item é genérico (título, detalhe e link do shared). As preferências já iteram os grupos, então "Alertas" aparece sozinho.

### 3.7 Testes
- **Shared:**
  - `goalProgress`: ritmo, mês fechado, taxa sem acumular, `NO_DATA`, último dia do mês, fevereiro;
  - `engagementDropOf`;
  - limites dos schemas;
  - dados das notificações novas.
- **Server (Testcontainers):**
  - PUT/GET das metas e dos alertas;
  - auditoria;
  - progresso igual aos KPIs do overview do mês (MTA-01.2);
  - mês passado fechado;
  - PDF com a seção;
  - varredura a partir das 09:00 locais em fusos diferentes, hora das 09:00 perdida, sem repetir na mesma hora nem no mesmo dia (MTA-NF2);
  - falha passageira ao notificar: o job falha e a nova tentativa notifica uma vez só;
  - dois PUT das metas ao mesmo tempo;
  - os três alertas com o caso positivo, o negativo, o mínimo de 5 posts, o desligado e o dedupe da semana e do mês;
  - e-mail respeitando o grupo `ALERTS`;
  - isolamento A × B, 403 e 429;
  - MTA-NF1.
- **Web:** seção de Configurações (edição e só leitura), `GoalsCard` (estados e mês), preferências com "Alertas".
- **E2E:** definir uma meta em Configurações e ver o cartão nas Estatísticas.

## 4. Tarefas

> Regras do modo entrega: cada tarefa com testes e `graphify update .`, commit `feat(metas): <resumo> [IDs]`. **Onda 1** num agente; **onda 2** com três agentes em paralelo (servidor das metas, servidor dos alertas, web); **onda 3** fecha. Os contratos de 3.3 e 3.4 são o acordo entre as tarefas paralelas.

### Onda 1
- [x] 1. **Contratos no shared + ADR-029**
  - Itens de 3.3 com testes e rótulo de auditoria no web.
  - ADR-029: alertas por varredura diária no fuso, sem estado gravado, com dedupe por período.
  - _Requisitos: MTA-01.1, MTA-02.1, MTA-03.4, MTA-03.5_
- [x] 2. **Schema com RLS**
  - Migration `20261223000000_metas`: enum, duas tabelas, CHECKs, `ENABLE`/`FORCE`, políticas, grants, `REVOKE` do `crm_system`, e os valores novos de `notification_kind` e `notification_group`.
  - `data-model.md` no mesmo commit; ajuste de `rls-coverage`.
  - _Requisitos: MTA-01.1, MTA-03.5, MTA-04.2_

### Onda 2 (em paralelo)
- [x] 3. **Servidor: metas e progresso**
  - `modules/goals` (rotas, auditoria, progresso) e a seção do PDF.
  - Isolamento, 403 e 429; MTA-NF1.
  - _Requisitos: MTA-01.1–01.3, MTA-02.1, MTA-02.3, MTA-04.1–04.3, MTA-NF1_
- [x] 4. **Servidor: alertas**
  - `alerts-sweep.ts`, o job no worker, os três alertas, notificação e e-mail com o grupo `ALERTS`; MTA-NF2.
  - Lê as metas e o progresso direto do banco e do `MetricsService`, sem depender do código da tarefa 3. Se precisar do cálculo, usa o `goalProgress` do shared.
  - _Requisitos: MTA-03.1–03.5, MTA-NF2_
- [x] 5. **Web: metas, progresso e alertas**
  - Seção em Configurações, `GoalsCard` nas Estatísticas, grupo "Alertas" nas preferências, testes.
  - _Requisitos: MTA-01.1, MTA-02.2, MTA-03.4, MTA-03.5, MTA-04.1_

### Onda 3
- [x] 6. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor, E2E de metas, status desta spec e do `README.md`.
  - _Requisitos: MTA-02.2_

## 5. Decisões aprovadas (17/12/2026)

1. **Escopo:** metas mensais, progresso nas Estatísticas e no PDF, e três alertas (sem posts agendados, queda de engajamento, metas abaixo do ritmo). Ficam para depois: metas por rede ou por categoria, histórico das metas, metas na visão da agência, relatório semanal e alerta ao cliente.
2. **As metas são da sub-conta inteira** (todas as redes juntas), no mês do calendário, com os mesmos números dos KPIs. Até quatro indicadores: Posts publicados, Alcance, Taxa de engajamento e Novos seguidores.
3. **Ritmo linear:** a meta dividida pelos dias do mês diz o esperado de hoje. A Taxa de engajamento compara direto com a meta.
4. **Mês passado usa as metas de hoje** (sem histórico): mudar a meta muda também o "Atingida" dos meses anteriores na tela.
5. **Alertas e horários:**
   - "Sem posts agendados" nos próximos 5 dias, checado todo dia às 09:00 e avisado no máximo uma vez por semana;
   - "Queda de engajamento" de 30% ou mais, mês fechado contra o anterior, com ao menos 5 posts em cada mês, no dia 8;
   - "Metas abaixo do ritmo" no dia 20.
   Os três vêm ligados e são ajustáveis por sub-conta.
6. **Quem recebe:** os MANAGERs da sub-conta, mais OWNER e ADMIN, como nas aprovações. O e-mail pode ser desligado pelo grupo "Alertas" nas preferências.
7. **Quem configura:** quem gerencia relatórios (MANAGER). EDITOR e VIEWER veem o progresso.

## Changelog

| Data | Mudança |
| --- | --- |
| 17/12/2026 | Versão inicial em modo entrega. `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 17/12/2026 | Aprovada pelo dono com as sete decisões da seção 5. |
| 17/12/2026 | Tarefa 1 (contratos e ADR-029), além da seção 3.3: `goalCurrentFromKpis` e `GOAL_METRIC_KPI` (KPI do overview de cada meta, taxa em percentual com 4 casas por `ratePct`), `daysInMonth`, `isoWeekKey` (semana ISO local do dedupe), `GOALS_MAX_MONTHS_BACK = 12`, `ALERTS_LOCAL_HOUR`, `ENGAGEMENT_DROP_DAY`, `GOALS_BEHIND_DAY`, `GOAL_RESULT_LABELS` (PDF) e `goalValueLabel`; `goalProgress` devolve `expected` com 4 casas e `ratio` sem teto; `engagementDropOf` é negativa quando a taxa sobe; `GoalsResponse` com metas na ordem de `GOAL_METRICS`; em `ENGAGEMENT_DROP` as taxas vão em percentual e `dropPct` de 0 a 100; `GOALS_BEHIND.current` aceita negativo (crescimento de seguidores); detalhe em pt-BR nos dois alertas de mês, nulo em `NO_POSTS_SCHEDULED`. `NOTIFICATION_EMAIL_KINDS` segue no servidor (`notifications.service.ts`), onde já estava, com os três alertas. O typecheck do servidor só fecha com os enums do Prisma da tarefa 2 (mesma leva). |
| 17/12/2026 | Tarefa 2 (migration `20261223000000_metas`), além da seção 3.2: FKs de `location_id` e `updated_by` com `ON DELETE RESTRICT` (padrão das outras tabelas); os quatro `ADD VALUE` ficam na mesma migration (PostgreSQL 12+ aceita na transação; nenhum valor novo é usado nela). Teste `rls-metas.int-spec.ts` cobre RLS, CHECKs, padrões, `crm_system` sem acesso e os valores novos dos enums de notificação. |
| 17/12/2026 | Tarefa 5 (web), além da seção 3.6: `features/goals` com `goals-api.ts` (rotas da 3.4 e chaves `['goals', locationId, ...]`; salvar invalida o progresso de todos os meses), `goals-settings.tsx` e `goals-card.tsx`. Cada meta é um campo de texto em pt-BR (vazio = sem meta; inteiros aceitam o ponto de milhar, a taxa aceita vírgula), validado com react-hook-form + zod pelo `GoalItem` do shared; N e X desligados ficam só leitura, sem perder o valor. O botão chama-se "Salvar metas e alertas" e a seção tem a âncora `#metas`, destino de "Editar metas" e "Definir metas". No cartão, a marca do esperado (e o texto "Esperado até hoje") só aparece com ritmo: mês aberto e esperado abaixo da meta (não na taxa nem no mês fechado); a barra é `progressbar` com o atual de meta no texto acessível. Sem mudança no shared. |
| 17/12/2026 | Tarefa 4 (alertas), além da seção 3.5: fila `alerts` com o job `alerts-check` (`modules/alerts/alerts-queue.ts`, 3 tentativas, jobs concluídos guardados 2 dias para o `jobId` segurar a repetição); a varredura enfileira o lote em paralelo; a janela de MTA-03.1 vai de agora a agora + N × 24 h (`run_at` ou `next_attempt_at`, início inclusivo); a queda de engajamento compara as taxas já em percentual com 4 casas (`ratePct`) e grava `dropPct` com 2 casas; o progresso do dia 20 usa o overview de dia 1 até o dia local do job; o job confere de novo se a sub-conta está `ACTIVE`. O e-mail genérico (`notification-email.ts`) mostra o detalhe dos alertas como linha comum, sem aspas nem `<blockquote>`. Sem mudança no shared. |
| 17/12/2026 | Tarefa 3 (servidor das metas), além da seção 3.5: `GoalsProgressModule` exporta o `GoalsProgressService` (com o próprio `MetricsService`) para a api, o worker dos relatórios e os alertas; a função pura `progressOf` aplica o `goalProgress` a um overview já lido, e o PDF reaproveita o overview do mês (os números da seção são os mesmos dos KPIs do PDF). A janela do progresso usa `GOALS_MAX_MONTHS_BACK` com `currentMonth`/`monthRange` de `report-month.ts`. Sem nada gravado, `GET goals` devolve `[]` e os alertas padrão; `updatedAt`/`updatedBy` são os da linha mais recente (meta ou alertas). No PDF, meta sem dados aparece com "—" e "Não atingida"; no mês corrente, "Atingida" só com o atual já ≥ a meta. Na suíte de injeção, `alerts` (objeto aninhado) fica fora da lista de campos de topo: a recusa aponta o campo interno. |
| 17/12/2026 | Tarefa 6 (parte do fechamento): E2E `e2e/tests/metas.spec.ts` com sub-conta própria "E2E Metas" (`...0016`), MANAGER `e2e-metas@e2e.local` e VIEWER `e2e-metas-leitura@e2e.local`; o db-setup apaga `location_goals` e `location_alert_settings` das sub-contas E2E e semeia 3 posts publicados no mês atual com métricas (3 posts, taxa de 5%). Cobre o convite "Definir metas", a gravação de metas (Posts publicados e Taxa de engajamento) e de alertas, o cartão "Metas do mês" com atual e situação ("Atingida", "Abaixo do ritmo") (MTA-02.2) e a seção só leitura do VIEWER, sem "Editar metas" no cartão (MTA-04.1). Nenhum bug revelado; suíte E2E inteira verde (33 testes). |
| 17/12/2026 | Tarefa 6 (revisão do servidor): (1) o job `alerts-check` notifica com `NotificationsService.notifyOrThrow` (novo; o `notify` passa a chamá-lo e continua sem lançar para os outros chamadores): falha ao gravar o sino faz o job falhar e as tentativas rodarem, e a `dedupe_key` segura quem já recebeu; antes, o job terminava "concluído" e o `jobId` do dia impedia novo job, perdendo o alerta do mês. (2) MTA-03.1 a 03.3 e a seção 3.5: "às 09:00" vira "a partir das 09:00": a varredura enfileira o job do dia local de toda sub-conta com hora local ≥ 9, então uma hora sem varredura ou um fuso de meia hora não perdem o dia; o `jobId` (concluído guardado 2 dias) segura a repetição. (3) `GoalsService.update` trava a linha da sub-conta (`SELECT … FOR UPDATE`) no começo da transação: dois PUT simultâneos davam P2002 → 500; agora o segundo espera e substitui. (4) `goalProgress` compara o atual arredondado às casas da meta (`GOAL_LIMITS[metric].decimals`), como `goalValueLabel` exibe: 2,9996% contra a meta de 3% é "Atingida", não "3% de 3%" abaixo do ritmo; `ratio` usa o mesmo valor. (5) Os alertas reaproveitam `GoalsProgressService.goalsOf` e `progressOf` (o `AlertsWorkerModule` importa o `GoalsProgressModule`), com o relógio do dia local do job (23:59 dele numa nova tentativa depois da meia-noite); a cópia do cálculo saiu. (6) MTA-03.1 e a seção 3.5 descrevem o que o código conta: agendados e em nova tentativa com horário na janela (que começa agora; `QUEUED`/`PUBLISHING` já venceram). (7) Limitação conhecida, sem mudança (o dia é decisão do dono): no dia 1, a queda de engajamento compara o mês que fechou, com os posts dos últimos dias ainda em T1H/T24H (métricas imaturas, tendem a puxar a taxa para baixo), contra o mês anterior já em T7D. |
| 17/12/2026 | Decisão do dono: a queda de engajamento passa do dia 1 para o dia 8, com as métricas do mês fechado já maduras (T+7d); a limitação registrada antes deixa de valer. |
| 17/12/2026 | Tarefa 6 (fechamento): revisão de código do servidor com os achados corrigidos (nova tentativa dos alertas, varredura a partir das 09:00, trava no PUT de metas, taxa arredondada às casas da meta, cálculo único das metas), queda de engajamento no dia 8 (decisão do dono), E2E `metas.spec.ts`. Verificação completa: lint, format, regras de lint, build e typecheck ok; shared 1023, web 673, server unit 555, integração 1866/1867 (a falha era a contagem do AGE-03.5, que via posts de mesma legenda do novo `alerts.int-spec.ts`; corrigida e conferida com os dois arquivos), E2E 33. Spec implementada. |
