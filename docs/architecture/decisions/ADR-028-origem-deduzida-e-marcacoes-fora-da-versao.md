# ADR-028 — Origem do post deduzida das colunas; categoria e tags como marcação fora da versão

**Status:** Aceito · 17/12/2026 · Spec 12 (aprovada pelo usuário em modo entrega)

## Contexto
A spec 12 traz categorias, tags e a **origem** do post (Composer, Importação CSV, Recorrente, Fila) como dimensões de filtro e de "Desempenho por". Havia duas perguntas:

1. Gravar a origem numa coluna nova (`posts.origin`) ou deduzi-la do que já existe.
2. Tratar categoria e tags como conteúdo do post (passando pela versão, pela concorrência otimista, pela aprovação e pelas travas do motor depois do envio) ou como marcação interna.

## Decisão
- **Origem deduzida, nunca gravada.** Uma expressão única do servidor (`postOriginSql`, montada com `Prisma.sql`, nunca texto cru): `CASE WHEN queue_id IS NOT NULL THEN 'QUEUE' WHEN series_id IS NOT NULL THEN 'RECURRING' WHEN import_id IS NOT NULL THEN 'CSV' ELSE 'COMPOSER' END`. A mesma regra existe em `postOriginOf` no `packages/shared`, para o web e os testes. A precedência segue a spec: Fila, Recorrente, Importação CSV, Composer.
- **Categoria e tags são marcação, não conteúdo.** `posts.category_id` e `post_tag_links` mudam por rotas próprias (`PUT posts/:postId/labels`, `PUT queues/:queueId/items/:itemId/labels`, ações em massa `SET_CATEGORY`/`ADD_TAGS`) que travam o post mas **não** mudam `version`, `updated_by`, a aprovação nem o "mexido" da fila (FIL-04.3), e não são recusadas depois do envio ou da publicação (CAT-03.2).
- **Unicidade sem acentos nem maiúsculas por `name_key`.** O service grava `name_key = labelKey(name)` (do `packages/shared`, a mesma função que casa os nomes do CSV); o banco garante o único (`location_id`, `name_key`). Sem extensão `unaccent` nem índice funcional.
- **Paleta fixa** (`category_color`, 8 cores) em vez de cor livre: legível, acessível e com o mesmo tom no web e no PDF.
- **Sem dependências novas.**

## Consequências
- Posts antigos já aparecem com a origem certa, sem migration de dados; uma origem nova (ex.: "Publicação nativa") exige coluna ou regra nova na expressão e em `postOriginOf`, juntas.
- O filtro por origem é uma condição sobre três colunas já existentes em `posts`; não ganha índice próprio (o filtro anda junto com o período e a sub-conta, que já têm índice).
- Como a marcação fica fora da versão, editar o post no composer (`PATCH` com `version`) e mudar categoria ou tags em paralelo não conflitam; o composer salva a marcação na hora, sem passar pelo "Salvar".
- Séries e filas copiam `category_id` e os links do modelo oculto na mesma transação que criam o post; mudar a marcação de um item da fila propaga aos posts futuros não enviados do item (CAT-03.3).
