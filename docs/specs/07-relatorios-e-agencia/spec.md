# 07 — Relatórios e visão da agência (modo entrega) · Spec

> Status: **Implementado** (15/12/2026, modo entrega; aprovado em 15/12/2026) · Prefixo: `REL` · Depende de: 04 (Métricas), 02 (Motor), 01 (Conexões) · Marco: M8 (primeira entrega)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez. O escopo foi escolhido pelo dono em 15/12/2026: visão da agência, exportar CSV e relatório mensal em PDF. Metas por conta ficam para depois.

## 1. Contexto e escopo

Atende o **O3 (operar muitos clientes)** com uma tela única da agência, e o **O5 (loop inteligente)** com o relatório mensal enviado ao cliente. Fecha a lacuna S7 da referência ("sem exportação e sem relatório agendado").

Referência: seções 10.2.2 (S7), 10.2.5 (exports e report-schedules), 10.2.6 (item 11, visão agência) e 10.2.7 ("Relatório agendado") de `docs/reference/spec-gestao-marketing-crm.md`.

**Entra:**
- **Visão da agência:** tabela de todas as sub-contas que o usuário acessa, com posts publicados, alcance, engajamento e taxa de engajamento do período e a variação contra o período anterior, mais alertas: "sem posts agendados nos próximos 7 dias", "conta precisa reconectar" e "estatísticas paradas". Clicar leva às Estatísticas da sub-conta.
- **Exportar CSV:** botão "Exportar CSV" na página Estatísticas, que baixa a tabela de posts com métricas do período e dos filtros escolhidos.
- **Relatório mensal em PDF:** PDF de um mês da sub-conta com o logo e o nome da agência (KPIs com comparação ao mês anterior, gráfico de alcance diário, top 5 posts, seguidores). Baixar qualquer mês na página Estatísticas; envio automático por e-mail aos contatos do cliente todo dia 1º às 08:00 no fuso da sub-conta, com o mês anterior; "Enviar agora" para reenviar.

**Fora desta entrega:**
- Metas por conta, alertas de queda de desempenho, comparação com o ano anterior.
- Relatório semanal, modelos de relatório configuráveis, escolher contas/redes do relatório (o PDF usa todas as contas Instagram e Facebook da sub-conta).
- Exportar o PDF do período livre (só mês fechado ou o mês corrente até hoje), exportar CSV assíncrono por e-mail.
- White-label por agência (domínio, cores); o logo é um só, da agência (visão: venda como SaaS está fora de escopo).
- TikTok e YouTube nas métricas (seguem fora, como na spec 04).

## 2. Requisitos (EARS)

### REL-01 — Visão da agência
- REL-01.1 — QUANDO o usuário abrir "Visão geral" da agência, o sistema DEVE listar as sub-contas ativas que ele acessa (todas para OWNER e ADMIN; as suas para MEMBER), com: publicados no período, alcance, engajamento e taxa de engajamento, cada um com a variação % contra o período anterior de mesma duração, pela mesma regra dos KPIs da spec 04.
- REL-01.2 — O período DEVE ter os presets 7, 30 e 90 dias (padrão 30), e os números de cada sub-conta DEVEM ser iguais aos KPIs da página Estatísticas dessa sub-conta para o mesmo período, sem filtro de contas.
- REL-01.3 — O sistema DEVE marcar cada sub-conta com os alertas que se aplicam: "Sem posts agendados nos próximos 7 dias" (nenhum destino `SCHEDULED` com `run_at` nos próximos 7 dias), "N contas precisam reconectar" (contas `NEEDS_REAUTH`) e "Estatísticas paradas" (alguma conta Instagram ou Facebook `ACTIVE` sem coleta bem-sucedida há mais de 26 h, pela regra de frescor da spec 04).
- REL-01.4 — A tabela DEVE poder ser ordenada por nome, publicados, alcance, taxa de engajamento e número de alertas, e filtrada para "só com alertas".
- REL-01.5 — QUANDO o usuário clicar numa sub-conta, o sistema DEVE abrir as Estatísticas dela com o mesmo período.

### REL-02 — Exportar CSV
- REL-02.1 — QUANDO o usuário clicar em "Exportar CSV" nas Estatísticas, o sistema DEVE baixar um arquivo com uma linha por destino publicado no período e filtros atuais (mesma fonte da tabela de posts, REL-02.3), com as colunas: data e hora de publicação (fuso da sub-conta), rede, conta, formato, início da legenda (até 200 caracteres), link, visualizações, alcance, curtidas, comentários, compartilhamentos, salvamentos, engajamento, taxa de engajamento (%) e horário da coleta.
- REL-02.2 — O arquivo DEVE abrir certo no Excel em pt-BR: UTF-8 com BOM, separador `;`, decimais com vírgula, métrica ausente vazia (não zero).
- REL-02.3 — A soma de cada coluna de métrica do arquivo DEVE ser igual ao KPI correspondente do mesmo filtro (consistência da spec 04).
- REL-02.4 — SE o recorte tiver mais de 10.000 linhas, ENTÃO o sistema DEVE recusar com `EXPORT_TOO_LARGE` e pedir um período menor.
- REL-02.5 — Toda célula de texto que comece com `=`, `+`, `-`, `@`, tabulação ou retorno DEVE ser prefixada com `'` (injeção de fórmula no Excel).

### REL-03 — Relatório mensal em PDF
- REL-03.1 — QUANDO o usuário pedir o relatório de um mês (o mês corrente ou um dos 12 anteriores), o sistema DEVE gerar um PDF com: logo e nome da agência, nome da sub-conta, mês por extenso, os KPIs publicados, alcance, visualizações, engajamento, taxa de engajamento e seguidores (fim do mês) com a variação contra o mês anterior, um gráfico de barras do alcance diário, a tabela dos 5 posts de maior engajamento (data, rede, início da legenda, alcance, engajamento) e a data e hora da geração com "dados de Instagram e Facebook".
- REL-03.2 — Os números do PDF DEVEM ser os mesmos da página Estatísticas para o mesmo mês (dia 1 a último dia, no fuso da sub-conta) sem filtro de contas.
- REL-03.3 — Mês sem nenhum post publicado DEVE gerar o PDF com os KPIs zerados ou "—" e a frase "Nenhum post publicado neste mês", sem erro.
- REL-03.4 — O PDF DEVE ser gerado em até 10 s (p95) para um mês com 300 destinos publicados.

### REL-04 — Envio automático
- REL-04.1 — O usuário com permissão DEVE poder ligar o envio mensal da sub-conta e informar de 1 a 5 e-mails de destino.
- REL-04.2 — ENQUANTO o envio estiver ligado, o sistema DEVE, no dia 1º de cada mês a partir das 08:00 no fuso da sub-conta, enviar a cada destino um e-mail em pt-BR com o PDF do mês anterior anexado, uma única vez por sub-conta e mês, mesmo com o scheduler ou o worker reiniciando.
- REL-04.3 — SE o envio falhar, ENTÃO o sistema DEVE tentar de novo até 3 vezes com espera crescente e, esgotadas, registrar a falha, que aparece nas configurações do relatório ("Último envio: falhou em DD/MM às HH:MM").
- REL-04.4 — QUANDO o usuário clicar em "Enviar agora" escolhendo um mês, o sistema DEVE enviar o relatório desse mês aos destinos configurados, sem afetar o envio automático.
- REL-04.5 — As configurações DEVEM mostrar o último envio (mês, data e situação).
- REL-04.6 — O sistema NÃO DEVE registrar os e-mails de destino em logs (só mascarados, pela regra do projeto).

### REL-05 — Acesso, isolamento e limites
- REL-05.1 — Ver a visão da agência exige estar logado; cada sub-conta aparece só para quem tem acesso a ela, com a permissão `METRICS_VIEW`. Exportar CSV e baixar o PDF exigem `METRICS_VIEW`. Configurar o envio e "Enviar agora" exigem a permissão nova `REPORTS_MANAGE` (MANAGER; OWNER/ADMIN sempre).
- REL-05.2 — Sub-conta, configuração ou relatório de outra sub-conta DEVE responder 404, e as rotas novas entram na suíte de isolamento.
- REL-05.3 — Toda rota nova DEVE ter limite nomeado, com 429 `RATE_LIMITED` e `Retry-After`.

### Não funcionais
- REL-NF1 — A visão da agência DEVE responder em p95 ≤ 2 s com 50 sub-contas e 30 dias.
- REL-NF2 — O CSV de 10.000 linhas DEVE ser gerado em ≤ 5 s.

## 3. Design

### 3.1 Visão geral

```
Visão da agência  web /agencia/visao-geral ─ GET /api/v1/agency/overview?preset=30 ─► api
                  api: locations acessíveis (classe Agência) → para cada uma, runInTenant(location):
                       MetricsService.overview (KPIs) + alertas (destinos agendados, contas, frescor)
CSV               web ─ GET /locations/:id/metrics/posts.csv?<filtros> ─► api: mesma CTE da tabela de posts
PDF               web ─ GET /locations/:id/reports/monthly?month=AAAA-MM ─► api: ReportsService.build → pdfkit
Envio             scheduler (crm_system, marca horária) ─► fila reports: monthly {locationId, month}
                  worker (RLS): report_deliveries (único por sub-conta+mês) → PDF → MailAdapter com anexo
```

### 3.2 Dados (entram no `data-model.md` na tarefa 2, depois da aprovação)

Enum novo: `report_delivery_status` (`PENDING`, `SENT`, `FAILED`) · `report_delivery_kind` (`AUTO`, `MANUAL`).

**`report_settings` — classe Tenant · PK `location_id`**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| location_id | uuid FK → locations | |
| enabled | boolean | Padrão `false` |
| recipients | citext[] | 0 a 5 e-mails (CHECK); com `enabled`, ao menos 1 (CHECK) |
| updated_by | uuid FK → users | |
| updated_at | timestamptz | |

**`report_deliveries` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| location_id | uuid FK → locations | |
| month | date | Primeiro dia do mês do relatório |
| kind | `report_delivery_kind` | |
| status | `report_delivery_status` | |
| attempts | int | CHECK 0 a 3 |
| recipients_count | int | Quantos destinos (os e-mails não são copiados) |
| sent_at, failed_at | timestamptz nulo | |
| requested_by | uuid FK → users nulo | Nulo em `AUTO` |
| created_at, updated_at | timestamptz | Único parcial (`location_id`, `month`) onde `kind = 'AUTO'` (REL-04.2); índice (`location_id`, `created_at desc`) |

Roles: `crm_app` com DML nas duas; `crm_system` lê só `report_settings` (`location_id`, `enabled`) e `report_deliveries` (`location_id`, `month`, `kind`), e precisa ler `locations` (`id`, `agency_id`, `timezone`, `status`) — conferir o grant existente na tarefa 2.

### 3.3 Visão da agência

- **Contrato (shared, `schemas/reports.ts`):** `AgencyOverviewQuery { preset: '7' | '30' | '90' (padrão '30') }` (strict); `AgencyOverviewResponse { range: MetricsRange, items: AgencyOverviewItem[] }`, com `AgencyOverviewItem { locationId, name, timezone, kpis: Pick<Record<Kpi, KpiValue>, 'posts' | 'reach' | 'engagement' | 'engagementRate'>, alerts: { noScheduled: boolean, needsReauth: number, staleMetrics: boolean } }`. O período é calculado no fuso de cada sub-conta (como na spec 04), então `range` é o do fuso padrão e cada item usa o seu.
- **API (`modules/reports/agency-overview.controller.ts`):** `GET /api/v1/agency/overview` (só autenticado, sem `:locationId`; limite novo `agency_overview` 30/min por usuário). O service lista as `locations` `ACTIVE` da agência (RLS de agência) que o usuário acessa (OWNER/ADMIN: todas; MEMBER: as de `location_users` cujo papel tem `METRICS_VIEW`) e, para cada uma, em `runInTenant({ agencyId, locationId, userId })`, chama `MetricsService.overview` com o preset e consulta os alertas (contagens simples sob RLS). Até 4 sub-contas em paralelo. A ordenação e o filtro "só com alertas" são feitos no web.
- **Web (`apps/web/src/pages/agency/overview-page.tsx`, rota `agencia/visao-geral`, primeiro item do menu da agência e destino do login de OWNER/ADMIN no lugar da lista de sub-contas — decisão 4):** seletor 7/30/90 dias, tabela com as colunas de REL-01.1 (variação com seta e cor, valor ausente "—"), selos de alerta, ordenação por cabeçalho, interruptor "Só com alertas", linha clicável para `/l/:locationId/estatisticas?periodo=<preset>`.

### 3.4 Exportar CSV

- **Shared (`packages/shared/src/csv-export.ts`):** `toCsv(rows: string[][]): string` (BOM, `;`, CRLF, aspas quando preciso, prefixo `'` de REL-02.5) e `formatDecimalBr(n, digits)`.
- **API:** `GET /api/v1/locations/:locationId/metrics/posts.csv` com os mesmos filtros de `MetricsPostsQuery` sem paginação (`MetricsExportQuery`), `METRICS_VIEW`, limite novo `exports` 10/min por usuário+sub-conta. O `MetricsService` ganha `exportRows(locationId, filter)` que reusa a CTE da tabela de posts sem `LIMIT/OFFSET`, conta antes e recusa acima de 10.000 com 422 `EXPORT_TOO_LARGE`. Resposta `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="estatisticas-<sub-conta-slug>-<de>-<ate>.csv"`.
- **Web:** botão "Exportar CSV" (ícone `Download`) no cabeçalho das Estatísticas; baixa pelo `fetch` com o token (Blob + link temporário), com toast de erro em `EXPORT_TOO_LARGE`.

### 3.5 Relatório mensal em PDF

- **Biblioteca:** `pdfkit` (MIT, puro JS, sem Chromium; fontes Helvetica padrão cobrem os acentos do pt-BR) — ADR-025. O gráfico de barras é desenhado com as primitivas do pdfkit.
- **Logo:** arquivo PNG ou JPEG apontado por `REPORT_LOGO_PATH` (variável nova, opcional; em produção montado em `infra/branding/logo.png`); sem ele, o cabeçalho usa só o nome da agência em texto (decisão 2).
- **Dados (`ReportsService.monthData(locationId, month)`):** período do dia 1 ao último dia do mês no fuso da sub-conta (ou até hoje no mês corrente); `MetricsService.overview` (KPIs e comparação com o mês anterior), `MetricsService.daily` (alcance diário) e `MetricsService.posts` ordenado por engajamento, `pageSize` 5. Sem filtro de contas (todas as Instagram e Facebook).
- **Render (`modules/reports/monthly-report.pdf.ts`):** A4 retrato, uma página quando couber: cabeçalho (logo, agência, sub-conta, "Relatório de <mês> de <ano>"), grade de 6 KPIs (valor e variação com seta), gráfico, tabela top 5, rodapé com "Gerado em DD/MM/AAAA às HH:MM (fuso) · dados de Instagram e Facebook". Textos e formatação de números com `Intl.NumberFormat('pt-BR')`.
- **Contrato:** `ReportMonth` = `AAAA-MM` entre o mês corrente e 12 meses antes (zod + refine no fuso da sub-conta no service; fora → `VALIDATION_ERROR`).
- **API:** `GET /api/v1/locations/:locationId/reports/monthly?month=AAAA-MM` (`METRICS_VIEW`, limite novo `reports` 10/min por usuário+sub-conta) → `application/pdf`, `Content-Disposition: attachment; filename="relatorio-<sub-conta-slug>-<AAAA-MM>.pdf"`.

### 3.6 Envio automático

- **Configurações:** `GET /api/v1/locations/:locationId/report-settings` (`METRICS_VIEW`) → `{ enabled, recipients, lastDelivery: { month, kind, status, sentAt, failedAt } | null }`; `PUT` mesma rota `{ enabled, recipients }` (`REPORTS_MANAGE`, `posts_write`), e-mails validados por zod, sem repetição, 1 a 5 quando ligado. Auditoria `report.settings_updated` com a quantidade de destinos (sem os e-mails).
- **Enviar agora:** `POST /api/v1/locations/:locationId/reports/monthly/send` `{ month }` (`REPORTS_MANAGE`, limite `reports`): cria `report_deliveries` `MANUAL` e enfileira; responde 202 `{ deliveryId }`. Sem destinos → 409 `REPORT_NO_RECIPIENTS`.
- **Varredura (`modules/scheduling/reports-sweep.ts`, `crm_system`):** a cada ciclo, com marca horária no Redis (`scheduler:reports-sweep:<hora>`), lê as sub-contas `ACTIVE` com `report_settings.enabled`, calcula no fuso de cada uma se já passou do dia 1º às 08:00 do mês corrente e se não há entrega `AUTO` do mês anterior; enfileira `reports:monthly` com `jobId` `report-<locationId>-<AAAA-MM>` e `{ agencyId, locationId, month, kind: 'AUTO' }`. A janela vai do dia 1º às 08:00 até o fim do dia 3 (local): atraso do scheduler (ficou parado) até lá ainda envia; depois, não envia (nem meses mais antigos, nem o mês anterior quando o envio é ligado no meio do mês).
- **Worker (`modules/reports/reports.processor.ts`):** em `runInTenant`, cria (ou reaproveita) a linha `report_deliveries` (`AUTO`: o único parcial impede a segunda; `SENT` → sai sem enviar), gera o PDF, envia um e-mail por destino via `MailAdapter` (a cada destino enviado, grava no job — `job.updateData` — as posições já enviadas e um resumo SHA-256 da lista, nunca os e-mails; a nova tentativa pula essas posições se a lista não mudou) (que ganha `attachments?: { filename, content: Buffer, contentType }[]`), marca `SENT`. Erro → `attempts + 1`; BullMQ com 3 tentativas (1, 5, 15 min); esgotadas → `FAILED` + `failed_at`. Logs só com ids e o domínio do e-mail.
- **E-mail:** assunto "Relatório de <mês> — <sub-conta>"; corpo curto em pt-BR (texto e HTML) com os 3 KPIs principais e a menção ao anexo; remetente o `MAIL_FROM` existente.

### 3.7 Permissão, limite e erros

- Permissão nova `REPORTS_MANAGE` (`location`: MANAGER).
- Limites novos: `agency_overview` (30/min, usuário), `exports` (10/min, usuário+sub-conta), `reports` (10/min, usuário+sub-conta).
- Erros novos: `EXPORT_TOO_LARGE` (422), `REPORT_NO_RECIPIENTS` (409). Reusa `LOCATION_NOT_FOUND`, `VALIDATION_ERROR`, `FORBIDDEN`, `RATE_LIMITED`.
- Ações de auditoria novas: `report.settings_updated`, `report.sent`, `report.failed` (com rótulos pt-BR no web).

### 3.8 Testes

- Shared: `toCsv` (BOM, aspas, `;`, fórmula), `formatDecimalBr`, schemas.
- Server (Testcontainers): visão da agência com 3 sub-contas e um MEMBER que acessa só uma; números = `overview` de cada uma; os três alertas; REL-NF1 com 50 sub-contas; CSV com soma = KPI, vazio para ausente, fórmula escapada, 10.001 linhas → 422, REL-NF2; PDF de um mês com dados e de um mês vazio (o texto extraído contém os números e "Nenhum post publicado"), REL-03.4; varredura antes e depois de 08:00 local, sem duplicar com dois ciclos e dois workers; falha do e-mail → tentativas → `FAILED`; "Enviar agora"; isolamento A × B; 403 de EDITOR em `REPORTS_MANAGE`; 429.
- Web: visão da agência (ordenação, filtro, alertas, link); botão "Exportar CSV"; seção "Relatório mensal" nas Estatísticas (baixar mês, configurações, enviar agora, último envio).

## 4. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(relatorios): <resumo> [IDs]`. **Onda 1** num agente (1 e 2 juntas); **onda 2** em paralelo, um agente por tarefa; **onda 3** fecha. Os contratos de 3.3–3.7 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1

- [x] 1. **Contratos no shared + ADR-025**
  - `schemas/reports.ts`, `csv-export.ts` (com testes), `REPORTS_MANAGE`, limites `agency_overview`/`exports`/`reports`, códigos de erro e mensagens pt-BR, ações de auditoria com rótulos no web, `attachments` no `MailAdapter` (SMTP e falso), `REPORT_LOGO_PATH` no env. ADR-025 (pdfkit) e `pdfkit` no `apps/server`.
  - _Requisitos: REL-02.2, REL-02.5, REL-05.1, REL-05.3_
- [x] 2. **Schema com RLS**
  - `schema.prisma` + migration `<timestamp>_relatorios` (enums, `report_settings`, `report_deliveries`, CHECKs, único parcial, `ENABLE`/`FORCE`, políticas, grants por coluna para `crm_system`); `data-model.md` no mesmo commit.
  - _Requisitos: REL-04.1, REL-04.2, REL-05.2_

### Onda 2 (em paralelo, depois da 1 e da 2)

- [x] 3. **Visão da agência (api + web)**
  - Rota, service, alertas, testes (inclusive REL-NF1 e MEMBER), página, menu e destino do login.
  - _Requisitos: REL-01.1–01.5, REL-05.1–05.3, REL-NF1_
- [x] 4. **Exportar CSV (api + web)**
  - `exportRows`, rota, testes (consistência, fórmula, limite, REL-NF2), botão nas Estatísticas.
  - _Requisitos: REL-02.1–02.5, REL-05.1–05.3, REL-NF2_
- [x] 5. **PDF mensal e envio (api, worker, scheduler)**
  - `ReportsService`, render com pdfkit, rota de download, configurações, "Enviar agora", fila `reports`, processor, varredura, testes (REL-03.4, idempotência, falhas, isolamento).
  - _Requisitos: REL-03.1–03.4, REL-04.1–04.6, REL-05.1–05.3_
- [x] 6. **Web do relatório mensal**
  - Seção "Relatório mensal" nas Estatísticas: escolher mês e baixar, configurações (ligar, e-mails), "Enviar agora", último envio; testes. Contra os contratos, com `fetch-mock`.
  - _Requisitos: REL-03.1, REL-04.1, REL-04.4, REL-04.5_

### Onda 3

- [x] 7. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor, E2E Playwright (visão da agência, CSV baixado, PDF baixado), `infra` (montagem do logo e variável no `docker-compose`, `docs/deploy.md`), status desta spec e do `README.md`.
  - _Requisitos: REL-01.1, REL-02.1, REL-03.1, REL-04.2_

## 5. Decisões para o dono aprovar

1. **Escopo:** visão da agência, exportar CSV e relatório mensal em PDF com envio por e-mail; metas, alertas de queda e relatório semanal ficam para depois.
2. **Logo da agência por arquivo de configuração** (`REPORT_LOGO_PATH`, montado na VPS), sem tela de upload; sem o arquivo, o PDF usa o nome da agência.
3. **PDF com `pdfkit`** (biblioteca nova, ADR-025), sem navegador no servidor: o visual é simples e fixo (uma página), sem os gráficos do Recharts.
4. **"Visão geral" vira a tela inicial de OWNER e ADMIN** (no lugar da lista de sub-contas, que continua no menu).
5. **O relatório usa todas as contas Instagram e Facebook da sub-conta** e o mês fechado; o envio automático sai no dia 1º às 08:00 (fuso da sub-conta) com o mês anterior, uma vez por mês.
6. **Os e-mails do cliente ficam guardados em texto** (é preciso para enviar), nunca vão para logs e aparecem só para quem vê as Estatísticas da sub-conta.

## Changelog

| Data | Mudança |
| --- | --- |
| 15/12/2026 | Versão inicial em modo entrega (visão da agência, exportar CSV, relatório mensal em PDF com envio). `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 15/12/2026 | Aprovada pelo dono, com as seis decisões da seção 5. |
| 15/12/2026 | Tarefa 1: `MetricsExportQuery` mantém `sort` e `order` da tabela de posts (só a paginação sai); para isso `metrics.ts` exporta `metricsPostsTableShape` e `withMetricsRangeRules`. Constantes novas no shared: `EXPORT_MAX_ROWS`, `REPORT_MAX_MONTHS_BACK`, `REPORT_MAX_RECIPIENTS`, `AGENCY_OVERVIEW_PRESETS`. Não havia adapter de e-mail falso: o anexo é testado com o nodemailer simulado e no Mailpit. `REPORT_LOGO_PATH` entra em `apps/server/.env.example` e `infra/app.env.example` (as variáveis do server; `infra/.env.example` é só do Compose de dev). Mensagens pt-BR dos erros novos em `apps/web/src/features/metrics/report-errors.ts`. |
| 15/12/2026 | Tarefa 2 (migration `20261217000000_relatorios`): `report_settings.recipients` virou `text[]` em minúsculas (CHECK `lower(recipients::text) = recipients::text`) no lugar de `citext[]`, porque o driver `pg` não converte arrays de `citext` e o Prisma recebia o texto cru; o zod já normaliza os e-mails para minúsculas. CHECKs a mais: `recipients_count >= 0` e `requested_by` só em `MANUAL`; `requested_by` com `ON DELETE SET NULL`. `crm_system` ganha grant explícito de `locations` (`id`, `agency_id`, `timezone`, `status`), que já lia pelo privilégio padrão. |
| 15/12/2026 | Tarefa 6 (web do relatório mensal): seção em `features/reports/report-section.tsx` no fim das Estatísticas; o seletor abre no mês anterior (o fechado, o mesmo do envio automático); o PDF é baixado por `fetchFile` próprio (Blob com o token e renovação em 401), sem mexer em `lib/api.ts`; a seção não aparece no estado vazio "Conecte Instagram ou Facebook"; "Enviar agora" usa os destinos salvos, com confirmação. |
| 15/12/2026 | Tarefa 4: o CSV segue a ordenação da tabela na tela (`sort`/`order`). Contagens saem inteiras sem separador de milhar; a taxa sai em porcentagem com 2 casas; data/hora e coleta em `DD/MM/AAAA HH:MM` no fuso da sub-conta. O slug do nome do arquivo tira acentos e símbolos (`sub-conta` se nada sobrar). No web, `authorizedFetch` em `lib/api.ts` (a mesma renovação de sessão do `api`) e `lib/download.ts` (`downloadFile`, Blob + link temporário), reaproveitáveis no PDF. |
| 15/12/2026 | Tarefa 3 (visão da agência): o link para as Estatísticas usa `?de=AAAA-MM-DD&ate=AAAA-MM-DD` (os parâmetros que a página já lê; o preset é calculado no fuso de cada sub-conta), não `?periodo=<preset>`. "Visão geral" aparece no menu para todo usuário logado, MEMBER incluído (a API devolve só as sub-contas com `METRICS_VIEW`). OWNER e ADMIN abrem sempre a Visão geral em `/`, mesmo com uma sub-conta usada antes; o MEMBER continua voltando à última sub-conta. "Estatísticas paradas" usa o alerta `STALE` do frescor do `overview` (contas IG/FB não desconectadas, sem `NEEDS_REAUTH` nem `PERMISSION_MISSING`). O alerta de agendados ignora posts apagados e o post-modelo de série. |
| 15/12/2026 | Tarefa 5: a variação dos KPIs do PDF é contra o **mês de calendário anterior inteiro** (o `overview` compara com os N dias antes; o valor do mês continua igual ao das Estatísticas); o gráfico usa o alcance da conta da série diária (`accountReach`). Retentativas: o job tem 4 execuções no BullMQ (envio + novas tentativas após 1, 5 e 15 min), e `attempts` conta as novas tentativas agendadas (0 a 3); na última falha, `FAILED` + `failed_at`. Dois workers com o mesmo envio: a linha `report_deliveries` fica travada (`FOR UPDATE`) durante a geração e o envio, e o segundo sai sem enviar. `AUTO` com o envio desligado depois de enfileirar: a linha é apagada e nada sai; sem destinos: `FAILED` sem novas tentativas. `GET report-settings` usa o limite `metrics_read` (a spec não fixava). A varredura lê as entregas com `groupBy` (só as colunas do grant do `crm_system`). Ligar o envio no meio do mês manda o mês anterior na próxima varredura (ainda não há entrega `AUTO` dele). Falha num destino depois de outro já ter recebido reenvia a todos na nova tentativa. |
| 15/12/2026 | Tarefa 7 (parte: E2E, infra do logo, download único): o web tem um só helper de download, `lib/download.ts` (`downloadFile` com `authorizedFetch`); o PDF do relatório mensal passou a usá-lo e `features/reports/download-file.ts` (`fetchFile` da tarefa 6) foi apagado. E2E `e2e/tests/reports.spec.ts` com um OWNER novo na Agência E2E (`e2e-owner@e2e.local`, 2 etapas com segredo TOTP fixo só do banco de dev; o teste calcula o código): Visão geral com as sub-contas (REL-01.1), CSV com BOM e o cabeçalho de REL-02.1, PDF começando com `%PDF-` (REL-03.1) e envio automático ligado com um e-mail, conferido depois de recarregar e desligado no fim (REL-04.1/04.2); o db-setup apaga `report_settings` das sub-contas E2E a cada execução. Infra: `infra/docker-compose.yml` monta `infra/branding` em `/app/branding` (somente leitura) na `api` e no `worker` e define `REPORT_LOGO_PATH` (padrão `/app/branding/logo.png`, sobrescrevível no `infra/.env`, exemplo em `infra/.env.production.example`, que é o `.env` do Compose de produção; `infra/.env.example` é só o de dev); instruções em `docs/deploy.md`. |
| 15/12/2026 | Tarefa 7 (revisão do servidor): a varredura só manda o mês anterior do dia 1º às 08:00 até o fim do dia 3 no fuso da sub-conta (ligar o envio no meio do mês não dispara mais o mês anterior; scheduler parado além do dia 3 perde o envio daquele mês, que pode ser feito por "Enviar agora"). A nova tentativa não reenvia a quem já recebeu: o job guarda `sent: { digest, indexes }` (posições na lista e os 16 primeiros hex do SHA-256 dela, nunca os e-mails); lista alterada entre as tentativas → envia a todos da lista nova. Vale também para o job retomado depois de um reinício do worker. |
| 15/12/2026 | Tarefa 7 concluída; spec **Implementada**. Verificação completa em 15/12/2026: lint, format, typecheck verdes; shared 928, web 557, server unit 496, integração 1510/1511 (a falha, `queue-shutdown` com 15,09 s contra 15 s sob carga, passa sozinha em 8 s); E2E 17/17. |
