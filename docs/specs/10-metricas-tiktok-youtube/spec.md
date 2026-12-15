# 10 — Métricas de TikTok e YouTube (modo entrega) · Spec

> Status: **Aprovado** (15/12/2026, modo entrega) · Prefixo: `MTY` · Depende de: 04 (Métricas e dashboard), 01 (Conexões), 02 (Motor) · Afeta: 06 (melhor horário), 07 (relatórios) · Marco: fecha o O2 e a definição de pronto do MVP
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez. Escolhida pelo dono em 15/12/2026 como próxima spec; entrega o que a spec 04 deixou para depois ("TikTok e YouTube: a coleta usa o mesmo contrato de adapter; entram numa spec curta depois").

## 1. Contexto e escopo

A definição de pronto do MVP pede "métricas consistentes por rede e por post" para Instagram, Facebook, TikTok e YouTube. Hoje o sistema publica nas quatro, mas só coleta e mostra métricas de Instagram e Facebook: a lista `METRIC_PLATFORMS` do shared, o sweep, o registro de adapters e o filtro do dashboard param nas duas.

**Entra:**
- Coleta das métricas de cada destino **TikTok ou YouTube publicado pelo sistema**, com as mesmas regras da spec 04 (marcos T+1h, T+24h, T+7d; atraso; novas tentativas; reconexão; permissão; post sumido).
- Coleta **diária por conta**: seguidores do TikTok; inscritos e visualizações diárias do canal do YouTube.
- Estatísticas, CSV, PDF mensal, visão da agência e melhor horário passam a incluir as duas redes. O filtro de redes do dashboard ganha TikTok e YouTube.
- **Base do engajamento** (decisão 2): quando a rede não informa alcance, a taxa usa as visualizações, para que TikTok e YouTube tenham taxa e melhor horário próprio.

**Fora desta entrega:**
- Posts nativos (feitos fora do sistema), tempo de exibição, retenção, tráfego e dados demográficos.
- Métricas que só a YouTube Analytics dá por vídeo (compartilhamentos, inscritos ganhos): chegam com 1 a 3 dias de atraso e custam uma chamada a mais por marco. Ficam nulas (decisão 3).
- Novas permissões ou novo App Review: os escopos de métricas já são pedidos na conexão (seção 2).

## 2. Métricas (dicionário desta entrega)

Mesmos nomes canônicos da spec 04 (seção 2). Valor que a rede não oferece fica **nulo** (mostrado "—"), nunca zero. Itens marcados ⚠ precisam de conferência no app de teste (roteiro `docs/testes/metricas-sandbox.md`, tarefa 7); até lá valem os testes com respostas gravadas.

### Por post (destino publicado)

| Canônica | TikTok (`POST /v2/video/query/`, escopo `video.list`) | YouTube (`GET youtube/v3/videos?part=statistics`, 1 unidade de cota) |
| --- | --- | --- |
| `views` | `view_count` | `statistics.viewCount` |
| `reach` | — (nulo) | — (nulo) |
| `likes` | `like_count` | `statistics.likeCount` (ausente quando o canal oculta as curtidas → nulo) |
| `comments` | `comment_count` | `statistics.commentCount` (ausente com comentários desligados → nulo) |
| `shares` | `share_count` | — (nulo, decisão 3) |
| `saves` | — (nulo) ⚠ (a API pública não expõe `collect_count`) | — (nulo) |

- TikTok: corpo `{"filters":{"video_ids":["<external_id>"]}}`, `fields=id,view_count,like_count,comment_count,share_count`. Vídeo ausente de `data.videos` = post sumido (MET-01.7).
- TikTok com `publish_id`: quando o `PUBLISH_COMPLETE` vem sem `publicaly_available_post_id`, o motor guarda o `publish_id` como id externo (AGE-07.5), que não é id de vídeo (id de vídeo é só dígitos). Isso acontece com o vídeo privado e também com o vídeo ainda em moderação.
  - Privado (`options.privacy = 'SELF_ONLY'` do destino, que a coleta passa ao adapter): não chama a rede e trata como sumido; o destino fica sem métricas, com o texto "Sem métricas na rede" (MTY-01.4).
  - Não privado: consulta o status do `publish_id` (`POST /v2/post/publish/status/fetch/`, como a verificação do publisher). Com o id público, coleta por ele (`fields` com `share_url`) e grava em `post_targets.external_id` o id do vídeo e em `permalink` o `share_url` sem a query (só `https` de `tiktok.com`; o username da publicação não fica guardado), daí em diante a coleta usa o id do vídeo. Sem o id ainda (moderação): `ProviderTemporaryError`, nova tentativa pela escada normal. `FAILED`: sumido. ⚠ Privacidades "amigos" e "seguidores" podem nunca ganhar id público: gastam a escada de cada marco e encerram em T+7d.
- YouTube: os contadores chegam como texto (`"1234"`) e viram número; vídeo ausente de `items` = sumido. Vídeo privado ou não listado do próprio canal continua com estatísticas para o dono do token ⚠.

### Por conta (diária)

| Canônica | TikTok (`GET /v2/user/info/?fields=follower_count`, escopo `user.info.stats`) | YouTube |
| --- | --- | --- |
| `followers` | `follower_count` | `channels?part=statistics&id=<external_id>` → `subscriberCount` (nulo com `hiddenSubscriberCount`; a API arredonda para 3 algarismos significativos ⚠) |
| `reach` (dia) | — | — |
| `views` (dia) | — | YouTube Analytics `reports?ids=channel==MINE&metrics=views&dimensions=day` (escopo `yt-analytics.readonly`), **cinco** últimos dias completos ⚠ |

- O YouTube Analytics fecha o dia no horário do Pacífico, como a Meta: a série diária do canal usa o mesmo "dia da rede" da spec 04 (rótulo do tooltip passa de "dia da Meta" para "dia da rede"). Pede cinco dias em vez de dois porque os dados chegam com até ~72 h de atraso; o upsert por dia completa o que faltava.
- Sem a permissão da Analytics (403 só no relatório), os inscritos da Data API não se perdem: o adapter devolve `{ followers, days: [], permissionMissing: true }`, a coleta grava os inscritos e registra `PERMISSION_MISSING` na `metric_syncs` (alerta de permissão, sem reconexão, MTY-01.3).
- `channel==MINE` vale para o canal do token. Se o grant tiver mais de um canal (contas de marca), o canal conectado é o do token (spec 01, uma conta por grant do Google) ⚠.

### Erros (mapeados para os erros da spec 04)

| Situação | TikTok | YouTube | Vira |
| --- | --- | --- | --- |
| Token recusado | `access_token_invalid`, HTTP 401 | — (401 é temporário, como na publicação: a renovação do token decide a reconexão pelo `invalid_grant`) | `ProviderAuthError` → `NEEDS_REAUTH` (MET-01.5) |
| Sem permissão de métricas | `scope_not_authorized`, `scope_permission_missed` | 403 `insufficientPermissions`, `forbidden` | `InsightsPermissionError` → `PERMISSION_MISSING`, sem mudar a conta (MET-01.6) |
| Limite ou falha da rede | `rate_limit_exceeded`, 429, 5xx | 403 `quotaExceeded`/`rateLimitExceeded`/`userRateLimitExceeded`, 429, 5xx | `ProviderTemporaryError` (MET-01.4) |
| Post sumido | ausente da resposta | ausente de `items`, 404 `videoNotFound` | `InsightsTargetGoneError` (MET-01.7) |

Observação: na conexão (spec 01), `scope_not_authorized` do TikTok vira reconexão. Na coleta, não: a publicação continua funcionando e a conta só ganha o alerta de permissão.

Cota do YouTube: 1 unidade por vídeo e marco, mais 1 do canal e a Analytics (cota própria) por dia. Com ~30 vídeos por mês na agência, ≈ 100 unidades/mês contra 10.000/dia: não disputa com o upload (1.600 por vídeo, spec 02, Regra 13).

### Derivadas

- `engagement` como na spec 04: `likes + comments + shares + saves` (nulos contam 0; os quatro nulos → nulo).
- **Base do engajamento** (nova, decisão 2): `base = reach` quando `reach > 0`; senão `views` quando `views > 0`; senão nula. `engagementRate = engagement ÷ base` por post; no KPI, `Σ engagement ÷ Σ base` só sobre posts com base. Instagram e Facebook continuam com alcance (só caem em visualizações se a Meta não devolver alcance). Tooltip: "Engajamento ÷ alcance (ou ÷ visualizações, nas redes que não informam alcance)".

## 3. Requisitos (EARS)

### MTY-01 — Coleta do post
- MTY-01.1 — QUANDO um destino TikTok ou YouTube chegar a `PUBLISHED` pelo sistema, o sistema DEVE coletar suas métricas pelas regras MET-01.1 a MET-01.8 da spec 04 (marcos, atraso, novas tentativas, reconexão, permissão, post sumido, post apagado).
- MTY-01.2 — O sistema DEVE preencher as métricas canônicas pelo dicionário da seção 2 e deixar nulas as que a rede não oferece.
- MTY-01.3 — SE a rede negar só a permissão de métricas (seção 2, Erros), ENTÃO o sistema NÃO DEVE marcar a conta para reconexão e DEVE registrar `PERMISSION_MISSING`.
- MTY-01.4 — SE o destino TikTok foi publicado como privado (`SELF_ONLY`, id externo que não é id de vídeo), ENTÃO o sistema NÃO DEVE chamar a rede, DEVE encerrar a coleta desse destino e a tabela DEVE mostrar "Sem métricas na rede" no lugar do marco. SE o destino não é privado e o id externo ainda é o `publish_id`, ENTÃO o sistema DEVE obter o id do vídeo pelo status da publicação, coletar por ele e gravá-lo no destino, ou tentar de novo pela escada normal enquanto a rede não o informar.

### MTY-02 — Coleta diária da conta
- MTY-02.1 — O sistema DEVE coletar uma vez por dia de cada conta TikTok `ACTIVE` os seguidores, e de cada canal do YouTube `ACTIVE` os inscritos e as visualizações dos cinco últimos dias completos.
- MTY-02.2 — As regras MET-02.2 e MET-02.3 (uma linha por conta e dia, erros) DEVEM valer para as duas redes.

### MTY-03 — Dashboard, relatórios e melhor horário
- MTY-03.1 — O filtro de redes das Estatísticas, do CSV e da visão da agência DEVE aceitar Instagram, Facebook, TikTok e YouTube, e o PDF mensal DEVE trazer as quatro com o nome em pt-BR.
- MTY-03.2 — A taxa de engajamento (KPI, tabela, ranking, CSV, PDF) DEVE usar a base do engajamento da seção 2; a consistência MET-07.1 DEVE continuar valendo (taxa do KPI igual à calculada dos totais de engajamento e de base).
- MTY-03.3 — O melhor horário (spec 06) DEVE usar o histórico das contas TikTok e YouTube quando houver posts suficientes com base do engajamento, pela mesma regra de LOP-01.2.
- MTY-03.4 — O frescor e os alertas (MET-03.1, MET-03.2) DEVEM considerar as contas TikTok e YouTube filtradas.

### MTY-04 — Acesso, isolamento e limites
- MTY-04.1 — As rotas e as permissões não mudam (MET-08): nenhuma rota nova; os testes de isolamento existentes cobrem os filtros com as redes novas.

### Não funcionais
- MTY-NF1 — Nenhuma chamada real ao TikTok ou ao Google nos testes (bloqueio de rede existente, `network-block.spec.ts`); respostas gravadas em `test/fixtures/social/{tiktok,youtube}/insights-*`.
- MTY-NF2 — Nenhum token em payload de job, log ou resposta (MET-NF3).
- MTY-NF3 — A meta MET-NF2 (≥ 98% com a coleta T+1h até T+24h) DEVE valer também para TikTok e YouTube no teste com o adapter falso.

## 4. Design

### 4.1 Visão geral

Nada de novo no fluxo da spec 04 (seção 4.1): mesmo sweep, mesma fila `metrics`, mesmos jobs `collect-post` e `collect-account`, mesmo `MetricsCollectService` e mesmas tabelas. A entrega é:
1. dois adapters novos em `apps/server/src/integrations/social/insights/` (`tiktok.insights.ts`, `youtube.insights.ts`) com o contrato `SocialInsights`;
2. `InsightsPlatform`/`INSIGHTS_PLATFORMS` e `METRIC_PLATFORMS` com as quatro redes;
3. a base do engajamento num só lugar do shared, usada pelo dashboard, CSV, PDF e melhor horário.

### 4.2 Contratos

- `packages/shared/src/metrics.ts`: `METRIC_PLATFORMS = ['INSTAGRAM','FACEBOOK','TIKTOK','YOUTUBE']`; `engagementBaseOf(reach, views)` e `engagementRateOf(engagement, base)` (a assinatura atual recebe `reach`: passa a receber a base); `METRIC_STAGE_GONE_LABEL = 'Sem métricas na rede'`; tooltip novo da taxa; rótulo "dia da rede".
- `SocialInsights` (server): `platform: InsightsPlatform` com as quatro; `accountMetrics(credentials, since, until)` (TikTok devolve `days: []`; YouTube devolve as visualizações em `views` e `reach: null`) ganha `permissionMissing?: boolean` no resultado (YouTube sem a Analytics). `postMetrics(credentials, externalId, format, target?)` recebe `{ privateVideo }` (TikTok `SELF_ONLY`, lido das `options` do destino; nunca token) e pode devolver `resolved: { externalId, permalink }` (TikTok: `publish_id` resolvido), que a coleta grava no destino. A janela do YouTube vem de `lastCompleteMetaDays(now, 5)` (o dia do Pacífico é o mesmo): o `collect.service` pergunta ao adapter quantos dias pedir (`readonly dailyWindowDays: number`: Meta 2, YouTube 5, TikTok 0 = só seguidores).
- Rede sem app configurado neste ambiente (`InsightsNotConfiguredError`): a coleta pede o adapter antes do token (não renova token à toa) e espera muito: destino com `next_attempt_at` + 24 h, conta com `next_run_at` no próximo 06:00 local, `last_error = TEMPORARY` com `last_error_at`; nada de escada.
- `InsightsRegistry`: TikTok com o app do TikTok configurado (`TIKTOK_CLIENT_KEY`/`SECRET`), YouTube com o do Google (`GOOGLE_CLIENT_ID`/`SECRET`), como os publishers; com `NODE_ENV=test`, o falso nas quatro.
- Credenciais: `GrantTokensService.getCredentials` (já renova os tokens do TikTok e do Google para a publicação).
- HTTP: o cliente de `integrations/social/http.ts` com o nome da operação (`tt_video_query`, `tt_user_stats`, `yt_video_stats`, `yt_channel_stats`, `yt_analytics_views`) para os logs, sem token.

### 4.3 Dados

Sem tabela nova. Migration `<timestamp>_metricas_tiktok_youtube`:
- troca o índice parcial do sweep em `post_targets` (`published_at`) de `platform IN ('INSTAGRAM','FACEBOOK')` para as quatro redes (`DROP INDEX` + `CREATE INDEX`, sem perda de dado);
- nada de RLS nem grant novo (`crm_system` já lê `platform` e `published_at`).

`data-model.md`: a linha do índice e o Changelog.

### 4.4 Consultas (`metrics.service.ts`, `metrics-csv.ts`, `best-times.service.ts`, PDF)

- A CTE base ganha `base` (`CASE WHEN reach > 0 THEN reach WHEN views > 0 THEN views END`); `engagement_rate = engagement / base`; o total usa `sum(engagement) FILTER (WHERE base > 0)` e `sum(base)`. A linha de total e o KPI continuam saindo da mesma CTE (MET-07).
- Melhor horário: `m.reach > 0` vira "base > 0" e a taxa usa `engagementRateOf(engagementOf(row), engagementBaseOf(row.reach, row.views))`.
- PDF: rótulos das quatro redes; CSV: a coluna "Taxa de engajamento" segue a base (sem coluna nova).

### 4.5 Web

- Filtro de redes com as quatro (ícones já existentes do composer); "—" nas colunas nulas, como hoje.
- Linha de destino encerrado sem nenhuma coleta: "Sem métricas na rede" no lugar de "Aguardando primeira coleta". A linha da tabela (`MetricsPostItem`) ganha `done?: boolean` (`post_metrics.done`), preenchido pela tarefa 4; `stage` nulo com `done` = "Sem métricas na rede".
- Tooltip da taxa e o rótulo "dia da rede" vindos do shared.
- Série diária: o seletor da linha tem "Seguidores", "Alcance da conta" e "Visualizações da conta" (`accountViews`, do YouTube), as duas últimas com o rótulo `METRIC_NETWORK_DAY_LABEL`; a tabela acessível ganha a coluna "Visualizações da conta" e a nota abaixo dela cobre alcance e visualizações. Dia sem valor fica como lacuna, sem interpolar (MET-05.2).
- PDF mensal: o gráfico "Alcance e visualizações diárias da conta" mostra as duas séries em barras lado a lado, com legenda (`dailyReach` e `dailyViews` do `reports.service`); "Sem dados diários da conta neste mês" só quando faltam as duas.

### 4.6 Testes

- Contrato dos adapters contra respostas gravadas (um teste por linha das tabelas da seção 2, inclusive erros e o TikTok privado).
- Integração: sweep e coleta com contas TikTok e YouTube (adapter falso), base do engajamento e consistência KPI × tabela com as quatro redes, melhor horário com histórico TikTok, MET-NF2 estendida (MTY-NF3), isolamento com filtro `platforms=TIKTOK,YOUTUBE`.
- Web: filtro com quatro redes, "Sem métricas na rede".

## 5. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(metricas): <resumo> [IDs]`. **Onda 1** em paralelo (três agentes); **onda 2** em paralelo, depois da 1; **onda 3** fecha. Os contratos de 4.2 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1 (em paralelo)
- [x] 1. **Shared e schema**
  - `METRIC_PLATFORMS` com as quatro, `engagementBaseOf`/`engagementRateOf`, rótulos e tooltip (4.2); migration do índice (4.3) e `data-model.md`; testes do shared.
  - _Requisitos: MTY-03.1, MTY-03.2_
- [x] 2. **Adapter do TikTok**
  - `tiktok.insights.ts`, fixtures, testes de contrato (seção 2), TikTok privado sem chamada.
  - _Requisitos: MTY-01.2, MTY-01.3, MTY-01.4, MTY-02.1, MTY-NF1, MTY-NF2_
- [x] 3. **Adapter do YouTube**
  - `youtube.insights.ts` (Data API + Analytics), fixtures, testes de contrato (seção 2).
  - _Requisitos: MTY-01.2, MTY-01.3, MTY-02.1, MTY-NF1, MTY-NF2_

### Onda 2 (em paralelo, depois da 1)
- [x] 4. **Coleta e consultas no servidor**
  - `INSIGHTS_PLATFORMS` e registro com as quatro, `dailyWindowDays` no `collect.service`, sweep, CTE com a base, CSV, PDF, melhor horário; testes de integração de 4.6.
  - _Requisitos: MTY-01.1, MTY-01.4, MTY-02.1, MTY-02.2, MTY-03.1–03.4, MTY-04.1, MTY-NF3_
- [x] 5. **Web**
  - Filtro com quatro redes, "Sem métricas na rede", tooltip e rótulo do shared; testes.
  - _Requisitos: MTY-01.4, MTY-03.1, MTY-03.2_

### Onda 3
- [x] 6. **Fechamento**
  - Verificação completa, revisão de código, roteiro de sandbox de TikTok e YouTube em `docs/testes/metricas-sandbox.md`, status desta spec e do `README.md`.
  - _Requisitos: MTY-NF1, MTY-NF3_
- [ ] 7. **Validação em sandbox** (depende dos apps de teste do TikTok e do Google; não bloqueia o fechamento, como a tarefa 9 da spec 04)
  - Conferir os itens ⚠ da seção 2 com uma conta de teste de cada rede.
  - _Requisitos: MTY-01.2, MTY-02.1_

## 6. Decisões para o dono aprovar

1. **Escopo:** coleta de post e de conta do TikTok e do YouTube com as regras da spec 04, e as quatro redes em Estatísticas, CSV, PDF, visão da agência e melhor horário. Sem posts nativos, sem tempo de exibição, sem demografia.
2. **Base do engajamento:** onde a rede não informa alcance (TikTok, YouTube), a taxa de engajamento usa as visualizações. Sem isso, as duas redes ficariam sempre com taxa "—" e sem melhor horário próprio. Instagram e Facebook continuam com o alcance.
3. **YouTube só com a Data API por vídeo:** visualizações, curtidas e comentários; compartilhamentos ficam "—". A Analytics por vídeo daria compartilhamentos, mas com 1 a 3 dias de atraso e uma chamada a mais por marco.
4. **Série diária:** TikTok só tem seguidores (a API não dá alcance nem visualizações diárias da conta); YouTube tem inscritos e visualizações diárias, no dia do Pacífico, rotulado "dia da rede", como a Meta.
5. **TikTok privado:** vídeo publicado como "só eu" não tem métricas; aparece como "Sem métricas na rede".

## Changelog

| Data | Mudança |
| --- | --- |
| 15/12/2026 | Versão inicial em modo entrega (adapters TikTok e YouTube, quatro redes nas estatísticas, base do engajamento). |
| 15/12/2026 | Aprovada pelo dono, com as cinco decisões da seção 6. |
| 15/12/2026 | Tarefa 2 (adapter do TikTok): `dailyWindowDays` no contrato `SocialInsights` (Meta 2, TikTok 0; o falso segue a rede); HTTP 401 sem código conhecido vira `ProviderAuthError` `AUTH_ERROR` e outros 4xx sem código, temporário (a seção 2 não fixava); vídeo fora da resposta inclui vídeo de outro perfil (o TikTok só devolve vídeos do dono do token). |
| 15/12/2026 | Tarefa 3 (adapter do YouTube): `dailyWindowDays` no contrato (Meta 2 nos adapters e no falso, que segue a rede: YouTube 3, TikTok 0); 401 vira `ProviderAuthError` (`AUTH_ERROR`) como na seção 2, embora a publicação e a conexão tratem 401 do Google como temporário; além da seção 2: canal ausente de `items` vira `ProviderAuthError` (`ACCOUNT_UNAVAILABLE`, como na conexão), relatório da Analytics recusado com 400 mantém os inscritos com os dias vazios (regra do Facebook para métrica recusada), e dia ainda sem linha na Analytics fica fora da resposta (a próxima coleta completa). |
| 15/12/2026 | Merge das tarefas 2 e 3: o 401 do YouTube na coleta passa a temporário (`ProviderTemporaryError`), como na publicação e na verificação da spec 01; a reconexão fica com a renovação do token (`invalid_grant`). Tabela de erros da seção 2 ajustada. |
| 15/12/2026 | Tarefa 1: além de 4.2, o shared exporta `METRIC_NETWORK_DAY_LABEL` ("Dia da rede (horário do Pacífico)") para o rótulo do dia da rede, que hoje fica só no web; o melhor horário já usa a base (`m.views` no SELECT e `reach > 0 OR views > 0`), mudança mínima para compilar. |
| 15/12/2026 | Tarefa 5 (web): `MetricsPostItem` do shared ganha `done?: boolean` (a linha não dizia se a coleta estava encerrada; a tarefa 4 preenche no servidor, opcional até lá); o rótulo "dia da rede" também aparece abaixo da tabela da série diária (o tooltip do gráfico não é acessível a leitor de tela); textos de estado vazio genéricos ("Conecte uma rede social…", "Nenhuma conta conectada.") e o resumo do relatório mensal cita as quatro redes. A visão da agência não tem filtro de redes na tela (consulta todas). |
| 15/12/2026 | Tarefa 4 (servidor): `INSIGHTS_PLATFORMS` e registro com as quatro redes (TikTok com `TIKTOK_CLIENT_KEY`/`SECRET`, YouTube com `GOOGLE_CLIENT_ID`/`SECRET`); a coleta diária pede `lastCompleteMetaDays(now, adapter.dailyWindowDays)` (com 0 a janela fica vazia e a chamada traz só os seguidores; sai a constante `ACCOUNT_METRIC_DAYS`); CTE com `base` e totais `Σ engajamento ÷ Σ base` só dos posts com base; a tabela preenche `done` (`coalesce(post_metrics.done, false)`; o campo `done?` do shared criado pela tarefa 5 fica como está); PDF com o `PLATFORM_LABELS` do shared e rodapé "dados de Instagram, Facebook, TikTok e YouTube"; a visão da agência segue sem filtro de redes (usa as quatro pelo padrão do `MetricsService`). MTY-NF3 medido com 120 destinos TikTok/YouTube, sweep e worker reais e falhas temporárias no meio (100% coletados até T+24h); a medição MET-NF2 com 1.000 destinos da spec 04 continua pendente. |
| 15/12/2026 | Revisão de código (servidor): (A) TikTok com `publish_id` só encerra sem chamada quando o destino é `SELF_ONLY`; não privado consulta o status do `publish_id`, coleta pelo id do vídeo e o grava no destino (com o `share_url` sem query como link), ou tenta de novo pela escada enquanto está em moderação; `postMetrics` ganha `target?: { privateVideo }` e o resultado `resolved?`. (B) YouTube sem a permissão da Analytics mantém os inscritos (`permissionMissing` no resultado) e a coleta registra `PERMISSION_MISSING`, sem reconexão. (C) rede sem app configurado: adapter pedido antes do token, espera de 24 h no destino e próximo 06:00 local na conta, `TEMPORARY` (antes repetia a cada ciclo do sweep); resultado `NOT_CONFIGURED`. (D) janela diária do YouTube de 3 para 5 dias (a Analytics atrasa até ~72 h); MTY-01.4 e MTY-02.1 com o texto ajustado. |
| 15/12/2026 | Revisão: visualizações diárias da conta na tela e no PDF. O servidor já devolvia `accountViews` na série diária, mas o web só mostrava seguidores e alcance, e o PDF só o alcance (sub-conta só com YouTube via "Sem dados de alcance neste mês"). Seletor e tabela com "Visualizações da conta"; PDF com as duas séries e o texto de vazio "Sem dados diários da conta neste mês" (seção 4.5). |
| 15/12/2026 | Tarefa 6 concluída (a 7, validação em sandbox, fica pendente dos apps de teste do TikTok e do Google, como a tarefa 9 da spec 04). Verificação completa antes das correções da revisão: lint, format, typecheck e build verdes; shared 955, web 582, server unit 539, integração 1588/1588, E2E 20/20. Revisão de código: cinco achados corrigidos (visualizações diárias da conta na tela e no PDF; TikTok com `publish_id` resolvido pelo status quando não é privado; inscritos do YouTube mantidos sem a Analytics; rede sem app com espera de 24 h; janela do YouTube de 5 dias). Depois das correções: typecheck, lint, format, server unit 546, web 583 e as integrações afetadas (métricas, relatórios, visão da agência, melhor horário, RLS de métricas, jobs por tenant e privilégios) verdes, exceto o `[REL-NF2]` (CSV de 10.000 linhas em até 5 s), que estoura só com 12 arquivos de integração em paralelo e passa sozinho (3/3) e na suíte completa: disputa de máquina, não regressão (a base do engajamento é uma expressão por linha, sem junção nova). |
