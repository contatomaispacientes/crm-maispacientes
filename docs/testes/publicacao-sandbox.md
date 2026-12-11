# Publicação — conferências manuais com as redes (spec 02)

Feitas só com apps de teste e contas da própria agência, nunca com contas de clientes (AGE-NF8).

## Tarefa 12 — Instagram (Content Publishing API)

**Estado: pendente.** O app da Meta ainda não existe (`docs/integrations/revisoes-plataformas.md`).

Pré-requisitos: as conferências da tarefa 5 da spec 01 (`conexoes-sandbox.md`); `STORAGE_PUBLIC_ENDPOINT` acessível pela internet (a Meta baixa a mídia pelo link assinado, AGE-07.6); uma conta profissional conectada por cada caminho (Login do Facebook e Unified Login).

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Foto JPEG pelos dois caminhos | `PUBLISHED`, `external_id` igual ao id da mídia no app, `permalink` abre o post | | |
| 2 | Carrossel com 2 imagens e 1 vídeo | Um post com os 3 itens, legenda no pai | | |
| 3 | Reel de 10 s | Publicado como reel; espera de `IN_PROGRESS` → `FINISHED` dentro de 5 min | | |
| 4 | Preparação antecipada (agendar para daqui a 5 min) | Container criado antes do horário e reaproveitado (um só `POST /media`) | | |
| 5 | `content_publishing_limit` | `quota_usage` e `config.quota_total` (anotar o total: a regra usa 50) | | |
| 6 | Imagem PNG renomeada para `.jpg` ou proporção 3:1 | `FAILED` com `MEDIA_REJECTED`; anotar o código e o subcódigo | | |
| 7 | Legenda com 31 hashtags (forçando pela API, sem a validação) | Anotar o código e o subcódigo | | |
| 8 | `verify` depois de derrubar o worker logo após o `media_publish` | `PUBLISHED` com o id e o link achados na lista de mídias | | |

Se algum resultado divergir, parar e atualizar o design (tabela de regras ou Regra 7b) e o mapa de subcódigos de `instagram.publisher.ts`. Trocar as fixtures de `apps/server/test/fixtures/social/instagram/` pelas respostas reais, sem tokens nem ids de clientes.

## Tarefa 13 — Página do Facebook

**Estado: pendente.** O app da Meta ainda não existe.

Pré-requisitos: uma Página de teste conectada (spec 01) com `pages_manage_posts`; `STORAGE_PUBLIC_ENDPOINT` acessível pela internet.

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Texto | `PUBLISHED`, `external_id` `{page}_{post}`, link abre o post | | |
| 2 | Texto com link | Prévia do link no post | | |
| 3 | Uma foto e três fotos | Um post com as fotos; nenhuma foto solta na Página | | |
| 4 | Vídeo MP4 de 30 s (`graph-video.facebook.com`, `file_url`) | Vídeo na Página; anotar se o `permalink_url` vem relativo | | |
| 5 | Campos de `published_posts` (`message`, `permalink_url`) e o filtro `since` | Presentes e respeitados (a verificação depende deles) | | |
| 6 | Imagem PNG de 5 MB (forçando pela API) e o mesmo texto duas vezes seguidas | Anotar os códigos (a regra usa 324 e 506) | | |

Se algum resultado divergir, parar e atualizar o design e o mapa de códigos de `facebook.publisher.ts`. Trocar as fixtures de `apps/server/test/fixtures/social/facebook/` pelas respostas reais.

## Tarefa 14 — TikTok (Content Posting API, Direct Post)

**Estado: pendente.** O app do TikTok ainda não existe (sem auditoria, só `SELF_ONLY`).

Pré-requisitos: perfil de teste **privado** conectado (spec 01) com `video.publish`; app com o produto Content Posting API e Direct Post habilitado.

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | `creator_info` do perfil | `privacy_level_options` só com `SELF_ONLY` (app sem auditoria) e `max_video_post_duration_sec` | | |
| 2 | Vídeo MP4 de 30 s e 3 MB, `SELF_ONLY` | `PUBLISHED`; anotar se `publicaly_available_post_id` vem vazio (então `external_id` = `publish_id`) | | |
| 3 | Vídeo de 25 MB (três partes, a última com 15 MB) | Respostas 206, 206 e 201; vídeo íntegro no perfil | | |
| 4 | Privacidade `PUBLIC_TO_EVERYONE` forçada pela API | `FAILED` com `PRIVACY_NOT_ALLOWED`; anotar o `error.code` | | |
| 5 | `verify` depois de derrubar o worker logo após a última parte | `PUBLISHED` (ou `IN_PROGRESS` até terminar) pelo `status/fetch` | | |
| 6 | Arquivo que não é vídeo renomeado para `.mp4` | `FAILED` com `MEDIA_REJECTED`; anotar o `fail_reason` | | |

Se algum resultado divergir, parar e atualizar o design e os mapas de `tiktok.publisher.ts`. Trocar as fixtures `publish-*` de `apps/server/test/fixtures/social/tiktok/` pelas respostas reais.

## Tarefa 15 — YouTube (Data API v3, upload resumível)

**Estado: pendente.** O projeto do Google Cloud ainda não existe. Sem auditoria, os vídeos enviados pela API ficam privados.

Pré-requisitos: canal de teste conectado (spec 01) com `youtube.upload`; YouTube Data API v3 ativada no projeto.

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Vídeo MP4 de 30 s e 3 MB, `PRIVATE`, com título, descrição, tags e "feito para crianças" = não | `PUBLISHED`; id e link `watch?v=` abrem o vídeo; metadados conferem no YouTube Studio | | |
| 2 | Vídeo de 20 MB (três partes de 8 MB, a última com 4 MB) | Respostas 308, 308 e 201; vídeo íntegro | | |
| 3 | Derrubar o worker no meio do upload | Nova tentativa consulta a sessão (308 com `Range`) e continua do byte seguinte; um vídeo só no canal | | |
| 4 | Derrubar o worker logo após a última parte | `verify` acha a sessão completa e marca `PUBLISHED` com o id | | |
| 5 | `PUBLIC` com o projeto sem auditoria | Anotar se o vídeo fica bloqueado como privado e qual `privacyStatus` volta na resposta | | |
| 6 | Esgotar a cota (ou simular com cota baixa no console) | 403 `quotaExceeded` vira nova tentativa (`RETRYING`), não recusa | | |

Se algum resultado divergir, parar e atualizar o design e os mapas de `youtube.publisher.ts`. Trocar as fixtures `publish-*` de `apps/server/test/fixtures/social/youtube/` pelas respostas reais.
