# Respostas da Content Publishing API do Instagram (spec 02, tarefa 12)

Montadas a partir da documentação da Meta (v27.0, conferida em 11/12/2026), com ids fictícios.
**Não são gravações reais**: a conferência manual em sandbox da tarefa 12 troca o que divergir,
sobretudo os subcódigos de erro (`publish-errors.json`), que a documentação lista sem exemplos completos.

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

`history-media.json`: páginas de `/{ig-user-id}/media` (com `paging.next` e `cursors.after`), a última
página sem `next`, o erro `#100/2108006` de mídia anterior à conta profissional e a resposta só com
`like_count`/`comments_count`. Montados a partir da documentação da Meta (v27.0, 22/12/2026) com ids
fictícios; o subcódigo `2108006` é ⚠ e conferido no roteiro `docs/testes/historico-sandbox.md` (tarefa 7).

## Colaboração (spec 16, tarefa 3)

`collab-collaborators.json`: resposta de `GET /{ig-media-id}/collaborators?fields=id,username,invite_status`,
montada a partir da documentação da Meta (v27.0, 23/12/2026) com ids fictícios. A documentação lista só
`Accepted` e `Pending` (e o exemplo traz o erro de digitação `Accpeted`, mantido aqui para provar o
`UNKNOWN`); `Declined` e as maiúsculas variadas são suposições. Conferir no roteiro
`docs/testes/colaboracao-sandbox.md` (tarefa 6 da spec 16), que troca o que divergir.
