# Métricas — conferências manuais com a Meta (spec 04, tarefa 9)

Feitas só com o app de teste e contas da própria agência, nunca com contas de clientes (MET-NF4). Conferem os itens ⚠ da seção 2 da spec 04, que o adapter (`apps/server/src/integrations/social/insights/`) usa a partir da documentação da Meta (Graph `v27.0`), sem gravação real.

**Estado: pendente.** O app da Meta ainda não existe (`docs/integrations/revisoes-plataformas.md`). Não bloqueia o merge.

Pré-requisitos: as conferências da spec 01 (`conexoes-sandbox.md`) e da spec 02 (`publicacao-sandbox.md`, tarefas 12 e 13); uma conta profissional do Instagram e uma Página de teste conectadas, com `instagram_manage_insights`, `read_insights` e `pages_read_engagement`; para cada uma, posts publicados pelo sistema há mais de 24 h (foto, carrossel, Reel; no Facebook, texto, foto, link e vídeo) com algumas curtidas, comentários e compartilhamentos de contas de teste.

Como chamar: Graph API Explorer com o token da Página (ou `curl` com `appsecret_proof`). **Não colar tokens neste arquivo nem em issues**; anotar só nomes de métricas, códigos e formatos.

## Instagram

| # | Chamada | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | `GET /{ig-media-id}/insights?metric=views,reach,likes,comments,shares,saved` numa foto | `data[]` com os seis nomes, `period=lifetime`, `values[0].value` numérico | | |
| 2 | A mesma chamada num carrossel e num Reel | Os seis nomes aceitos (`views` no feed e no carrossel é o item ⚠ principal) | | |
| 3 | A mesma chamada com `impressions` no lugar de `views` | Recusada com `#100` sem subcódigo (anotar a mensagem): confirma o fallback | | |
| 4 | `GET /{ig-media-id}?fields=like_count,comments_count,insights.metric(reach)` | Contagens e `insights.data[0]` com `reach` (resposta do fallback) | | |
| 5 | Chamada 1 numa mídia apagada no app | `#100` com `error_subcode` 33 (o adapter para de coletar, MET-01.7) | | |
| 6 | `GET /{ig-user-id}?fields=followers_count` | Número igual ao do app | | |
| 7 | `GET /{ig-user-id}/insights?metric=reach,views&period=day&metric_type=total_value&since=<00:00 do Pacífico>&until=<+24 h>` | `total_value.value` por métrica; anotar se `since`/`until` fora da meia-noite do Pacífico mudam o valor | | |
| 8 | A chamada 7 para o dia de ontem, comparada com o painel do app | Alcance e visualizações do dia batem (anotar a diferença e o fuso do dia) | | |
| 9 | Chamada 1 com um token sem `instagram_manage_insights` (remover a permissão no app) | `#10` ou `#200` (o adapter registra `PERMISSION_MISSING` sem derrubar a conta, MET-01.6) | | |
| 10 | Conta com menos de 100 seguidores | Anotar se a chamada 7 é recusada e com qual código | | |

## Facebook (Página)

| # | Chamada | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | `GET /{page-post-id}?fields=shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),insights.metric(post_media_view,post_total_media_view_unique)` | Contagens e os dois insights `lifetime`; `post_media_view` e `post_total_media_view_unique` são os itens ⚠ (substitutas de `post_impressions*`) | | |
| 2 | A chamada 1 num post nunca compartilhado | Sem o campo `shares` (o adapter conta 0); anotar se vier `{count: 0}` | | |
| 3 | A chamada 1 num vídeo publicado pelo sistema (`external_id` gravado) | Anotar se o id gravado é o do post (`{page}_{post}`) ou o do vídeo, e se os insights respondem | | |
| 4 | A chamada 1 com `post_impressions` | Recusada com `#100` (confirma o fallback) | | |
| 5 | A chamada 1 num post apagado na Página | `#100` com `error_subcode` 33 | | |
| 6 | `GET /{page-id}?fields=followers_count` | Número igual ao da Página | | |
| 7 | `GET /{page-id}/insights?metric=page_total_media_view_unique,page_media_view&period=day&since=&until=` (dois dias) | Dois `values` por métrica com `end_time` na meia-noite do Pacífico do dia seguinte (o adapter grava o dia anterior ao `end_time`) | | |
| 8 | A chamada 7 sem `read_insights` | `#10` ou `#200` | | |

## Coleta pelo sistema

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Publicar um post IG e um FB pelo sistema e esperar T+1h | `post_metrics` com `stage = T1H` e os valores do app (±5%) | | |
| 2 | Dia seguinte, depois das 06:00 locais | `account_metrics_daily` com seguidores de hoje e alcance/visualizações dos dois dias da Meta anteriores | | |
| 3 | Logs do worker durante as coletas | Nenhum token, `appsecret_proof` nem URL completa (MET-NF3) | | |

Consulta para o MET-NF2 e o MTY-NF3 em produção (destinos publicados nos últimos 30 dias com a coleta T+1h feita até T+24h):

```sql
select count(*) filter (where s.collected_at <= t.published_at + interval '24 hours')::float / nullif(count(*), 0)
from post_targets t
left join post_metric_snapshots s on s.target_id = t.id and s.stage = 'T1H'
where t.status = 'PUBLISHED' and t.platform in ('INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE')
  and t.published_at between now() - interval '30 days' and now() - interval '24 hours';
```

Se algum resultado divergir, parar e atualizar a seção 2 da spec 04 (e o Changelog), os nomes em `instagram.insights.ts`/`facebook.insights.ts` e o mapa `insightsErrorMap` de `social-insights.ts`. Trocar as fixtures `apps/server/test/fixtures/social/{instagram,facebook}/insights-*.json` pelas respostas reais, sem tokens nem ids de clientes.

## TikTok (spec 10, tarefa 7)

Conta de teste do TikTok autorizada no app de sandbox, com `video.list` e `user.info.stats`. Nunca contas de clientes.

| # | Chamada | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | `POST /v2/video/query/?fields=id,view_count,like_count,comment_count,share_count` com `{"filters":{"video_ids":["<id>"]}}` num vídeo publicado pelo sistema | Um item em `data.videos` com os quatro contadores iguais aos do app | | |
| 2 | A chamada 1 pedindo também `collect_count` | ⚠ Anotar se o campo existe (hoje `saves` fica nulo) | | |
| 3 | A chamada 1 num vídeo apagado | `data.videos` vazio (o adapter encerra a coleta) | | |
| 4 | Publicar como "Somente eu" (`SELF_ONLY`) e olhar o `external_id` gravado | O `publish_id` (não só dígitos); a tabela mostra "Sem métricas na rede" | | |
| 5 | `GET /v2/user/info/?fields=follower_count` | Número igual ao do perfil | | |
| 6 | A chamada 5 com um token sem `user.info.stats` | `scope_not_authorized` (vira alerta de permissão, a conta não vai para reconexão) | | |

## YouTube (spec 10, tarefa 7)

Canal de teste autorizado no projeto do Google, com `youtube.readonly` e `yt-analytics.readonly`.

| # | Chamada | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | `GET youtube/v3/videos?part=statistics&id=<id>` num vídeo publicado pelo sistema | `viewCount`, `likeCount`, `commentCount` como texto, iguais aos do Studio | | |
| 2 | A chamada 1 num vídeo privado ou não listado do canal | ⚠ Estatísticas presentes para o dono do token | | |
| 3 | A chamada 1 num vídeo apagado | `items` vazio | | |
| 4 | `GET youtube/v3/channels?part=statistics&id=<canal>` | ⚠ `subscriberCount` exato ou arredondado (3 algarismos)? Anotar; `hiddenSubscriberCount` num canal que oculta | | |
| 5 | `GET youtubeanalytics/v2/reports?ids=channel==MINE&metrics=views&dimensions=day&startDate=&endDate=` (cinco últimos dias) | ⚠ Linhas por dia do Pacífico; anotar quantos dias de atraso até aparecer o dia | | |
| 6 | Com uma conta de marca (vários canais no mesmo login) | ⚠ `channel==MINE` devolve o canal conectado | | |
| 7 | Cota no console do Google depois de um dia de coleta | Poucas unidades (1 por vídeo e marco, 1 do canal) | | |

Se algum resultado divergir, atualizar a seção 2 da spec 10 (e o Changelog), `tiktok.insights.ts`/`youtube.insights.ts` e as fixtures `apps/server/test/fixtures/social/{tiktok,youtube}/insights-*.json` com as respostas reais, sem tokens nem ids de clientes.
