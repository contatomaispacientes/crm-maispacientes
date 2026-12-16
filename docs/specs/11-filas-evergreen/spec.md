# 11 — Filas evergreen (modo entrega) · Spec

> Status: **Implementado** (16/12/2026; aprovado em 16/12/2026, modo entrega) · Prefixo: `FIL` · Depende de: 02 (Motor), 03 (Composer), 04 (Métricas), 06 (Recorrência), 08 (Aprovação) · Marco: M7 (segunda entrega do loop)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez.

## 1. Contexto e escopo

Completa o **O5 (loop inteligente)**: a agência monta uma biblioteca de posts que "não envelhecem" (dicas de saúde, apresentação da clínica, depoimentos) e o sistema os publica sozinho em horários fixos da semana, reciclando o que já saiu. As métricas alimentam a fila pelo botão "Reaproveitar na fila" no ranking de posts.

Referência: seções 10.1.1 (fila de categoria do original: "publicações por semana", "priorizar novo conteúdo"), 10.1.2 (G9: visão dos slots das próximas 4 semanas e reordenação), 10.1.4 item 8 (preencher slots, novo antes de antigo, intervalo mínimo entre repetições, reciclagem) e 10.2.x ("Reaproveitar o que performou") de `docs/reference/spec-gestao-marketing-crm.md`.

**Entra:**
- **Filas** por sub-conta: nome, horários semanais (dia da semana + hora local), reciclar sim/não, intervalo mínimo entre repetições do mesmo item, "priorizar novos", pausar e retomar.
- **Itens da fila**: cada item é um conteúdo completo (legenda, primeiro comentário, mídia, contas, formatos e opções), criado no composer ("Adicionar à fila") ou a partir de um post publicado ("Reaproveitar na fila"). Editar, remover e reordenar.
- **Preenchimento automático**: os horários das próximas 4 semanas viram posts de verdade (aparecem no calendário e saem pelo motor), com o próximo item da vez.
- **Tela da fila**: configuração, itens em ordem e a visão das próximas 4 semanas com horários preenchidos e vazios.
- Ícone de fila no calendário e na lista.

**Fora desta entrega:**
- Categorias e tags de post, estatísticas por fila, categoria ou origem.
- RSS, posts de avaliação, biblioteca de modelos.
- Horários diferentes por conta dentro da mesma fila; fila "por conta" (os itens trazem as contas).
- Limpeza dos modelos ocultos de séries encerradas (ADR-024): continua adiada, sem efeito para o usuário.
- Desfazer o "pular horário" (um post da fila apagado à mão não volta).

## 2. Requisitos (EARS)

### FIL-01 — Criar e configurar uma fila
- FIL-01.1 — O sistema DEVE permitir criar uma fila com nome (1 a 60 caracteres, único na sub-conta sem diferenciar maiúsculas), de 1 a 28 horários semanais (dia da semana + hora e minuto locais, sem repetir), reciclar (padrão ligado), intervalo mínimo entre repetições do mesmo item (7 a 365 dias, padrão 30) e priorizar novos (padrão ligado).
- FIL-01.2 — O sistema DEVE listar as filas da sub-conta com nome, número de itens, publicações por semana (horários), próxima publicação e situação: "Ativa", "Pausada" ou "Sem itens disponíveis" (ativa, mas nenhum horário das próximas 4 semanas pôde ser preenchido).
- FIL-01.3 — SE a sub-conta já tiver 20 filas, ENTÃO o sistema DEVE recusar com `QUEUE_LIMIT_REACHED`; nome repetido → `QUEUE_NAME_TAKEN`.
- FIL-01.4 — QUANDO o usuário pausar uma fila, o sistema DEVE parar de preenchê-la e retirar os posts futuros dela que ninguém mexeu (FIL-04.3); QUANDO retomar, DEVE preencher de novo.
- FIL-01.5 — QUANDO o usuário apagar uma fila, o sistema DEVE retirar os posts futuros dela que ninguém mexeu, apagar os itens e a fila; os posts já publicados e os mexidos à mão ficam como posts comuns.

### FIL-02 — Itens da fila
- FIL-02.1 — QUANDO o usuário escolher "Adicionar à fila" no composer, o sistema DEVE criar um item com o conteúdo do post (legenda, primeiro comentário, mídia, contas, formatos e opções) no fim da fila escolhida e, se o post era um rascunho salvo, apagar o rascunho.
- FIL-02.2 — QUANDO o usuário escolher "Reaproveitar na fila" num post publicado (ranking das Estatísticas ou ações do post), o sistema DEVE criar um item com uma cópia do conteúdo, sem mexer no post original.
- FIL-02.3 — SE o conteúdo do item não passar nas regras das redes que não dependem do horário (formato, mídia, tamanho da legenda, opções), ou não tiver nenhuma conta conectada, ENTÃO o sistema DEVE recusar com `QUEUE_ITEM_INVALID` e os problemas por rede, como no agendar.
- FIL-02.4 — O sistema DEVE permitir editar o conteúdo de um item (no composer), removê-lo e reordenar os itens; cada uma dessas mudanças replaneja a fila (FIL-04.3).
- FIL-02.5 — O sistema DEVE mostrar, por item: trecho da legenda, miniatura, redes, quantas vezes já foi usado, a data do último uso e "Esgotado" quando a fila não recicla e o item já foi usado.
- FIL-02.6 — SE a fila já tiver 200 itens, ENTÃO o sistema DEVE recusar com `QUEUE_ITEM_LIMIT_REACHED`.

### FIL-03 — Preenchimento dos horários
- FIL-03.1 — O sistema DEVE manter preenchidos os horários das próximas 4 semanas de cada fila ativa: cada horário vira um post agendado com o conteúdo do item da vez, criado a partir de 15 minutos depois de agora, e estender esse horizonte todo dia.
- FIL-03.2 — O sistema DEVE escolher o item de cada horário, em ordem cronológica: com "priorizar novos", primeiro os itens nunca usados, do mais recente para o mais antigo; depois (ou sem "priorizar novos") o rodízio pela ordem da fila a partir do item usado no horário anterior.
- FIL-03.3 — O sistema NÃO DEVE usar um item a menos do intervalo mínimo de outro uso dele (antes ou depois, já publicado ou planejado), nem usar de novo um item já usado quando a fila não recicla.
- FIL-03.4 — SE nenhum item puder ocupar um horário, ENTÃO o sistema DEVE deixá-lo vazio e mostrá-lo como "Vazio: nenhum item disponível" na visão da fila.
- FIL-03.5 — SE o post de um horário não puder ser agendado (conta precisando reconectar, regra da rede, limite diário), ENTÃO o sistema DEVE criá-lo como rascunho com o dia e a hora planejados, como na recorrência (LOP-02.4).
- FIL-03.6 — O sistema DEVE calcular os horários no fuso da sub-conta: 09:00 continua 09:00 local mesmo se o deslocamento UTC mudar.
- FIL-03.7 — Numa sub-conta com aprovação ligada, o post criado pela fila DEVE nascer na primeira etapa do modo, como a ocorrência de série (spec 08).
- FIL-03.8 — QUANDO o usuário apagar um post da fila, o sistema DEVE tratar o horário como pulado e não preenchê-lo de novo.

### FIL-04 — Visão da fila e replanejamento
- FIL-04.1 — A tela da fila DEVE mostrar as próximas 4 semanas, semana a semana, com cada horário: preenchido (hora, trecho, redes, situação do post e link para ele), pulado ou vazio.
- FIL-04.2 — O calendário e a lista DEVEM marcar os posts criados por uma fila com um ícone de fila e o nome da fila no detalhe.
- FIL-04.3 — QUANDO a fila mudar (horários, reciclar, intervalo, priorizar novos, itens, ordem, pausa), o sistema DEVE retirar os posts futuros da fila que ninguém mexeu — mais de 15 minutos à frente, ainda não enviados, sem edição depois de criados e sem ação de aprovação de pessoa ou do cliente — e preencher de novo; os mexidos ficam no horário e contam como uso do item.
- FIL-04.4 — Posts da fila já enviados (em envio, publicados, com falha) NÃO DEVEM ser mudados nem apagados pelo replanejamento.

### FIL-05 — Acesso, isolamento e limites
- FIL-05.1 — Ver filas, itens e a visão de 4 semanas exige `POSTS_VIEW`; criar, configurar, pausar, apagar fila e criar, editar, remover e reordenar itens exigem `POSTS_PUBLISH`; falta de permissão responde 403 `FORBIDDEN`.
- FIL-05.2 — Fila, item ou post de outra sub-conta DEVE responder 404, e as rotas novas entram na suíte de isolamento.
- FIL-05.3 — Toda rota nova DEVE ter limite nomeado, com 429 `RATE_LIMITED` e `Retry-After`.

### Não funcionais
- FIL-NF1 — Preencher uma fila com 28 horários por semana (112 posts em 4 semanas) e replanejá-la DEVEM terminar em ≤ 10 s cada.
- FIL-NF2 — Dois preenchimentos da mesma fila ao mesmo tempo (scheduler, worker e api) NÃO DEVEM criar dois posts no mesmo horário nem usar um item dentro do intervalo mínimo.
- FIL-NF3 — A visão de 4 semanas DEVE responder em p95 ≤ 300 ms com 28 horários por semana e 200 itens.

## 3. Design

### 3.1 Visão geral

```
web (tela da fila / composer) ─ rotas queues/* ─► api: QueuesService (RLS) ─► QueueFillService.replan/fill (depois do commit)
scheduler (crm_system, a cada hora, marca diária por fila) ─► fila `queues`: fill {locationId, agencyId, queueId}
worker (RLS) ─► QueueFillService.fill(): horários que faltam, um post por transação curta
shared: queueSlots() + pickQueueItem() (funções puras, testadas lá)
```

Mesma base da recorrência (ADR-024): cada item guarda o conteúdo num **post-modelo oculto** (destinos sempre `DRAFT`), e cada horário vira um post comum com `queue_id`, `queue_item_id` e `queue_slot_at`. O modelo oculto reaproveita a coluna `posts.is_series_template`, que já esconde o post de listas, calendário, busca, conflitos, ações em massa, estatísticas e do `GET /posts/:id` (ADR-027). Sem dependências novas.

### 3.2 Dados (entram no `data-model.md` na tarefa 2)

Função imutável `queue_slots_valid(int[])`: 1 a 28 itens, sem repetição, cada um entre 0 e 10079.

**`content_queues` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| name | text | 1 a 60 (CHECK); único (`location_id`, `lower(name)`) |
| slots | int[] | Minuto da semana local: (dia ISO − 1) × 1440 + minuto do dia; CHECK `queue_slots_valid` |
| recycle | boolean | Padrão `true` |
| min_repeat_days | smallint | 7 a 365 (CHECK), padrão 30 |
| prioritize_new | boolean | Padrão `true` |
| paused_at | timestamptz nulo | |
| filled_at | timestamptz nulo | Último preenchimento concluído |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | Índice (`location_id`, `created_at`) |

**`content_queue_items` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| queue_id | uuid | FK composta (`queue_id`, `location_id`) → content_queues, `ON DELETE CASCADE` |
| template_post_id | uuid | FK composta (`template_post_id`, `location_id`) → posts, `ON DELETE CASCADE`; único (e único (`template_post_id`, `location_id`)) |
| position | int | ≥ 0 (CHECK); ordem na fila (reescrita inteira ao reordenar) |
| created_by | uuid FK → users | |
| created_at, updated_at | timestamptz | Índice (`queue_id`, `position`) |

**`posts` — colunas novas**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| queue_id | uuid nulo | FK composta (`queue_id`, `location_id`) → content_queues, `ON DELETE SET NULL (queue_id)` |
| queue_item_id | uuid nulo | FK composta (`queue_item_id`, `location_id`) → content_queue_items, `ON DELETE SET NULL (queue_item_id)` |
| queue_slot_at | timestamptz nulo | Instante do horário; único (`queue_id`, `queue_slot_at`) parcial onde `queue_id IS NOT NULL AND queue_slot_at IS NOT NULL` (inclui apagados: o horário pulado fica reservado, FIL-03.8); índice (`queue_item_id`, `queue_slot_at`) |

O uso de um item = posts com `queue_item_id` dele, não apagados (planejados ou já enviados); não há contador gravado.

Roles: `crm_app` com DML nas duas tabelas novas; `crm_system` lê só `content_queues` (`id`, `location_id`, `paused_at`, `filled_at`).

### 3.3 Regras puras (`packages/shared/src/queues.ts`)

- `slotOfWeek(weekday 1–7, minuteOfDay)` ↔ `parseSlotOfWeek(n)`.
- `queueSlots(slots, from, to, timeZone)`: instantes UTC de cada horário semanal com dia local em `[from, to]`, pelo `fromZonedParts` (hora local inexistente no horário de verão avança, como na recorrência), em ordem.
- `pickQueueItem({ items: { id, position, createdAt }[], uses: Map<itemId, Date[]>, slotAt, previousItemId, recycle, minRepeatDays, prioritizeNew })` → `itemId | null`: elegível = sem uso a menos de `minRepeatDays` de `slotAt` (antes ou depois) e, sem `recycle`, nunca usado. Com `prioritizeNew`, entre os elegíveis nunca usados, o de `createdAt` mais recente; senão (ou se não houver) o primeiro elegível na ordem de `position` depois do `previousItemId` (cíclico; sem anterior, desde o início).
- Schemas: `QueueSlot { weekday, time 'HH:MM' }`, `QueueSettingsBody` (`name`, `slots` 1–28 sem repetição, `recycle`, `minRepeatDays`, `prioritizeNew`; `strict()`), `QueueItemCreateBody` = `{ fromPostId, removeSource: boolean }`, `QueueItemUpdateBody` = o conteúdo do `PATCH` de post (legenda, comentário, mídia, destinos) + `version`, `QueueOrderBody { itemIds }` (a lista inteira, sem repetição), respostas `QueueSummary`, `QueueDetail`, `QueueItemSummary`, `QueuePlanResponse { weeks: { start, slots: { at, state: 'FILLED' | 'SKIPPED' | 'EMPTY', post?: { id, excerpt, platforms, status } }[] }[] }`.
- `PostSummary`/`PostDetail` e `CalendarItem` ganham `queueId: string | null`; `PostDetail` ganha `queue: { id, name } | null`.

### 3.4 Preencher e replanejar (`modules/queues/queue-fill.service.ts`)

- **`fill(locationId, queueId)`:** sai se a fila não existe ou está pausada. Lê os itens e os usos (posts não apagados dos itens, com `queue_slot_at`), e os horários de `queueSlots` de agora + 15 min a hoje + 28 dias (dia local). Para cada horário sem post com aquele `queue_slot_at` (apagado ou não), numa **transação curta própria**: trava a fila (`FOR NO KEY UPDATE`), relê os usos dos itens e o horário, escolhe com `pickQueueItem` (anterior = item do último horário preenchido antes deste); sem item, segue para o próximo horário. Com item: cria o post copiando o modelo (`queue_id`, `queue_item_id`, `queue_slot_at`, `planned_at`, autor = `created_by` do item) e agenda no instante pelo `PostsService.scheduleWithin`; erro de domínio desfaz e outra transação cria o rascunho (FIL-03.5); conflito na unicidade = já preenchido, segue (FIL-NF2). Aprovação como na materialização de série (`approvalFirstStage`, FIL-03.7). No fim, `filled_at = now`.
- **`replan(locationId, queueId)`:** numa transação, trava a fila e depois os posts futuros dela em ordem de id (a ordem do `holds.service`), e apaga (lógico, cancelando os destinos vivos, com `queue_slot_at = NULL` para o horário ser preenchido de novo) os que: `queue_slot_at > now + 15 min`; todos os destinos em `DRAFT`, `SCHEDULED` ou `ON_HOLD` (canceladas sozinhas ficam, como na recorrência); `version = 1`; e sem evento de aprovação com `user_id` ou `link_id`. Depois do commit, `fill`. Os preparados descartados vão depois do commit, como no apagar de post.
- **Varredura:** a cada ciclo do scheduler, com marca horária no Redis (`scheduler:queues-sweep:<hora>`), o `crm_system` lê as filas com `paused_at IS NULL` e enfileira `queues:fill` com `jobId` `queue-<queueId>-<dia UTC>` (uma vez por dia por fila; o horizonte anda um dia). O worker abre o contexto do tenant e chama `fill`.
- **Pausar/retomar/apagar:** `paused_at` + `replan` (sem preencher, porque pausada); retomar limpa `paused_at` e preenche; apagar roda o `replan` sem preencher, apaga (lógico) os modelos dos itens e a fila (as FKs soltam os posts que ficam).

### 3.5 API (`modules/queues`)

Base `/api/v1/locations/:locationId/queues`. Leituras com `POSTS_VIEW` e limite `metrics_read`; escritas com `POSTS_PUBLISH` e `posts_write`.

| Rota | Faz |
| --- | --- |
| `GET /queues` · `POST /queues` | Lista (`QueueSummary[]`) · cria (`QueueSettingsBody`) |
| `GET /queues/:queueId` · `PATCH` · `DELETE` | Detalhe com itens · muda configuração (replaneja) · apaga |
| `POST /queues/:queueId/pause` · `/resume` | Pausa · retoma |
| `POST /queues/:queueId/items` | `{ fromPostId, removeSource }`: copia o post (não apagado, não modelo) para um modelo oculto no fim da fila; com `removeSource`, o post precisa ter todos os destinos em `DRAFT` (`QUEUE_SOURCE_NOT_DRAFT`) e é apagado na mesma transação. Valida FIL-02.3. Replaneja |
| `GET /queues/:queueId/items/:itemId` · `PUT` · `DELETE` | Conteúdo do item no formato do `PostDetail` (para o composer) · edita (`QueueItemUpdateBody`, versão do modelo; replaneja) · remove (modelo apagado, replaneja) |
| `PUT /queues/:queueId/items/order` | `{ itemIds }`: a lista inteira e exata da fila, senão `VALIDATION_ERROR`; replaneja |
| `GET /queues/:queueId/plan` | `QueuePlanResponse` das próximas 4 semanas (FIL-04.1) |

Erros novos: `QUEUE_NOT_FOUND` (404), `QUEUE_ITEM_NOT_FOUND` (404), `QUEUE_NAME_TAKEN` (409), `QUEUE_LIMIT_REACHED` (409), `QUEUE_ITEM_LIMIT_REACHED` (409), `QUEUE_SOURCE_NOT_DRAFT` (409), `QUEUE_ITEM_INVALID` (422, com os problemas por rede). Reusa `POST_NOT_FOUND`, o conflito de versão do `PATCH` de post, `VALIDATION_ERROR`, `FORBIDDEN`, `RATE_LIMITED`. Auditoria: `queue.created`, `queue.updated`, `queue.paused`, `queue.resumed`, `queue.deleted`, `queue.item_added`, `queue.item_updated`, `queue.item_removed`, `queue.reordered` (com rótulos pt-BR na tela de auditoria do web); os posts criados pela fila registram `post.created` com `queueId`.

### 3.6 Web

- **Menu:** item "Filas" (ícone `ListOrdered`) na navegação da sub-conta, rota `/l/:locationId/filas`: tabela das filas (FIL-01.2) e "Nova fila".
- **`/l/:locationId/filas/:queueId`:** três blocos.
  - **Configuração:** nome; horários como linhas "dia + hora" com adicionar/remover; resumo "5 publicações por semana"; "Reciclar posts já publicados", "Intervalo mínimo entre repetições (dias)", "Priorizar posts novos"; "Pausar/Retomar" e "Apagar fila" com confirmação que avisa quantos posts futuros saem.
  - **Itens:** lista em ordem com miniatura, trecho, redes, usos, último uso e "Esgotado"; reordenar arrastando e por botões "Subir"/"Descer" (teclado); "Editar" abre o composer do item; "Remover" com confirmação; "Adicionar post" abre o composer em modo fila.
  - **Próximas 4 semanas:** semana a semana, cada horário com o estado (FIL-04.1) e link para o post.
- **Composer:** com `?fila=<queueId>` (ou a escolha "Adicionar à fila" no menu de saída, que pede a fila), o botão principal vira "Adicionar à fila": salva o rascunho e chama `POST items` com `removeSource: true`. Rota `/l/:locationId/filas/:queueId/itens/:itemId` reusa o formulário do composer com o conteúdo do item, sem agendar nem aprovação, salvando por `PUT`.
- **Reaproveitar:** no ranking de posts das Estatísticas e nas ações de post publicado, "Reaproveitar na fila" abre um diálogo para escolher a fila (`removeSource: false`). Só para `POSTS_PUBLISH`.
- **Calendário e lista:** ícone `ListOrdered` com `aria-label="Post da fila"`; o detalhe mostra "Da fila: <nome>" com link.

### 3.7 Testes

- Shared: `queueSlots` (ordem, horário de verão em `America/New_York`, virada da semana), `pickQueueItem` (novos primeiro do mais recente, rodízio cíclico, intervalo antes e depois, sem reciclar, nenhum elegível).
- Server (Testcontainers): criar fila e preencher 4 semanas; vazio sem itens; dois `fill` em paralelo sem duplicar horário nem item no intervalo (FIL-NF2); conta `NEEDS_REAUTH` vira rascunho; aprovação ligada nasce pendente; replanejar preserva post editado, aprovado por pessoa, cancelado sozinho e enviado; post apagado não volta; pausar, retomar e apagar; adicionar com `removeSource` e reaproveitar publicado; `QUEUE_ITEM_INVALID`; modelo fora de lista, calendário e `GET`; varredura do scheduler; FIL-NF1 e FIL-NF3; isolamento A × B; 429; privilégios do `crm_system`.
- Web: lista e "Nova fila"; configuração com horários; reordenar por botões; plano com os três estados; composer em modo fila; diálogo "Reaproveitar na fila"; ícone no calendário.
- E2E: criar fila com dois horários, adicionar um post pelo composer, ver o horário preenchido no plano e no calendário.

## 4. Tarefas

> Regras do modo entrega: cada tarefa com testes e `graphify update .`, commit `feat(filas): <resumo> [IDs]`. **Onda 1** num agente; **onda 2** com três agentes em paralelo (servidor, web da fila, web do composer e integrações); **onda 3** fecha. Os contratos de 3.3–3.5 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1
- [x] 1. **Contratos no shared + ADR-027**
  - `queues.ts` com testes, schemas e respostas, `queueId`/`queue` em `PostSummary`/`PostDetail`/`CalendarItem`, códigos de erro e mensagens pt-BR, ações de auditoria. ADR-027 (fila materializada reaproveitando o post-modelo oculto e `is_series_template`).
  - _Requisitos: FIL-01.1, FIL-03.2, FIL-03.3, FIL-03.6, FIL-05.3_
- [x] 2. **Schema com RLS**
  - `schema.prisma` + migration `20261221000000_filas` (função de CHECK, duas tabelas, colunas de `posts`, FKs compostas, únicos, índices, `ENABLE`/`FORCE`, políticas, grants por coluna ao `crm_system`); `data-model.md` no mesmo commit.
  - _Requisitos: FIL-03.8, FIL-05.2, FIL-NF2_

### Onda 2 (em paralelo)
- [x] 3. **Servidor: filas, itens, preenchimento**
  - `modules/queues` (service, controller, `QueueFillService`), fila `queues` e processor no worker, varredura no scheduler, `queueId` nas respostas e no calendário, testes de 3.7 (inclusive FIL-NF1–NF3) e isolamento.
  - _Requisitos: FIL-01.1–01.5, FIL-02.1–02.6, FIL-03.1–03.8, FIL-04.1, FIL-04.3, FIL-04.4, FIL-05.1–05.3, FIL-NF1–NF3_
- [x] 4. **Web: telas da fila**
  - Menu, lista, nova fila, configuração, itens com reordenação, plano de 4 semanas, rótulos de auditoria, testes de componente.
  - _Requisitos: FIL-01.1, FIL-01.2, FIL-01.4, FIL-01.5, FIL-02.4, FIL-02.5, FIL-04.1_
- [x] 5. **Web: composer, reaproveitar e calendário**
  - "Adicionar à fila" no composer, composer do item, diálogo "Reaproveitar na fila" no ranking e nas ações do post, ícone no calendário e na lista, "Da fila" no detalhe, testes.
  - _Requisitos: FIL-02.1, FIL-02.2, FIL-02.4, FIL-04.2_

### Onda 3
- [x] 6. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor, E2E da fila, status desta spec e do `README.md`.
  - _Requisitos: FIL-03.1, FIL-04.1, FIL-04.2_

## 5. Decisões para o dono aprovar

1. **Escopo:** filas com horários semanais, reciclagem com intervalo mínimo, "priorizar novos", pausa, visão das 4 semanas e "Reaproveitar na fila" no ranking. Categorias, tags, estatísticas por fila e RSS ficam para depois.
2. **Os itens trazem as contas:** a fila não tem contas fixas. Cada item publica nas contas e formatos com que foi criado, e a mesma fila pode misturar redes.
3. **Horizonte de 4 semanas como posts de verdade**, como a recorrência: aparecem no calendário, podem ser editados um a um e saem pelo motor.
4. **Mudar a fila replaneja só o que ninguém tocou:** posts futuros editados à mão, já aprovados por alguém ou já enviados ficam no horário. O resto é refeito com a nova ordem e as novas regras.
5. **Apagar um post da fila pula o horário:** ele não é preenchido de novo, para o sistema não desfazer a escolha do usuário.
6. **Aprovação igual à recorrência:** com aprovação ligada, cada post da fila nasce pedindo aprovação (ou já no cliente, conforme o modo), um a um.
7. **Só quem publica (MANAGER) mexe nas filas;** EDITOR e VIEWER veem.
8. **Reusa a coluna `is_series_template` para o modelo oculto do item**, sem renomeá-la (renomear exigiria mexer em todas as consultas e numa migration de risco), registrado no ADR-027.

## Changelog

| Data | Mudança |
| --- | --- |
| 16/12/2026 | Versão inicial em modo entrega. `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 16/12/2026 | Aprovada pelo dono, com as oito decisões da seção 5. |
| 16/12/2026 | Tarefa 1 (contratos no shared + ADR-027). Além da seção 3.3: `QueueSettingsUpdateBody` (PATCH só com os campos que mudam, ao menos um); `removeSource` com padrão `false`; `QueueItemUpdateBody` = `UpdatePostBody` sem `plannedAt` (o item não tem dia); `QueuePlanResponse` ganha `timezone`; `QueueSummary` traz `slots`, regras, `itemCount`, `nextAt`, `state` (`ACTIVE`, `PAUSED`, `NO_ITEMS_AVAILABLE`) e `pausedAt`; `QueueItemSummary` traz `useCount`, `lastUsedAt` e `exhausted`; constantes (`QUEUES_PER_LOCATION_MAX`, `QUEUE_ITEMS_MAX`, `QUEUE_HORIZON_DAYS`, `QUEUE_LEAD_MINUTES`…), `QUEUE_ERROR_MESSAGES` e rótulos pt-BR no shared. `queueSlots` funde em um os horários que a hora inexistente do horário de verão leva ao mesmo instante. `pickQueueItem`: "a menos de" é estrito (uso a exatamente `minRepeatDays` já libera); empate de `createdAt` entre novos fica com a maior `position`. `queueId` é obrigatório em `PostSummary`/`PostDetail` e opcional em `CalendarItem`; `queue` é obrigatório em `PostDetail`, e o servidor já preenche `queueId`/`queue` no `post-view` e `queueId` no calendário (adiantado da tarefa 3 para o typecheck seguir verde). |
| 16/12/2026 | Tarefa 2 (migration `20261221000000_filas`). Além da seção 3.2: `slots` como `int[]` com CHECK também de uma dimensão e sem nulos; CHECK do nome (1 a 60); FKs para `users` e `locations` com `RESTRICT`, como nas outras tabelas; o `crm_system` também não lê as colunas novas de `posts`. Teste de schema em `test/security/rls-filas.int-spec.ts`. |
| 16/12/2026 | Antes da onda 2: respostas das rotas fixadas pelo cliente `apps/web/src/features/queues/queues-api.ts` (acordo entre as tarefas 3, 4 e 5). `GET /queues` → `{ items: QueueSummary[] }`; `POST /queues`, `PATCH`, `pause`, `resume` e `PUT items/order` → `QueueDetail`; `DELETE` da fila e do item → 204; `POST items` → `QueueItemSummary`; `GET`/`PUT` do item → `PostDetail` do modelo (com `queueId` da fila); `GET plan` → `QueuePlanResponse`. Mensagens de erro do web vêm de `QUEUE_ERROR_MESSAGES` do shared. |
| 16/12/2026 | Tarefa 4 (web: telas da fila). Além da seção 3.6: "Filas" fica no menu da sub-conta depois de "Aprovações" (`POSTS_VIEW`); "Nova fila" abre um diálogo com o mesmo formulário da configuração e, ao criar, leva à tela da fila; os horários vão à api em ordem de dia e hora e o `PATCH` leva só os campos que mudaram; o arrasto dos itens é só para o ponteiro (`@dnd-kit/core`, já no projeto) e o teclado usa "Subir"/"Descer"; a confirmação de apagar a fila conta "até N" posts futuros pelos horários preenchidos do plano em rascunho, agendado ou retido (a api não informa quais foram mexidos); fila inexistente mostra "Fila não encontrada" com `QUEUE_ERROR_MESSAGES`; rótulos de auditoria já tinham entrado na tarefa 1. Sem mudança no `queues-api.ts`. |
| 16/12/2026 | Tarefa 5 (web: composer, reaproveitar e calendário). Além da seção 3.6: o composer não tinha "menu de saída", então "Adicionar à fila" é um botão no rodapé ao lado de "Agendar" (só `POSTS_PUBLISH` e só rascunho, todos os destinos em `DRAFT`); com `?fila=` vira o principal e "Agendar"/"Publicar agora" saem. Como o "Agendar", salva antes e abre a escolha da fila pela URL (`?acao=fila`, mantendo `?fila=`; o "Salvar rascunho" do post novo também mantém `?fila=`). A escolha é uma lista de opções com a fila da URL (ou a única) já marcada; sem filas, "Criar fila" leva a `/filas`. O web lê os problemas de `QUEUE_ITEM_INVALID` em `details.targets`, no formato do `POST_VALIDATION_FAILED`, e as mensagens de `QUEUE_ERROR_MESSAGES` entram no `postErrorMessage`. Composer do item: rota com `POSTS_VIEW`, formulário só para leitura sem `POSTS_PUBLISH`, título "Editar item da fila", botão "Salvar item", sem dia pretendido, destinos, aprovação nem série; o `PUT` leva o corpo do `PATCH` sem `plannedAt`. "Reaproveitar na fila" fica no Top 5 e na tabela de posts das Estatísticas (botão de ícone) e nas ações do post com algum destino publicado; a tela não muda. "Da fila: <nome>" aparece no topo do composer do post. |
| 16/12/2026 | Tarefa 3 (servidor). Além da seção 3.4–3.5: `GET plan` agrupa os horários de hoje a hoje + 27 dias em semanas de segunda a domingo (`weeks[].start` = a segunda, data local `AAAA-MM-DD`; `slots[].at` = instante ISO UTC), por isso 4 ou 5 semanas; horários já passados ficam de fora. `QUEUE_ITEM_INVALID` devolve `details.targets` no formato do `POST_VALIDATION_FAILED` (mesmo `TargetIssues` da validação do agendar, sem limite diário nem permissão de comentar, que dependem do horário e da conexão); sem conta conectada (nenhum destino com conta fora de `DISCONNECTED`), `targets: []` e `reason: 'NO_CONNECTED_ACCOUNT'`. Intocado no replanejamento também exige `coalesce(scheduled_at, planned_at) = queue_slot_at` (arrastar no calendário não muda a versão). `lastUsedAt` = maior `queue_slot_at` entre os usos (planejados inclusive, como `useCount`); `nextAt` = menor `coalesce(scheduled_at, planned_at)` futuro entre os posts vivos em `DRAFT`, `SCHEDULED` ou `ON_HOLD`; `NO_ITEMS_AVAILABLE` = ativa e sem esse próximo. Remover item apaga a linha do item (os posts ficam com `queue_item_id = NULL`) e o modelo (lógico); posições ficam com lacunas até reordenar. Apagar a fila apaga os itens antes da fila (na cascata única, o `SET NULL (queue_id)` reconferia a FK do item). Criar fila trava a linha da sub-conta para o teto de 20 valer com pedidos simultâneos. Editar item usa o mesmo `PostsService.updateWithin` do `PATCH` de post, no modelo. Extraídos de `series.service` sem mudar o comportamento: `dropUnsentPosts` e `createScheduledOrDraft` (`posts/occurrences.ts`); `createFromContent` ganha os campos de fila. Fila BullMQ `queues` com jobs concluídos guardados 48 h. Leituras com `metrics_read`, escritas com `posts_write`. |
| 16/12/2026 | Verificação completa (fechamento): o `QueuesWorkerModule` não fornecia o `AuditService` que o `QueueFillService` usa, e o processo worker não subia (23 arquivos de integração caíam no `beforeAll`; os testes das filas sobem a api, que tem o módulo completo, e não pegaram). Corrigido fornecendo o `AuditService` no módulo, como os outros módulos do worker; os 23 arquivos voltaram a passar (356 testes). Demais passos verdes: lint, format, typecheck, shared 978, web 617, server unit 546, E2E 20/20. |
| 16/12/2026 | Tarefa 6, E2E da fila (`e2e/tests/queues.spec.ts`, sub-conta "E2E Filas" e usuário `e2e-filas@e2e.local` próprios; o db-setup apaga posts, itens e filas das sub-contas E2E, também no teardown): criar a fila pelo menu com dois horários, "Adicionar post" → composer em modo fila → "Adicionar à fila", item na tela da fila, horários preenchidos e vazios nas próximas 4 semanas, ícone "Post da fila" na Lista e no Mês, "Da fila:" no composer, pausar e retomar. O intervalo mínimo vai a 7 dias no teste: com um item só e o padrão de 30, só um horário das 4 semanas seria preenchido (comportamento esperado de FIL-03.3). Nenhum bug de produto encontrado. E2E 25/25. |
| 16/12/2026 | Revisão de código do servidor (sem migration): (1) FIL-03.6 — mudar o fuso da sub-conta não duplica mais: o `fill` trava a fila e, antes de preencher, retira pela regra do replanejamento os posts intocados futuros cujo `queue_slot_at` não é mais um horário semanal no fuso atual; o `LocationsService` avisa depois do commit (`onTimezoneChanged`, registrado pelo módulo das filas, sem dependência circular) e a api enfileira `queues:fill-location` (`jobId` `location-<id>-tz-<epochMs>`), que o worker processa preenchendo as filas ativas da sub-conta. (2) FIL-04.3 — agendar, reagendar, mover, adiar, cancelar e decidir sobre destino vencido gravam `posts.updated_by` com a pessoa do contexto; o intocado passa a exigir também `updated_by IS NULL`. O agendamento do sistema (`scheduleWithin`: fila e série, mesmo dentro de uma requisição) e a criação com agendamento não gravam; a recorrência não lê `updated_by` e segue igual. (3) FIL-03.3/FIL-02.5 — uso de um item = posts dele não apagados e também os apagados com algum destino já enviado (`published_at` ou `PUBLISHING`, `RETRYING`, `PUBLISHED`, `FAILED`); o pulado que nunca saiu não conta (`itemUses` em `queue-store.ts`, usado pelo preenchimento e pela lista de itens). (4) Falha do `fill` depois de uma mudança enfileira `queues:fill` com `jobId` `queue-<id>-retry-<epochMinute>`, espera de 60 s e as 3 tentativas com backoff exponencial da fila. (5) FIL-03.3 — o intervalo mínimo usa o instante real do uso: `coalesce(min(published_at) dos destinos, scheduled_at, planned_at, queue_slot_at)` (a publicação é o fato; o horário agendado acompanha o post movido; o dia pretendido cobre o rascunho); o rodízio (FIL-03.2) segue a ordem dos horários, e `lastUsedAt` passa a ser esse instante. (6) `pickQueueItem` aceita 1 h de folga no intervalo (`QUEUE_REPEAT_SLACK_MS`): o horário semanal com intervalo de 7 dias não fica vazio na semana do horário de verão nem pelo atraso da publicação. (7) A varredura das filas ignora sub-contas arquivadas (`location.status = 'ACTIVE'`), como a dos relatórios. Achado na verificação: o `QueuesWorkerModule` não provia o `AuditService` (o worker não carrega o `AuditModule` global) e o processo worker não subia; passou a prover, como os outros módulos do worker. |
| 16/12/2026 | Tarefa 6 concluída; spec **Implementada**. Verificação final com tudo junto: lint, format, build, typecheck e regras de lint verdes; shared 979, web 617, server unit 546, integração 1701/1702 (77 arquivos), E2E 25/25. A falha, `[REL-NF2]` (CSV de 10.000 linhas em 13,6 s contra 5 s com a suíte inteira em paralelo), passa com o arquivo sozinho (10/10); já tinha falhado assim na spec 10, sem relação com as filas. A revisão de código do servidor achou sete defeitos (corrigidos com testes) e a verificação achou o worker sem `AuditService` (corrigido). |
