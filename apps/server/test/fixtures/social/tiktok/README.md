# Respostas da API v2 do TikTok (Login Kit para Web)

Montadas a partir da documentação do TikTok for Developers (consultada em 09/12/2026), com ids e
tokens fictícios. **Não são gravações reais**: a validação em sandbox da tarefa 19 troca o que divergir
(em especial se o app Web passar a exigir PKCE e o formato de `scope`).

## Publicação (Content Posting API, `publish-*`)

`publish-creator-info.json`, `publish-init.json`, `publish-status.json` (um corpo por estado do
`status/fetch`) e `publish-errors.json` (um corpo por `error.code`), montados a partir da
documentação do Content Posting API (Direct Post, consultada em 11/12/2026). O id do vídeo vem como
inteiro acima de 2^53 (`publicaly_available_post_id`, com a grafia da API). Também fictícios: a
conferência em sandbox (`docs/testes/publicacao-sandbox.md`) troca o que divergir.

## Métricas (`insights-*`, spec 10)

`insights-video.json` (`POST /v2/video/query/` com o vídeo), `insights-video-empty.json` (vídeo fora
da resposta: apagado ou de outro perfil), `insights-user.json` (`GET /v2/user/info/?fields=follower_count`)
e `insights-errors.json` (um corpo por `error.code`), montados a partir da documentação da Display
API (consultada em 15/12/2026). Fictícios: a conferência em sandbox (tarefa 7 da spec 10) troca o que divergir.

## Histórico (spec 15, tarefa 3)

`history-videos.json`: páginas de `POST /v2/video/list/` (com `cursor` e `has_more`), montadas a partir
da documentação do TikTok (22/12/2026) com ids fictícios. Conferidas no roteiro
`docs/testes/historico-sandbox.md` (tarefa 7).
