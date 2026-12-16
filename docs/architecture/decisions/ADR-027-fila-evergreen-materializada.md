# ADR-027 — Fila evergreen materializada, reaproveitando o post-modelo oculto e `is_series_template`

**Status:** Aceito · 16/12/2026 · Spec 11 (aprovada pelo usuário em modo entrega)

## Contexto
A spec 11 traz as filas evergreen: uma biblioteca de posts que o sistema publica sozinho em horários fixos da semana, reciclando o que já saiu, com intervalo mínimo entre repetições e "priorizar novos". Cada item da fila é um conteúdo completo (legenda, comentário, mídia, contas, formatos e opções), editado no composer.

Havia dois caminhos: calcular na leitura qual item ocupa cada horário e só criar o post na hora de publicar, ou materializar os horários como posts de verdade, como a recorrência (ADR-024). Para guardar o conteúdo do item, as opções eram tabelas próprias (legenda, mídia e destinos do item) ou o post-modelo oculto que a recorrência já usa.

## Decisão
- **Horários materializados.** Os horários das próximas 4 semanas de cada fila ativa viram posts comuns, com `queue_id`, `queue_item_id` e `queue_slot_at` (o instante do horário), criados a partir de 15 minutos depois de agora e estendidos todo dia pelo scheduler (fila `queues`). O motor, o calendário, a aprovação e as métricas não mudam.
- **Unicidade pelo horário, inclusive apagado.** Único (`queue_id`, `queue_slot_at`) entre todos os posts, apagados ou não: o horário que o usuário apagou fica reservado e não é preenchido de novo (FIL-03.8), e dois preenchimentos em paralelo não criam dois posts no mesmo horário (FIL-NF2). O replanejamento libera o horário gravando `queue_slot_at = NULL` no post que retira.
- **Item = post-modelo oculto.** Cada item aponta (`template_post_id`) para um post com `is_series_template = true` e destinos sempre `DRAFT`. A coluna mantém o nome da recorrência: ela já esconde o post de listas, calendário, busca, conflitos, ações em massa, estatísticas e do `GET /posts/:id`, e renomeá-la exigiria mexer em todas essas consultas e numa migration de risco. O nome passa a significar "post-modelo oculto" (de série ou de item de fila).
- **Uso sem contador.** O uso de um item são os posts não apagados com o `queue_item_id` dele (planejados ou já enviados); a escolha do item da vez (`pickQueueItem`) e os horários (`queueSlots`, pelo `fromZonedParts`) são funções puras do `packages/shared`, testadas lá.
- **Replanejar só o que ninguém tocou.** Mudar a fila retira os posts futuros que ninguém mexeu (mais de 15 minutos à frente, versão 1, destinos não enviados, sem ação de aprovação de pessoa ou cliente) e preenche de novo; os mexidos ficam e contam como uso.
- **Sem dependências novas.**

## Consequências
- Toda consulta nova de posts continua precisando filtrar `is_series_template = false` (agora também esconde os modelos dos itens de fila).
- A fila guarda horários como minuto da semana local (`int[]`, 0 a 10079), conferidos por uma função imutável no CHECK; horários diferentes por conta ficam fora.
- Um post da fila apagado à mão não volta ("pular horário" sem desfazer).
- Os modelos de itens removidos e de séries encerradas ficam no banco, apagados logicamente; a limpeza segue adiada.
