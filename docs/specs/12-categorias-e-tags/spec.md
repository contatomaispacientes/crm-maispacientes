# 12 — Categorias, tags e origem (modo entrega) · Spec

> Status: **Implementado** (17/12/2026; aprovado em 16/12/2026, modo entrega) · Prefixo: `CAT` · Depende de: 03 (Composer e calendário), 04 (Métricas), 06 (Recorrência e CSV), 07 (Relatórios), 11 (Filas) · Marco: M7 (terceira entrega do loop)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez.

## 1. Contexto e escopo

Organiza o conteúdo da sub-conta e responde "que tipo de post funciona melhor para este cliente?". A agência marca cada post com uma **categoria** (ex.: "Dica de saúde", "Institucional", "Depoimento") e com **tags** livres (ex.: "cardiologia", "campanha-novembro"). As Estatísticas ganham quebras por categoria, tag, **origem** (composer, CSV, recorrente, fila) e formato. Isso fecha a lacuna S6 da referência e completa o O5.

Referência: seções 10.1.1 (filtros por categoria; "Categoria social" e "Tags sociais" nas opções do composer), 10.1.2 (G2: trocar categoria em massa), 10.1.3 (post com categoria, tags e origem), 10.1.6 (cartão com a cor da categoria e a origem), item 4 de "lacunas" (origem como dimensão filtrável) e 10.2.2 (S6: quebras por categoria, formato e origem) de `docs/reference/spec-gestao-marketing-crm.md`.

**Entra:**
- **Categorias** por sub-conta: nome e cor (paleta fixa), arquivar e apagar. Um post tem no máximo uma categoria.
- **Tags** por sub-conta, criadas na hora no composer; até 10 por post. Renomear e apagar.
- **Origem** do post, deduzida: Composer, Importação CSV, Recorrente, Fila.
- Categoria e tags no composer, no detalhe de qualquer post (inclusive publicado), nos itens da fila, na importação CSV, nas ocorrências de série e nos posts da fila (copiadas do modelo).
- **Calendário e lista:** cor da categoria no cartão, colunas de categoria, tags e origem, e filtros por categoria, tag e origem (na URL). Ação em massa "Definir categoria" e "Adicionar tags".
- **Estatísticas:** os mesmos filtros e a seção "Desempenho por" com abas Categoria, Tag, Origem e Formato. CSV exportado com categoria, tags e origem; PDF mensal com "Desempenho por categoria".

**Fora desta entrega:**
- Categoria por fila ("todo post novo da categoria entra na fila"): as filas da spec 11 já têm itens próprios.
- Categorias e tags compartilhadas entre sub-contas, ou na visão da agência.
- Hashtags extraídas da legenda virarem tags automaticamente; sugestão de categoria por IA.
- Heatmap dia × hora nas Estatísticas e "views salvas" de filtros.
- Origem "Publicação nativa" (posts feitos direto na rede não são importados).

## 2. Requisitos (EARS)

### CAT-01 — Categorias
- CAT-01.1 — O sistema DEVE permitir criar uma categoria com nome (1 a 40 caracteres, único na sub-conta sem diferenciar maiúsculas nem acentos) e uma cor de uma paleta fixa de 8, e listar as categorias com o número de posts de cada uma.
- CAT-01.2 — O sistema DEVE permitir renomear, trocar a cor, arquivar e desarquivar uma categoria. Uma categoria arquivada some das escolhas do composer e das ações em massa, mas continua nos posts, nos filtros e nas Estatísticas.
- CAT-01.3 — QUANDO o usuário apagar uma categoria, o sistema DEVE tirar a categoria dos posts dela (que ficam "Sem categoria") e informar quantos eram.
- CAT-01.4 — SE a sub-conta já tiver 50 categorias (arquivadas incluídas), ENTÃO o sistema DEVE recusar com `CATEGORY_LIMIT_REACHED`; nome repetido → `CATEGORY_NAME_TAKEN`.

### CAT-02 — Tags
- CAT-02.1 — O sistema DEVE permitir criar uma tag ao digitá-la no composer ou na tela de tags, com nome de 1 a 40 caracteres, sem `#` no início, única na sub-conta sem diferenciar maiúsculas nem acentos (digitar uma existente reaproveita a existente).
- CAT-02.2 — O sistema DEVE permitir renomear e apagar uma tag; apagar tira a tag de todos os posts.
- CAT-02.3 — SE a sub-conta já tiver 500 tags, ENTÃO o sistema DEVE recusar com `TAG_LIMIT_REACHED`; nome repetido ao renomear → `TAG_NAME_TAKEN`; mais de 10 tags num post → `VALIDATION_ERROR`.

### CAT-03 — Marcar posts
- CAT-03.1 — O composer DEVE ter os campos "Categoria" (com "Nova categoria" na própria lista) e "Tags" para posts novos e existentes, e o detalhe de um post publicado DEVE permitir mudar os dois.
- CAT-03.2 — Mudar categoria ou tags NÃO DEVE mudar a versão do post, pedir nova aprovação, nem ser recusado depois do envio ou da publicação (são marcações internas, não conteúdo).
- CAT-03.3 — As ocorrências de uma série e os posts de uma fila DEVEM nascer com a categoria e as tags do modelo; "esta e as próximas" (LOP-03.2) também leva a categoria e as tags; mudar categoria ou tags de um item da fila DEVE valer também para os posts futuros ainda não enviados desse item.
- CAT-03.4 — A importação CSV DEVE aceitar as colunas opcionais `categoria` (nome de uma categoria ativa existente; senão erro na linha) e `tags` (separadas por `|`, criadas se não existirem).
- CAT-03.5 — A ação em massa DEVE permitir "Definir categoria" (ou "Sem categoria") e "Adicionar tags" em até 500 posts, com o resultado por post como as outras ações em massa.
- CAT-03.6 — O sistema DEVE mostrar a origem de cada post: "Fila" (criado por uma fila), "Recorrente" (ocorrência de série), "Importação CSV" (criado por uma importação) ou "Composer" (os demais), nessa precedência.

### CAT-04 — Calendário e lista
- CAT-04.1 — O cartão do calendário DEVE mostrar a cor da categoria (com o nome no rótulo acessível) e a lista DEVE ter as colunas Categoria, Tags (até 2 e "+N") e Origem.
- CAT-04.2 — O calendário e a lista DEVEM filtrar por categorias (incluindo "Sem categoria"), por tags (posts com qualquer uma delas) e por origens, com os filtros na URL.

### CAT-05 — Estatísticas e relatórios
- CAT-05.1 — As Estatísticas DEVEM aceitar os filtros de categoria, tag e origem, aplicados a KPIs, gráficos diários de posts e engajamento, ranking e tabela (as séries diárias da conta — seguidores, alcance e visualizações da conta — não dependem dos posts e não mudam).
- CAT-05.2 — A seção "Desempenho por" DEVE mostrar, para a dimensão escolhida (Categoria, Tag, Origem, Formato), cada grupo com posts publicados, engajamento e taxa de engajamento (mesma base dos KPIs, MTY-03.2), ordenados por taxa; Categoria inclui "Sem categoria" e Tag inclui "Sem tag".
- CAT-05.3 — Nas dimensões Categoria, Origem e Formato, a soma dos posts e do engajamento dos grupos DEVE ser igual aos KPIs do mesmo filtro; na dimensão Tag, um post com várias tags conta em cada uma, e a tela DEVE dizer isso.
- CAT-05.4 — O CSV de posts das Estatísticas DEVE ter as colunas `categoria`, `tags` e `origem`.
- CAT-05.5 — O PDF mensal DEVE ter a tabela "Desempenho por categoria" quando o mês tiver ao menos um post publicado com categoria.

### CAT-06 — Acesso, isolamento e limites
- CAT-06.1 — Ver categorias e tags exige `POSTS_VIEW`; criar e renomear categorias e tags e marcar posts exigem `POSTS_EDIT`; arquivar e apagar categorias e apagar tags exigem `POSTS_PUBLISH`; falta de permissão responde 403 `FORBIDDEN`.
- CAT-06.2 — Categoria, tag ou post de outra sub-conta DEVE responder 404 (inclusive como id num corpo ou filtro), e as rotas novas entram na suíte de isolamento.
- CAT-06.3 — Toda rota nova DEVE ter limite nomeado, com 429 `RATE_LIMITED` e `Retry-After`.

### Não funcionais
- CAT-NF1 — A seção "Desempenho por" DEVE responder em p95 ≤ 500 ms com 5.000 destinos publicados no período, 50 categorias e 500 tags.
- CAT-NF2 — Os filtros de categoria, tag e origem NÃO DEVEM piorar o p95 do Mês do calendário com 500 posts (CMP-NF1) nem das Estatísticas além de 20%.

## 3. Design

### 3.1 Visão geral

```
web (composer, calendário, Estatísticas, tela "Categorias e tags")
  ├─ categories/*, tags/*            ─► api: LabelsService (RLS)
  ├─ PUT posts/:id/labels, bulk      ─► api: marca o post sem mexer na versão nem na aprovação
  ├─ calendar?categoryIds&tagIds&origins
  └─ metrics/*?…  ·  metrics/breakdown ─► api: MetricsService (mesma CTE dos KPIs + dimensão)
séries e filas: copiam category_id e tags do modelo na mesma transação que criam o post
```

A origem não é gravada: sai das colunas que já existem (`queue_id`, `series_id`, `import_id`), por uma expressão única no servidor (ADR-028). Sem dependências novas.

### 3.2 Dados (entram no `data-model.md` na tarefa 2)

Enum novo `category_color` (`SLATE`, `RED`, `ORANGE`, `AMBER`, `GREEN`, `TEAL`, `BLUE`, `PURPLE`).

**`post_categories` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| name | text | 1 a 40 (CHECK) |
| name_key | text | Minúsculas sem acentos, gravada pelo service; único (`location_id`, `name_key`) |
| color | `category_color` | |
| archived_at | timestamptz nulo | |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | |

**`post_tags` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| name | text | 1 a 40 (CHECK), sem `#` inicial (CHECK) |
| name_key | text | Como acima; único (`location_id`, `name_key`) |
| created_at, updated_at | timestamptz | |

**`post_tag_links` — classe Tenant · PK (`post_id`, `tag_id`)**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| post_id | uuid | FK composta (`post_id`, `location_id`) → posts, `ON DELETE CASCADE` |
| tag_id | uuid | FK composta (`tag_id`, `location_id`) → post_tags, `ON DELETE CASCADE`; índice (`tag_id`) |
| location_id | uuid FK → locations | |

**`posts` — coluna nova**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| category_id | uuid nulo | FK composta (`category_id`, `location_id`) → post_categories, `ON DELETE SET NULL (category_id)`; índice (`location_id`, `category_id`) |

Teto de 10 tags por post conferido no service (dentro da transação, com o post travado). Roles: `crm_app` com DML nas três tabelas; `crm_system` sem acesso a elas nem a `posts.category_id`.

### 3.3 Contratos (`packages/shared`)

- `CATEGORY_COLORS` e `CATEGORY_COLOR_LABELS` (pt-BR); `POST_ORIGINS = ['COMPOSER','CSV','RECURRING','QUEUE']` e `POST_ORIGIN_LABELS`; `labelKey(name)` (minúsculas, sem acentos, espaços colapsados; a mesma usada para `name_key` e para casar nomes do CSV).
- `CategoryBody { name, color }`, `CategoryUpdateBody` (parcial, ≥ 1 campo, inclui `archived: boolean`), `TagBody { name }`, `PostLabelsBody { categoryId: uuid | null, tagIds: uuid[] (0–10, sem repetir) }`, `TagResolveBody { names: string[] (1–10) }` → devolve as tags (criando as que faltam; para o composer).
- Respostas: `CategoryItem { id, name, color, archived, postCount }`, `TagItem { id, name, postCount }`, `PostLabels { category: { id, name, color } | null, tags: { id, name }[] }`.
- `PostSummary`, `PostDetail` e `CalendarItem` ganham `labels: PostLabels` e `origin: PostOrigin`; `CreatePostBody` ganha `categoryId?` e `tagIds?` (o post novo nasce marcado); `MetricsPostItem` ganha `category`, `tags` e `origin`.
- Filtros: `categoryIds` (lista de uuid ou o literal `NONE`, 1–51), `tagIds` (1–20 uuid) e `origins` (1–4 de `POST_ORIGINS`), na mesma forma de lista por vírgula dos filtros atuais, em `CalendarQuery` e no `filterShape` das métricas (vale para `overview`, `daily`, `posts`, export e `breakdown`).
- `MetricsBreakdownQuery` = filtro das métricas + `dimension: 'CATEGORY' | 'TAG' | 'ORIGIN' | 'FORMAT'`; `MetricsBreakdownResponse { dimension, groups: { key: string | null, label, color?, totals: MetricTotals }[], total: MetricTotals, overlapping: boolean }` (`key` nulo = "Sem categoria"/"Sem tag"; `overlapping` = true só em `TAG`).
- `BulkBody` ganha `{ action: 'SET_CATEGORY', postIds, categoryId: uuid | null }` e `{ action: 'ADD_TAGS', postIds, tagIds (1–10) }`.
- `ImportRow` ganha `category?` e `tags?` (strings cruas); `mapImportHeader` aceita `categoria/category` e `tags/etiquetas`.
- Erros novos: `CATEGORY_NOT_FOUND` (404), `CATEGORY_NAME_TAKEN` (409), `CATEGORY_LIMIT_REACHED` (409), `CATEGORY_ARCHIVED` (422, ao marcar um post com categoria arquivada), `TAG_NOT_FOUND` (404), `TAG_NAME_TAKEN` (409), `TAG_LIMIT_REACHED` (409). Auditoria: `category.created/updated/archived/deleted`, `tag.created/renamed/deleted`, `post.labels_changed` (com rótulos pt-BR no web).

### 3.4 API

- **`modules/labels`** (base `/api/v1/locations/:locationId`): `GET/POST categories`, `PATCH/DELETE categories/:categoryId`, `GET/POST tags`, `POST tags/resolve`, `PATCH/DELETE tags/:tagId`. Leituras: `POSTS_VIEW`, limite `metrics_read`; escritas: conforme CAT-06.1, limite `posts_write`. `DELETE categories` responde `{ postsCleared }`.
- **`PUT /posts/:postId/labels`** (`POSTS_EDIT`, `posts_write`): trava o post, confere que categoria e tags são da sub-conta (senão 404 `CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND`) e que a categoria não está arquivada (a que o post já tem pode ficar), grava `category_id` e troca os links, sem mudar `version`, `updated_at` de conteúdo, aprovação nem `updated_by` (não conta como "mexido" para a fila, FIL-04.3). Post apagado e modelo oculto respondem 404 `POST_NOT_FOUND`, como hoje.
- **Itens da fila e séries:** `PUT queues/:queueId/items/:itemId/labels` (`POSTS_PUBLISH`) grava no modelo e nos posts futuros não enviados do item (CAT-03.3). A materialização da série e o preenchimento da fila copiam `category_id` e os links do modelo ao criar o post; "esta e as próximas" e "adicionar à fila" copiam do post de partida.
- **Origem:** função SQL única no servidor (`postOriginSql`), `CASE WHEN queue_id IS NOT NULL THEN 'QUEUE' WHEN series_id IS NOT NULL THEN 'RECURRING' WHEN import_id IS NOT NULL THEN 'CSV' ELSE 'COMPOSER' END`, usada nas respostas e nos filtros (por `Prisma.sql`, nunca texto cru).
- **Métricas:** os filtros novos entram na CTE comum dos KPIs (`metrics.service.ts`) por `EXISTS` nos links e comparação de `category_id`; `GET metrics/breakdown` (`METRICS_VIEW`, `metrics_read`) agrega a mesma CTE pela dimensão (tag por junção com os links). CSV com as três colunas novas; PDF com a tabela (até 10 categorias por taxa, "Sem categoria" por último).
- **Calendário e lista:** os mesmos filtros no `calendar.service.ts`; `labels` e `origin` em cada item.
- **CSV de importação:** `categoria` casa por `labelKey` entre as categorias ativas (ausente ou arquivada → erro na linha, campo `category`); `tags` cria as que faltam no commit (não na prévia), respeitando os tetos.
- **Ações em massa:** `SET_CATEGORY` e `ADD_TAGS` pelo mesmo laço do `bulk` (um post por transação, resultado por post, `posts_bulk`); não são recusadas por estado do post.

### 3.5 Web

- **Menu "Categorias e tags"** (ícone `Tags`), rota `/l/:locationId/categorias`: duas listas. Categorias: cor, nome, posts, "Arquivada", criar, editar (nome e cor), arquivar/desarquivar e apagar (confirmação com o número de posts). Tags: nome, posts, criar, renomear e apagar. Escritas conforme CAT-06.1 (`useCan`).
- **Composer:** na coluna lateral, "Categoria" (select com a bolinha da cor, "Sem categoria" e "Nova categoria" que abre um pequeno formulário) e "Tags" (campo com chips; Enter ou vírgula cria ou reaproveita pela rota `tags/resolve`). Post novo: vão no `POST` de criação. Post existente (inclusive publicado e o composer do item da fila): salvam na hora pela rota de labels, com toast em erro, sem passar pelo "Salvar".
- **Calendário:** faixa ou bolinha com a cor da categoria no cartão (`aria-label` com o nome); filtros "Categoria", "Tags" e "Origem" na barra (multiescolha, na URL); Lista com as colunas novas; barra de ações em massa com "Definir categoria" e "Adicionar tags".
- **Estatísticas:** os três filtros na barra, na URL; seção "Desempenho por" com abas, barras horizontais da taxa (Recharts, seguindo a skill `dataviz`) e tabela (grupo, posts, engajamento, taxa), com a nota "Um post com várias tags conta em cada uma" na aba Tag; colunas Categoria e Origem na tabela de posts.
- **Importação CSV:** colunas novas no "Baixar modelo" e na revisão.

### 3.6 Testes

- Shared: `labelKey` (acentos, maiúsculas, espaços), schemas (limites, `NONE`, sem repetir), `mapImportHeader` com os sinônimos novos.
- Server (Testcontainers): CRUD de categorias e tags com limites e nomes repetidos; apagar categoria solta os posts; labels num post publicado sem mudar versão nem aprovação; categoria arquivada recusada; tag de outra sub-conta → 404; série e fila copiam do modelo; item da fila propaga aos futuros; CSV com categoria e tags; ações em massa; filtros no calendário e nas métricas; `breakdown` nas quatro dimensões com a soma igual aos KPIs (CAT-05.3) e a sobreposição das tags; CSV exportado e PDF; CAT-NF1; isolamento A × B; 429.
- Web: tela de categorias e tags; campos do composer (novo e existente); filtros na URL; colunas e cor no calendário; ações em massa; seção "Desempenho por".
- E2E: criar categoria e tag, marcar um post no composer, filtrar o calendário pela categoria.

## 4. Tarefas

> Regras do modo entrega: cada tarefa com testes e `graphify update .`, commit `feat(categorias): <resumo> [IDs]`. **Onda 1** num agente; **onda 2** com quatro agentes em paralelo (servidor dos posts, servidor das métricas, web do composer e calendário, web das Estatísticas); **onda 3** fecha. Os contratos de 3.3 e 3.4 são o acordo entre as tarefas paralelas.

### Onda 1
- [x] 1. **Contratos no shared + ADR-028**
  - Itens de 3.3 com testes, rótulos de auditoria no web, ADR-028 (origem deduzida das colunas; categoria e tags como marcação fora da versão do post).
  - _Requisitos: CAT-01.1, CAT-02.1, CAT-02.3, CAT-03.6, CAT-06.3_
- [x] 2. **Schema com RLS**
  - Migration `20261222000000_categorias` (enum, três tabelas, coluna e índice em `posts`, FKs compostas, CHECKs, únicos, `ENABLE`/`FORCE`, políticas, grants), `data-model.md` no mesmo commit; ajuste de `rls-coverage`.
  - _Requisitos: CAT-01.3, CAT-02.2, CAT-06.2_

### Onda 2 (em paralelo)
- [x] 3. **Servidor: categorias, tags e marcação**
  - `modules/labels`, rota de labels do post e do item da fila, cópia em séries e filas, `labels`/`origin` nas respostas de posts e calendário, filtros do calendário, CSV de importação, ações em massa, auditoria, isolamento.
  - _Requisitos: CAT-01.1–01.4, CAT-02.1–02.3, CAT-03.1–03.6, CAT-04.2, CAT-06.1–06.3, CAT-NF2_
- [x] 4. **Servidor: métricas e relatórios**
  - Filtros na CTE das métricas, `metrics/breakdown`, colunas novas em `MetricsPostItem` e no CSV exportado, tabela no PDF, testes de consistência (CAT-05.3) e CAT-NF1.
  - _Requisitos: CAT-05.1–05.5, CAT-NF1, CAT-NF2_
- [x] 5. **Web: categorias, composer e calendário**
  - Tela "Categorias e tags", campos do composer (post, publicado e item da fila), cor e colunas no calendário, filtros na URL, ações em massa, colunas da importação CSV, testes.
  - _Requisitos: CAT-01.1–01.3, CAT-02.1, CAT-02.2, CAT-03.1, CAT-03.5, CAT-03.6, CAT-04.1, CAT-04.2_
- [x] 6. **Web: Estatísticas**
  - Filtros na barra e na URL, seção "Desempenho por" com abas, gráfico e tabela, colunas na tabela de posts, testes.
  - _Requisitos: CAT-05.1–05.3_

### Onda 3
- [x] 7. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor, E2E de categorias, status desta spec e do `README.md`.
  - _Requisitos: CAT-03.1, CAT-04.2, CAT-05.2_

## 5. Decisões aprovadas (16/12/2026)

1. **Escopo:** categorias, tags e origem em todo o fluxo (composer, calendário, ações em massa, CSV, séries, filas) e nas Estatísticas, CSV e PDF. Ficam para depois: categoria ligada a fila, heatmap, views salvas e marcações entre sub-contas.
2. **Um post tem uma categoria e até 10 tags.** A categoria separa os tipos de conteúdo (dá para somar); as tags cruzam assuntos (um post conta em cada tag).
3. **Categoria e tags são marcações internas:** mudam a qualquer momento, inclusive depois de publicado, sem pedir nova aprovação e sem contar como edição do post.
4. **Origem deduzida, não gravada:** Fila, Recorrente, Importação CSV ou Composer, pelo que já existe no banco. Posts antigos já aparecem com a origem certa.
5. **Paleta fixa de 8 cores** para as categorias (legíveis e acessíveis), sem cor livre.
6. **Na importação CSV, a categoria precisa existir** (evita criar categorias por erro de digitação); tags novas são criadas.
7. **Quem edita (EDITOR) cria e usa categorias e tags;** arquivar e apagar fica com quem publica (MANAGER).

## Changelog

| Data | Mudança |
| --- | --- |
| 16/12/2026 | Versão inicial em modo entrega. `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 16/12/2026 | Aprovada pelo dono com as sete decisões da seção 5. |
| 17/12/2026 | Tarefa 1 (contratos no shared, ADR-028). Detalhes que a spec não fixava: `labels` e `origin` em `PostSummary`/`PostDetail`/`CalendarItem` e `category`/`tags`/`origin` em `MetricsPostItem` entram **opcionais** até as tarefas 3 e 4 preencherem (como `done?` da spec 10), para o servidor seguir compilando; os filtros `categoryIds`/`tagIds`/`origins` também entram em `ListPostsQuery` (a Lista e a seleção "todos os que atendem aos filtros" usam essa query); `TagName` tira o `#` inicial em vez de recusar; `DELETE tags/:tagId` responde `{ postsCleared }` como o de categorias; auditoria ganha também `category.unarchived`; ação em massa ganha o motivo por post `POST_TAG_LIMIT` ("Adicionar tags" passaria de 10); `IMPORT_COLUMNS` ganha `category` e `tags` (o erro da linha usa o campo `category`) e o "Baixar modelo" já traz as duas colunas; helpers `postOriginOf`, `splitImportTags`, `stripTagHash`, `CATEGORY_COLOR_HEX`, `LABEL_ERROR_STATUS` e `BREAKDOWN_*`. As rotas novas usam limites nomeados que já existem (`metrics_read`, `posts_write`, `posts_bulk`), sem nome novo. Até a tarefa 3, `bulk` responde 501 a `SET_CATEGORY`/`ADD_TAGS` (nunca cai no `DELETE`). |
| 17/12/2026 | Tarefa 2 (migration `20261222000000_categorias`, `data-model.md`): além da seção 3.2, CHECK de `name_key` não vazia nas duas tabelas e `ON DELETE RESTRICT` nas FKs para `users` e `locations` (como nas outras tabelas); `crm_system` com `REVOKE ALL` nas três tabelas. Teste novo `test/security/rls-categorias.int-spec.ts` (RLS, FKs compostas, cascatas, CHECKs, únicos e o `crm_system`) e linha nova no `rls-coverage`. |
| 17/12/2026 | Tarefa 6 (web das Estatísticas): filtros Categoria (com "Sem categoria" e as arquivadas marcadas), Tags (até 20) e Origem na barra, na URL como `categorias`, `tags` e `origens`, enviados a `overview`, `daily`, `posts` (tabela e Top 5), `breakdown` e ao CSV; seção "Desempenho por" com abas (a aba escolhida fica no estado da tela, não na URL), barras horizontais da taxa (até 12 grupos de maior taxa; grupos sem taxa só na tabela; cor da categoria, cinza em "Sem categoria", cor primária nas outras abas) e tabela com o total do filtro (na aba Tag, "Total (cada post uma vez)" e a nota de sobreposição); colunas Categoria, Tags (até 2 e "+N") e Origem na tabela de posts, com "—" enquanto o servidor não preencher os campos opcionais. As listas de categorias e tags dos filtros vêm de `GET categories` e `GET tags` por `metricsApi` (chaves sob `['metrics', locationId]`), sem depender de `features/labels`. A paleta fixa das categorias reprova no validador de cores (pares vizinhos parecidos para daltônicos); a identidade nunca depende só da cor: nome no eixo, na tabela e no rótulo. Sem mudança no shared. |
| 17/12/2026 | Tarefa 5 (web: categorias, composer e calendário). Tela `/l/:locationId/categorias` ("Categorias e tags", ícone `Tags`, `POSTS_VIEW`; criar e editar com `POSTS_EDIT`, arquivar e apagar com `POSTS_PUBLISH`). Detalhes que a spec não fixava: no composer, "Categoria e tags" fica no próprio formulário (o composer não tem coluna lateral; a prévia ocupa a direita), depois das opções por rede; no post salvo a marcação vale na hora e não depende do corpo da resposta de `PUT …/labels` (o web guarda o que mandou e atualiza o cache do detalhe); o campo segue editável com o post travado ou publicado (CAT-03.2), só some para quem não tem a permissão de editar (no item da fila, `POSTS_PUBLISH`); tags existentes casam pela `labelKey` com a lista já carregada e só as novas vão para `tags/resolve`. Filtros do calendário na URL como `categorias`, `tags` e `origens` (listas por vírgula; inválido cai no padrão do campo, como CMP-03.4); o filtro de categoria mostra também as arquivadas (CAT-01.2). Cor da categoria no cartão como bolinha (`role=img`, `aria-label` "Categoria: <nome>"), porque a faixa à esquerda já marca problema; a prévia do cartão mostra categoria, tags e origem. As ações em massa novas ficam na mesma barra da Lista, que já é só de quem tem `POSTS_PUBLISH`. Sem `origin` na resposta (servidor anterior à tarefa 3), o web deduz Fila/Recorrente pelos ids que o item traz e cai em Composer. Sem mudança no shared. |
| 17/12/2026 | Tarefa 3 (servidor de categorias, tags e marcação; sem migration nem mudança no shared): `modules/labels` (`label-store.ts` com `postOriginSql`, filtros, conferências e escrita da marcação, usado por posts, séries, filas e importação). Detalhes que a spec não fixava: `POST tags` com um nome que já existe devolve a tag existente (201); `PATCH categories` com `archived` exige `POSTS_PUBLISH` no service (a rota exige `POSTS_EDIT`, que basta para nome e cor); a rota `POST posts/bulk` passa a exigir `POSTS_EDIT` (marcar, CAT-06.1) e o service exige `POSTS_PUBLISH` para `SHIFT`/`CANCEL`/`DELETE` (o mesmo 403 `FORBIDDEN` de antes); em `SET_CATEGORY`/`ADD_TAGS`, categoria e tags são conferidas uma vez antes do laço (de outra sub-conta → 404 `CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND` no pedido inteiro, categoria arquivada → 422 `CATEGORY_ARCHIVED`), e por post saem `POST_NOT_FOUND` e `POST_TAG_LIMIT`; id de categoria ou tag de outra sub-conta (ou apagada) **num filtro** do calendário ou da lista não responde 404: o resultado fica vazio (nada vaza e um filtro na URL não quebra a tela depois de apagar a categoria), enquanto no corpo (`PUT …/labels`, criação do post, ação em massa) responde 404; `PUT queues/:queueId/items/:itemId/labels` responde `PostLabels`, não replaneja e vale para o modelo e para os posts do item com status `DRAFT`, `SCHEDULED` ou `ON_HOLD` (os que ainda vão sair), sem contar como mexidos (FIL-04.3), com uma linha `post.labels_changed` no modelo com o número de posts; marcar uma ocorrência sozinha não muda a série (só "esta e as próximas" leva a marcação ao modelo); `postOriginSql` usa o apelido fixo `p` (`Prisma.raw` é proibido); `labels` e `origin` seguem opcionais nos tipos do shared, mas o servidor sempre preenche (posts, detalhe, item da fila com `origin: 'QUEUE'`, calendário); na importação, tag com mais de 40 caracteres ou mais de 10 tags na linha é erro no campo `tags`, e as tags que faltam são criadas numa transação só antes de a importação nascer (`TAG_LIMIT_REACHED` aborta o commit sem criar nada). |
| 17/12/2026 | Tarefa 4 (servidor das métricas e relatórios, sem migration): `postOriginSql` fica em `apps/server/src/common/db/post-origin.ts` (fora de `modules/posts`, para servir métricas, posts e calendário); categoria ou tag de outra sub-conta no filtro das métricas → 404 `CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND` (como a conta, MET-08.2); no `breakdown`, grupos só com posts publicados no filtro, empate na taxa desfeito por mais posts e depois pelo rótulo, e na dimensão `TAG` a contagem é por destino (um destino com duas tags conta nas duas; o filtro de tags não esconde as outras tags desses posts); `total` é a mesma linha de totais da tabela. CSV: as três colunas novas no **fim** (`Categoria`, `Tags`, `Origem`, em pt-BR como as demais), tags por nome separadas por ` \| ` (o mesmo `\|` da importação) e origem por `POST_ORIGIN_LABELS`. PDF: a tabela vem depois do top 5 e vai para uma segunda página quando não cabe na primeira (o relatório deixa de ter sempre uma página só); colunas Categoria (com a cor), Posts, Engajamento e Taxa de engajamento. Rótulos dos formatos do breakdown = os do CSV (`POST_FORMAT_LABELS` do servidor). Nada novo no shared. Testes de volume (`metrics-labels`, MET-NF1 e REL-NF2/REL-02.4) rodam `ANALYZE` depois de semear, como o autovacuum faz em produção: sem estatísticas, após o `TRUNCATE` do teste anterior o planejador estimava 1 linha e varria `posts` inteira para cada destino (o REL-02.4 levava 18 s). |
| 17/12/2026 | Tarefa 7, parte web e E2E (sem mudança no shared nem no servidor). Listas de categorias e tags das Estatísticas pelos hooks `useCategories`/`useTags` de `features/labels` (chaves `['labels', locationId, …]`): `metricsApi.categories/tags` e as chaves `['metrics', locationId, 'categories'\|'tags']` saem, e editar na tela "Categorias e tags" atualiza os filtros. A origem vem só do servidor: sem a dedução local por `queueId`/`seriesId` (sem `origin` na resposta, "—"). CAT-06.2 no web: `useKnownLabelIds` tira da URL os ids de categoria e tag que não estão nas listas (que trazem as arquivadas; "Sem categoria" sempre vale) antes de consultar, no calendário (grade e Lista) e nas Estatísticas; enquanto as listas carregam, as consultas esperam; se a lista falhar, os ids seguem e o servidor decide. CAT-06.1 no web: a seleção e a barra da Lista aparecem para quem tem `POSTS_EDIT`; o EDITOR vê só "Definir categoria" e "Adicionar tags" (Adiar, Cancelar e Apagar seguem com `POSTS_PUBLISH`). E2E `e2e/tests/categorias.spec.ts` com a sub-conta "E2E Categorias" (`…0015`) e o MANAGER `e2e-categorias@e2e.local`; o db-setup apaga categorias e tags das sub-contas E2E e semeia 2 posts agendados e 1 publicado com categoria e métricas (o "Desempenho por" precisa de publicação no período). O E2E `reports.spec.ts` passa a esperar `Categoria;Tags;Origem` no fim do cabeçalho do CSV (tarefa 4). |
| 17/12/2026 | Tarefa 7, parte do servidor (revisão de código; sem migration nem mudança no shared). **Revertido o desvio da tarefa 3 sobre filtros**: para seguir CAT-06.2, id de categoria ou tag de outra sub-conta, inexistente ou apagada num filtro do calendário, da lista ou de `posts/ids` responde 404 `CATEGORY_NOT_FOUND`/`TAG_NOT_FOUND`, como nas métricas (uma só conferência, `assertLabelFilterExists` em `label-store.ts`); o web limpa da URL os ids que não conhece. Replanejamento da fila (FIL-04.3): um post cuja categoria ou tags diferem das do modelo do item conta como mexido e fica (`PUT posts/:id/labels` não muda versão nem `updated_by`); a marcação do item (`setItemLabels`) deixa modelo e posts iguais e segue sem contar. Ação em massa `SET_CATEGORY`/`ADD_TAGS`: categoria arquivada, categoria ou tag apagada por outra pessoa no meio do laço vira falha por post (os já marcados ficam e a auditoria `post.bulk_action` é gravada); sem código próprio em `BULK_FAILURE_CODES`, a linha usa `POST_VALIDATION_FAILED` com a mensagem do erro de categoria/tag. Corrida entre apagar e marcar: a conferência da categoria e das tags trava as linhas com `SELECT … FOR KEY SHARE` na mesma transação da escrita (quem apaga espera; se apagou antes, a marcação responde 404 em vez de violar a FK com 500). Uma só `postOriginSql` (`common/db/post-origin.ts`); `resolveTagNames` devolve as tags pela `name_key` gravada, usada pela importação. `GET metrics/breakdown` entra na suíte de injeção (FND-08.1, faltava desde a tarefa 4). |
| 17/12/2026 | Tarefa 7 (fechamento): revisão de código do servidor com os achados corrigidos (filtro com id de outra sub-conta → 404 em todo lugar, marcação de post da fila preservada no replanejamento, falha de marcação por post na ação em massa, `FOR KEY SHARE` contra apagar e marcar ao mesmo tempo, uma só `postOriginSql`); web e E2E (`categorias.spec.ts`). Verificação completa verde: shared 998, web 655, server unit 550, integração 1808 (80 arquivos), E2E 29. Spec implementada. |
