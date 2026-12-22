# ADR-031 — Post nativo como post comum, com a marca `posts.native`

**Status:** Aceito · 22/12/2026 · Spec 15 (aprovada pelo dono em modo entrega, decisão 7 da seção 6)

## Contexto
A spec 15 importa o histórico das redes: os posts publicados direto no Instagram, Facebook, TikTok e YouTube, antes ou fora da plataforma, com as métricas deles. Esses posts precisam entrar no calendário, na lista, nas Estatísticas (KPIs, tabela, "Desempenho por"), no CSV, no PDF mensal, no melhor horário e nas metas, mas são **somente leitura** no CRM.

Havia duas formas de guardar o post nativo:

1. Uma tabela paralela (`native_posts` + métricas próprias), separada de `posts` e `post_targets`.
2. O mesmo par `posts` + `post_targets` dos posts publicados pelo sistema, com uma marca.

## Decisão
- **Post nativo é um post comum.** Cada post importado vira uma linha em `posts` com `native = true` e um destino em `post_targets` já `PUBLISHED`, com `published_at`, `external_id`, `permalink` e `run_at = published_at`. As métricas usam as tabelas da spec 04 (`post_metrics`, `post_metric_snapshots`) com o marco novo `IMPORT`.
- **CHECK no banco:** post nativo não tem `series_id`, `queue_id`, `import_id` nem `is_series_template` (não nasce de série, fila, CSV nem é post-modelo).
- **Unicidade por conta e id da rede:** índice único parcial `post_targets (account_id, external_id) WHERE external_id IS NOT NULL`. Ele impede importar duas vezes o mesmo post, reimportar um post publicado pelo sistema e duplicar na retomada (HIS-02.2, HIS-NF2). A migration confere duplicados antes de criar o índice e falha com mensagem clara, sem apagar nada.
- **Origem `NATIVE` deduzida, nunca gravada** (segue o ADR-028): sai de `posts.native` na expressão de origem do servidor e em `postOriginOf` do shared.
- **Somente leitura no service:** um `assertNotNative` responde 409 `POST_NATIVE_READ_ONLY` em todos os pontos de escrita (editar, reagendar, publicar agora, duplicar para agendar, aprovação, ações em massa, `editar_post` e `apagar_post` do MCP). Categoria e tags continuam permitidas (marcação fora da versão, ADR-028).
- A capa baixada para o storage é um `asset` com `imported = true`, fora da Mídia e da escolha no composer.

## Consequências
- **Uma CTE base só.** As consultas de métricas já partem dos destinos `PUBLISHED`; os nativos entram sem consulta nova, e KPIs, tabela e "Desempenho por" continuam consistentes entre si (MET-07, CAT-05.3).
- **Melhor horário, metas, alertas, PDF e CSV de graça**: passam a contar os nativos sem mudança de regra.
- O calendário mostra os nativos por `coalesce(scheduled_at, planned_at)`, como os outros posts; o selo e o modo leitura vêm de `native`.
- **Custo:** todo ponto de escrita de post, presente e futuro, precisa chamar `assertNotNative`; esquecer um deixa editar ou reagendar um post que já está na rede. A suíte de integração cobre cada ponto com 409.
- **Custo:** o índice único (`account_id`, `external_id`) vale também para os posts publicados pelo sistema. Uma base com duplicados (não esperado) bloqueia a migration até a correção manual.
- O motor e o dispatcher não precisam saber dos nativos: o destino já nasce `PUBLISHED` e nunca volta a `SCHEDULED`.
