# Respostas da Graph API para publicar na Página do Facebook (spec 02, tarefa 13)

Montadas a partir da documentação da Meta (v27.0, conferida em 11/12/2026), com ids fictícios.
**Não são gravações reais**: a conferência manual em sandbox da tarefa 13 troca o que divergir,
sobretudo os códigos de recusa (`publish-errors.json`) e os campos de `published_posts`, que a
referência não detalha.

## Primeiro comentário (spec 03, tarefa 3)

`comment-*.json`: criação, listagem e erros do comentário, também montados a partir da documentação
da Meta com ids fictícios. A conferência em sandbox da tarefa 19 da spec 03 troca o que divergir, sobretudo
os códigos de `comment-errors.json`.

## Métricas (spec 04, tarefa 3)

`insights-*.json`: insights do post e da conta e os erros das chamadas de métricas, **montados a partir
da documentação da Meta** (v27.0, 14/12/2026) com ids fictícios. **Não são gravações reais**: os nomes
marcados ⚠ na seção 2 da spec 04 (`views`, `post_media_view`, `post_total_media_view_unique`,
`page_media_view`, `page_total_media_view_unique`, `metric_type=total_value`) e os códigos de
`insights-errors.json` são conferidos pelo roteiro `docs/testes/metricas-sandbox.md` (tarefa 9), que
troca o que divergir.

## Histórico (spec 15, tarefa 3)

`history-posts.json`: páginas de `/{page-id}/published_posts` com `attachments{media_type,type}` (foto,
vídeo, álbum, link e post sem anexo), montadas a partir da documentação da Meta (v27.0, 22/12/2026) com
ids fictícios. Conferidas no roteiro `docs/testes/historico-sandbox.md` (tarefa 7).
