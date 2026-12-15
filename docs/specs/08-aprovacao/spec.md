# 08 — Aprovação (modo entrega) · Spec

> Status: **Implementado** (15/12/2026, modo entrega; aprovado em 15/12/2026) · Prefixo: `APR` · Depende de: 02 (Motor), 03 (Composer e calendário), 01 (convite público, formato do token) · Marco: M9 (primeira entrega)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez. O escopo foi escolhido pelo dono em 15/12/2026: aprovação interna e link de aprovação do cliente. Notificações (sino e e-mail) ficam para uma spec própria.

## 1. Contexto e escopo

Hoje a agência manda a prévia dos posts ao cliente (médico) fora do sistema e espera o "ok" por mensagem. Esta spec traz isso para dentro: o redator ou designer envia o post para aprovação, o social media aprova ou devolve com comentário, e o cliente aprova ou pede ajuste por um link público com validade, sem login. Se a sub-conta exigir aprovação, o post **não sai sem ela**.

Referência: seções 10.1.3 (status `pending_approval`), 10.1.6 (reagendar invalida a aprovação) e a linha "Gerenciar links" (link público de aprovação com expiração) de `docs/reference/spec-gestao-marketing-crm.md`; persona "Cliente (médico) — aprova posts por link público com expiração" em `visao.md`.

**Entra:**
- **Modo de aprovação por sub-conta:** `Sem aprovação` (padrão; nada muda), `Interna`, `Cliente` ou `Interna e cliente`.
- **Aprovação interna:** "Enviar para aprovação" (quem edita), "Aprovar" e "Pedir ajuste" com comentário (MANAGER), histórico no composer, selo no calendário e filtro "Aguardando aprovação".
- **Link de aprovação do cliente:** a equipe cria um link de um período (ex.: o mês), com nome do cliente e validade de 1 a 30 dias; o cliente abre no celular, vê a prévia de cada post como na rede, aprova ou pede ajuste com comentário, e vê o progresso. A equipe vê as decisões no composer e no calendário, copia, acompanha e revoga links.
- **Trava na publicação:** com aprovação exigida, destino que chega na hora sem o post aprovado fica retido (`ON_HOLD`, "Aguardando aprovação") e sai sozinho se for aprovado antes da hora, ou pede a decisão de vencido se for aprovado depois.

**Fora desta entrega:**
- Notificações (sino na plataforma e e-mail para a equipe ou para o cliente quando um link é criado ou uma decisão chega); o link é enviado pela própria equipe (WhatsApp, e-mail).
- Aprovação por destino (cada rede separada), vários aprovadores, aprovação em etapas configuráveis, prazos de aprovação.
- Cliente editar a legenda pelo link; anexos no comentário.
- Domínio próprio do link (white-label).

## 2. Requisitos (EARS)

### APR-01 — Modo de aprovação
- APR-01.1 — O sistema DEVE guardar por sub-conta um modo de aprovação: `NONE` (padrão), `INTERNAL`, `CLIENT` ou `INTERNAL_AND_CLIENT`, alterável nas configurações da sub-conta por quem tem `POSTS_PUBLISH`.
- APR-01.2 — ENQUANTO o modo for `NONE`, o sistema DEVE agendar e publicar como hoje, sem status de aprovação visível.
- APR-01.3 — QUANDO o modo mudar, o sistema DEVE aplicar a nova regra só às publicações que ainda não saíram; os status de aprovação dos posts ficam como estão.

### APR-02 — Aprovação interna
- APR-02.1 — ENQUANTO o modo incluir aprovação interna, quem tem `POSTS_EDIT` DEVE poder "Enviar para aprovação" um post em `NONE` ou `CHANGES_REQUESTED`, que passa a `PENDING_INTERNAL`.
- APR-02.2 — Quem tem `POSTS_PUBLISH` DEVE poder "Aprovar" um post `PENDING_INTERNAL` (vai a `APPROVED` no modo `INTERNAL` e a `PENDING_CLIENT` no modo `INTERNAL_AND_CLIENT`) ou "Pedir ajuste" com comentário obrigatório (vai a `CHANGES_REQUESTED`).
- APR-02.3 — QUANDO quem tem `POSTS_PUBLISH` agendar um post em `NONE` ou `PENDING_INTERNAL` no modo `INTERNAL`, o sistema DEVE considerá-lo aprovado por ele (`APPROVED`), registrando o evento; no modo `INTERNAL_AND_CLIENT`, o post vai a `PENDING_CLIENT`.
- APR-02.4 — O composer DEVE mostrar o status de aprovação, as ações que o usuário pode fazer e o histórico (quem, quando, ação, comentário, versão do post).
- APR-02.5 — O calendário (cartão e lista) DEVE mostrar um selo do status de aprovação, e os filtros DEVEM ganhar "Aguardando aprovação" (internos ou do cliente) e "Ajuste pedido".

### APR-03 — Link de aprovação do cliente
- APR-03.1 — ENQUANTO o modo incluir o cliente, quem tem `POSTS_PUBLISH` DEVE poder criar um link com: período (de 1 a 62 dias), nome de quem aprova (opcional, até 120 caracteres), validade de 1 a 30 dias (padrão 7) e a opção "Enviar ao cliente os posts do período" (no modo `CLIENT`, leva os posts do período em `NONE` ou `CHANGES_REQUESTED` a `PENDING_CLIENT`).
- APR-03.2 — QUANDO o link for criado, o sistema DEVE mostrar a URL completa uma única vez, com botão de copiar; depois, só o fim do token e os dados do link.
- APR-03.3 — Quem tem `POSTS_PUBLISH` DEVE poder "Enviar ao cliente" um post (no modo `CLIENT`, de `NONE` ou `CHANGES_REQUESTED` a `PENDING_CLIENT`).
- APR-03.4 — QUANDO o cliente abrir o link válido, o sistema DEVE mostrar o nome da agência e da sub-conta, o período e, em ordem de data, cada post do período que esteja em `PENDING_CLIENT`, `APPROVED` ou `CHANGES_REQUESTED` pelo cliente, com a prévia de cada destino como na rede (legenda, mídia, conta), data e hora no fuso da sub-conta e o status, além do progresso "N de M aprovados".
- APR-03.5 — O cliente DEVE poder "Aprovar" ou "Pedir ajuste" (comentário obrigatório, até 2.000 caracteres) em cada post `PENDING_CLIENT`; a decisão vale para a versão que ele viu.
- APR-03.6 — SE o post tiver mudado depois que o cliente abriu a página, ENTÃO o sistema DEVE recusar a decisão (`POST_CHANGED`) e mostrar a versão nova.
- APR-03.7 — SE o link não existir, estiver vencido ou revogado, ENTÃO o sistema DEVE mostrar uma mensagem única "Este link não é mais válido. Peça um novo à agência.", sem dizer qual dos três.
- APR-03.8 — A equipe DEVE ver a lista de links da sub-conta (cliente, período, validade, situação, última visita, quantos aprovados/pendentes/com ajuste) e poder revogar um link.
- APR-03.9 — A página do cliente DEVE funcionar a 375 px, por teclado, sem mostrar comentários internos, nomes de usuários da equipe nem nada de outra sub-conta, e com o token fora da URL de requisição (fragmento, como o convite da spec 01).

### APR-04 — Edição depois da decisão
- APR-04.1 — QUANDO o conteúdo de um post `APPROVED` mudar (legenda, comentário, mídia, contas, formato ou opções), o sistema DEVE voltar o status à primeira etapa exigida pelo modo (`PENDING_INTERNAL` ou `PENDING_CLIENT`), exceto no modo `INTERNAL` com a edição feita por quem tem `POSTS_PUBLISH`, que mantém `APPROVED` (APR-02.3).
- APR-04.2 — Mudar só o horário (reagendar, arrastar, adiar em massa) NÃO DEVE mudar o status de aprovação.
- APR-04.3 — Um post `PENDING_CLIENT` editado DEVE continuar `PENDING_CLIENT`, e o cliente passa a ver a versão nova.

### APR-05 — Trava na publicação
- APR-05.1 — ENQUANTO o modo não for `NONE`, SE um destino chegar à hora de publicar com o post fora de `APPROVED`, ENTÃO o sistema NÃO DEVE enviá-lo e DEVE retê-lo em `ON_HOLD` com o motivo `APPROVAL_PENDING` ("Aguardando aprovação").
- APR-05.2 — QUANDO um post com destinos retidos por `APPROVAL_PENDING` for aprovado, o sistema DEVE voltar a `SCHEDULED` os destinos com horário no futuro e passar a `OVERDUE` (decisão de vencido da spec 02) os de horário já passado.
- APR-05.3 — Rascunhos e agendamentos continuam permitidos sem aprovação: a trava age só na hora do envio.

### APR-06 — Acesso, isolamento e limites
- APR-06.1 — Ações internas usam as permissões existentes: enviar para aprovação `POSTS_EDIT`; aprovar, pedir ajuste, enviar ao cliente, links e modo `POSTS_PUBLISH`; ver status, histórico e links `POSTS_VIEW`.
- APR-06.2 — Post, link ou decisão de outra sub-conta DEVE responder 404, e as rotas internas novas entram na suíte de isolamento; o link só dá acesso aos posts da sua sub-conta e do seu período.
- APR-06.3 — Toda rota nova DEVE ter limite nomeado (as públicas, por IP e token), com 429 `RATE_LIMITED` e `Retry-After`.
- APR-06.4 — Toda transição de aprovação DEVE gerar um evento no histórico do post e uma linha de auditoria; as decisões do cliente ficam com o nome do link, sem dados pessoais além do nome informado.

### Não funcionais
- APR-NF1 — A página do cliente DEVE carregar em p95 ≤ 1,5 s com 60 posts no período.
- APR-NF2 — Nenhum destino de uma sub-conta com aprovação exigida DEVE ser enviado sem o post `APPROVED` (teste com o publisher falso, inclusive em corrida entre aprovar e publicar).

## 3. Design

### 3.1 Visão geral

```
Equipe   composer/calendário ─ POST /posts/:id/approval {action, comment} ─► ApprovalService (máquina de estados)
         configurações       ─ PUT /locations/:id/approval-mode
         /l/:id/aprovacoes   ─ POST/GET/DELETE approval-links
Cliente  /aprovar#<token> ─ POST /api/v1/approval-links/inspect {token}  ─► posts do período (prévia)
                          ─ POST /api/v1/approval-links/decisions {token, postId, version, decision, comment}
Motor    publish.processor: antes do ponto sem volta, confere modo + approval_status → ON_HOLD APPROVAL_PENDING
         ApprovalService ao aprovar: libera os retidos (SCHEDULED ou OVERDUE)
```

### 3.2 Máquina de estados (shared, `packages/shared/src/approval.ts`)

`approvalTransition(mode, status, action, actor: 'EDITOR' | 'MANAGER' | 'CLIENT') → nextStatus | erro`, função pura usada pela api e pelo web (para mostrar os botões):

| Ação | De | Para (por modo) | Quem |
| --- | --- | --- | --- |
| `SUBMIT` | `NONE`, `CHANGES_REQUESTED` | `PENDING_INTERNAL` (INTERNAL, INTERNAL_AND_CLIENT) | POSTS_EDIT |
| `APPROVE` | `PENDING_INTERNAL` | `APPROVED` (INTERNAL) · `PENDING_CLIENT` (INTERNAL_AND_CLIENT) | POSTS_PUBLISH |
| `REQUEST_CHANGES` | `PENDING_INTERNAL` | `CHANGES_REQUESTED` | POSTS_PUBLISH |
| `SEND_TO_CLIENT` | `NONE`, `CHANGES_REQUESTED` | `PENDING_CLIENT` (CLIENT) | POSTS_PUBLISH |
| `CLIENT_APPROVE` | `PENDING_CLIENT` | `APPROVED` | cliente (link) |
| `CLIENT_REQUEST_CHANGES` | `PENDING_CLIENT` | `CHANGES_REQUESTED` | cliente (link) |
| `AUTO_APPROVE` (agendar, APR-02.3) | `NONE`, `PENDING_INTERNAL` | `APPROVED` (INTERNAL) · `PENDING_CLIENT` (INTERNAL_AND_CLIENT) | POSTS_PUBLISH, ao agendar |
| `RESET` (edição, APR-04.1) | `APPROVED` | primeira etapa do modo | sistema |

Transição inválida → 409 `APPROVAL_INVALID_TRANSITION`; modo `NONE` → 409 `APPROVAL_DISABLED`. No modo `CLIENT`, um `CHANGES_REQUESTED` pelo cliente volta com `SEND_TO_CLIENT` depois do ajuste; no `INTERNAL_AND_CLIENT`, com `SUBMIT`.

### 3.3 Dados (entram no `data-model.md` na tarefa 2, depois da aprovação)

Enums novos: `approval_mode` (`NONE`, `INTERNAL`, `CLIENT`, `INTERNAL_AND_CLIENT`) · `approval_status` (`NONE`, `PENDING_INTERNAL`, `PENDING_CLIENT`, `CHANGES_REQUESTED`, `APPROVED`) · `approval_action` (as ações de 3.2). `post_hold_reason` ganha `APPROVAL_PENDING`.

- **`locations.approval_mode`** `approval_mode`, padrão `NONE`.
- **`posts.approval_status`** `approval_status`, padrão `NONE`; **`posts.approved_version`** int nulo (versão do post na última aprovação). Índice (`location_id`, `approval_status`) parcial onde `approval_status <> 'NONE' AND deleted_at IS NULL`.

**`post_approval_events` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| post_id, location_id | uuid | FK composta → posts (`id`, `location_id`), `ON DELETE CASCADE` |
| action | `approval_action` | |
| from_status, to_status | `approval_status` | |
| post_version | int | |
| user_id | uuid FK → users nulo | Nulo nas ações do cliente e do sistema |
| link_id | uuid nulo | FK composta (`link_id`, `location_id`) → approval_links, nas ações do cliente |
| comment | text nulo | ≤ 2.000 (CHECK); obrigatório nos pedidos de ajuste (CHECK por ação) |
| created_at | timestamptz | Índice (`post_id`, `created_at`) |

**`approval_links` — classe Tenant**
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | Único (`id`, `location_id`) |
| location_id | uuid FK → locations | |
| token_hash | text único | SHA-256 do segredo (formato de token do ADR-017) |
| token_hint | text | Últimos 4 caracteres, para a lista |
| client_name | text nulo | ≤ 120 |
| from_date, to_date | date | Dias locais; `to_date - from_date` entre 0 e 61 (CHECK) |
| expires_at | timestamptz | Criação + 1 a 30 dias |
| revoked_at | timestamptz nulo | |
| revoked_by | uuid FK → users nulo | |
| last_viewed_at | timestamptz nulo | |
| created_by | uuid FK → users | |
| created_at | timestamptz | Índice (`location_id`, `created_at desc`) |

Roles: `crm_app` com DML nas tabelas e colunas novas; `crm_system` não lê nada novo (a trava fica no worker, com RLS).

### 3.4 Aprovação interna e trava (api)

- **`ApprovalService` (`modules/approvals`):** `act(locationId, postId, { action, comment, version })` trava o post (`lockPost`), confere a versão (`POST_CHANGED` se diferente), aplica `approvalTransition`, grava `posts.approval_status` (e `approved_version` em `APPROVED`), o evento e a auditoria (`post.approval_<ação>`), e, ao chegar a `APPROVED`, libera os destinos `ON_HOLD`/`APPROVAL_PENDING` (APR-05.2) na mesma transação, chamando o dispatcher depois do commit como o `resolve` faz.
- **Rotas:** `POST /api/v1/locations/:locationId/posts/:postId/approval` `{ action: 'SUBMIT' | 'APPROVE' | 'REQUEST_CHANGES' | 'SEND_TO_CLIENT', comment?, version }` (permissão por ação, `posts_write`) → `PostDetail`; `GET .../posts/:postId/approval-events` (`POSTS_VIEW`) → eventos com nome do usuário ou do link; `PUT /api/v1/locations/:locationId/approval-mode` `{ mode }` (`POSTS_PUBLISH`, `posts_write`).
- **Ganchos no `PostsService`:** em `update`, se o conteúdo mudou e o status é `APPROVED`, aplicar `RESET` (APR-04.1); em `schedule`/`create` com agendamento por quem tem `POSTS_PUBLISH`, aplicar `AUTO_APPROVE` quando couber (APR-02.3). `PostSummary`, `PostDetail` e `CalendarItem` ganham `approvalStatus`; `PostDetail` ganha `approvalMode` (da sub-conta). Filtro novo `approval` (`PENDING` = `PENDING_INTERNAL|PENDING_CLIENT`, `CHANGES_REQUESTED`) em `ListPostsQuery` e `CalendarQuery`.
- **Trava (`publish.processor`/`publish.service`):** antes do ponto sem volta (`send_started_at`), ler `locations.approval_mode` e `posts.approval_status` na mesma transação que reserva o envio; se o modo não for `NONE` e o status não for `APPROVED`, mover o destino a `ON_HOLD` com `APPROVAL_PENDING` e não enviar. O `prepare` pode rodar (não publica nada). A corrida aprovar × publicar é serializada pela trava do post.

### 3.5 Link do cliente (api)

- **Token:** mesmo formato e funções do convite de conexão (ADR-017: `b64url(agencyId).b64url(locationId).segredo`, SHA-256 no banco), em `modules/approvals/approval-link-token.ts` reusando o código de `connect-invite-token.ts` (extrair para `common/` se ficar idêntico).
- **Internas (`POSTS_PUBLISH`, limite `posts_write`; lista com `POSTS_VIEW`):** `POST /api/v1/locations/:locationId/approval-links` `{ fromDate, toDate, clientName?, expiresInDays, includePosts }` → `{ link, url }` (a URL só aqui: `${APP_URL}/aprovar#<token>`); com `includePosts` no modo `CLIENT`, aplica `SEND_TO_CLIENT` aos posts do período em `NONE`/`CHANGES_REQUESTED` (mesmo service, uma transação por post). `GET .../approval-links` → lista com contagens. `POST .../approval-links/:linkId/revoke`.
- **Públicas (`@Public()`, limite novo `approval_public` 60/min por IP + token):**
  - `POST /api/v1/approval-links/inspect` `{ token }` → `{ agencyName, locationName, timezone, fromDate, toDate, clientName, posts: ApprovalPostView[], counts }`; abre o contexto do RLS pelos ids do token, confere hash, validade e revogação (inválido → 404 `APPROVAL_LINK_INVALID` com a mensagem única), grava `last_viewed_at`. `ApprovalPostView` = `{ id, version, at, status, targets: [{ platform, accountName, accountAvatarUrl, format, caption, firstComment }], media: [{ url, kind, width, height }], lastClientComment }`; posts do período (pelo `coalesce(scheduled_at, planned_at)` no fuso), não apagados, não modelo, com status de 3.2 visíveis ao cliente (APR-03.4). Nada de comentários internos.
  - `POST /api/v1/approval-links/decisions` `{ token, postId, version, decision: 'APPROVE' | 'REQUEST_CHANGES', comment? }` → o `ApprovalPostView` atualizado; o post precisa estar no período do link (senão 404 `POST_NOT_FOUND`).

### 3.6 Web

- **Configurações da sub-conta (`pages/location/settings-page.tsx`):** bloco "Aprovação" com os quatro modos e a explicação de cada um.
- **Composer:** faixa de aprovação acima dos destinos (status, ações permitidas por `approvalTransition` + permissão, comentário obrigatório no "Pedir ajuste"), histórico recolhível; os erros `APPROVAL_*` e `POST_CHANGED` com mensagens pt-BR.
- **Calendário e lista:** selo (`Aguardando aprovação`, `Aguardando cliente`, `Ajuste pedido`, `Aprovado`) e os filtros de APR-02.5 na barra; destino retido mostra "Aguardando aprovação".
- **Links (`/l/:locationId/aprovacoes`, item "Aprovações" no menu da sub-conta):** lista de APR-03.8, "Novo link" (período com atalho "próximo mês", cliente, validade, "Enviar ao cliente os posts do período"), diálogo com a URL e "Copiar", "Revogar" com confirmação.
- **Página do cliente (`/aprovar`, rota pública sem menu, como `/conectar`):** token do fragmento para o `sessionStorage` + `history.replaceState`; cabeçalho com agência, sub-conta, período e progresso; lista por dia com a prévia de cada destino reusando `features/posts/previews` (Instagram e Facebook; TikTok e YouTube com a prévia simples existente); botões "Aprovar" e "Pedir ajuste" (caixa de comentário) por post; status depois da decisão; mensagem única de link inválido; 375 px.

### 3.7 Permissão, limite e erros

- Sem permissão nova (APR-06.1).
- Limite novo `approval_public` (60/min, IP + token).
- Erros novos: `APPROVAL_DISABLED` (409), `APPROVAL_INVALID_TRANSITION` (409), `APPROVAL_COMMENT_REQUIRED` (400), `APPROVAL_LINK_INVALID` (404), `APPROVAL_LINK_NOT_FOUND` (404, interno), `POST_CHANGED` (409, se ainda não existir um código igual no motor — reusar o de concorrência otimista se houver).
- Auditoria: `post.approval_submitted`, `post.approval_approved`, `post.approval_changes_requested`, `post.approval_sent_to_client`, `post.approval_client_approved`, `post.approval_client_changes_requested`, `post.approval_reset`, `location.approval_mode_changed`, `approval_link.created`, `approval_link.revoked` (rótulos pt-BR no web).

### 3.8 Testes

- Shared: tabela completa de `approvalTransition` (todas as combinações modo × status × ação × papel).
- Server: cada transição pela api com permissões (EDITOR × MANAGER); `AUTO_APPROVE` ao agendar; `RESET` na edição de conteúdo e não no reagendar; trava: destino vencendo sem aprovação vai a `ON_HOLD APPROVAL_PENDING` e nada é enviado (publisher falso); aprovação libera (futuro → `SCHEDULED`, passado → `OVERDUE`); corrida aprovar × publicar (APR-NF2); link: criar com `includePosts`, inspect, decisões, `POST_CHANGED`, vencido/revogado/inexistente com a mesma resposta, post fora do período → 404, sem comentários internos na resposta, APR-NF1 com 60 posts; isolamento A × B (internas) e token de A não lê B; 429.
- Web: botões por papel e status, comentário obrigatório, selos e filtros, configurações, página de links, página do cliente (decisões, `POST_CHANGED`, link inválido, axe, 375 px).
- E2E (Playwright): editor envia → manager aprova; manager cria link → página do cliente aprova um e pede ajuste noutro → composer mostra o comentário.

## 4. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(aprovacao): <resumo> [IDs]`. **Onda 1** num agente (1 e 2); **onda 2** em paralelo, um agente por tarefa; **onda 3** fecha. Os contratos de 3.2–3.7 são o acordo entre as tarefas paralelas.

### Onda 1

- [x] 1. **Contratos no shared + ADR-026**
  - `approval.ts` (`approvalTransition`, rótulos pt-BR) com testes, schemas (`ApprovalActionBody`, `ApprovalModeBody`, `ApprovalLinkCreateBody`, respostas, `ApprovalPostView`, `ApprovalInspectBody`, `ApprovalDecisionBody`), `approvalStatus`/`approvalMode` em `PostSummary`/`PostDetail`/`CalendarItem`, filtro `approval`, `APPROVAL_PENDING` nos motivos de retenção (rótulo), limite `approval_public`, erros e mensagens, ações de auditoria com rótulos no web. ADR-026 (aprovação como trava no envio, não no agendamento).
  - _Requisitos: APR-01.1, APR-02.1–02.3, APR-03.7, APR-04.1, APR-06.3_
- [x] 2. **Schema com RLS**
  - Migration `<timestamp>_aprovacao` (enums, colunas em `locations` e `posts`, valor novo em `post_hold_reason`, `post_approval_events`, `approval_links`, CHECKs, índices, `ENABLE`/`FORCE`, políticas, grants); `data-model.md`; `post-view`/`calendar` devolvendo `approvalStatus` (lido de verdade).
  - _Requisitos: APR-01.1, APR-06.2, APR-06.4_

### Onda 2 (em paralelo, depois da 1 e da 2)

- [x] 3. **Aprovação interna e trava na api**
  - `ApprovalService`, rotas de ação, eventos e modo, ganchos `RESET`/`AUTO_APPROVE` no `PostsService`, filtro `approval` na lista e no calendário, trava no `publish`, liberação ao aprovar, testes (inclusive APR-NF2) e isolamento.
  - _Requisitos: APR-01.1–01.3, APR-02.1–02.3, APR-04.1–04.3, APR-05.1–05.3, APR-06.1–06.4, APR-NF2_
- [x] 4. **Link de aprovação na api**
  - Token, rotas internas e públicas, `includePosts` (pelo `ApprovalService.act` da tarefa 3 — combinar a assinatura em 3.4; até a tarefa 3 chegar, um método provisório no mesmo arquivo com a mesma assinatura), testes (inclusive APR-NF1) e isolamento.
  - _Requisitos: APR-03.1–03.9, APR-06.2, APR-06.3, APR-NF1_
- [x] 5. **Web da equipe**
  - Configurações, faixa e histórico no composer, selos e filtros no calendário, página de links; testes.
  - _Requisitos: APR-01.1, APR-02.4, APR-02.5, APR-03.1–03.3, APR-03.8_
- [x] 6. **Página do cliente**
  - Rota pública `/aprovar`, prévia por destino, decisões, link inválido, 375 px; testes.
  - _Requisitos: APR-03.4–03.7, APR-03.9_

### Onda 3

- [x] 7. **Fechamento**
  - Verificação completa, revisão de código do servidor, E2E de 3.8, status desta spec e do `README.md`.
  - _Requisitos: APR-02.2, APR-03.5, APR-05.1, APR-NF2_

## 5. Decisões para o dono aprovar

1. **Escopo:** aprovação interna e link do cliente; notificações (sino e e-mail) ficam para depois — o link é enviado pela equipe.
2. **Modo por sub-conta**, com `Sem aprovação` como padrão: nada muda para os clientes atuais até alguém ligar.
3. **A trava é no envio, não no agendamento:** dá para montar o mês todo no calendário e mandar o link; o que chegar à hora sem aprovação fica retido e sai sozinho se for aprovado a tempo.
4. **O social media aprova ao agendar** no modo interno (não precisa aprovar o próprio post).
5. **Editar o conteúdo de um post aprovado pede nova aprovação; mudar só o horário, não.**
6. **Aprovação vale para o post inteiro** (todas as redes juntas), não para cada rede.
7. **Link por período** (até 62 dias), com validade de 1 a 30 dias, sem login, revogável, mostrando só os posts enviados ao cliente.

## Changelog

| Data | Mudança |
| --- | --- |
| 15/12/2026 | Versão inicial em modo entrega (aprovação interna e link do cliente). `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 15/12/2026 | Aprovada pelo dono, com as sete decisões da seção 5. |
| 15/12/2026 | Tarefa 1: `packages/shared/src/approval.ts` (`approvalTransition`, `allowedApprovalActions`, `approvalActorFor`, rótulos) e `schemas/approvals.ts`. Desvios: `POST_CHANGED` não foi criado — reusa `POST_VERSION_CONFLICT` (409) do motor, como a seção 3.7 prevê (`postChanged` em `approvals.errors.ts` é alias de `postVersionConflict`); as linhas de 3.2 sem modo (`REQUEST_CHANGES`, `CLIENT_APPROVE`, `CLIENT_REQUEST_CHANGES`) valem em qualquer modo diferente de `NONE`, para um post que ficou numa etapa depois de o modo mudar (APR-01.3) poder ser decidido; ator sem direito à ação também responde `APPROVAL_INVALID_TRANSITION` (a api já recusa antes com 403); `RESET` recebe o papel de quem editou (`EDITOR`/`MANAGER`); comentário obrigatório conferido no zod (400 `VALIDATION_ERROR`) e, no server, por `APPROVAL_COMMENT_REQUIRED`. O filtro `approval` entra só no contrato; aplicá-lo na lista e no calendário é da tarefa 3. |
| 15/12/2026 | Tarefa 2: migration `20261218000000_aprovacao`; `post-view` e `calendar` devolvem `approvalStatus` (e `approvalMode` no detalhe) lidos do banco. CHECKs além de 3.3 registrados no `data-model.md`. Os campos `approvalStatus`/`approvalMode` do shared e o motivo `APPROVAL_PENDING` dependem do enum do Prisma: o server só compila com as duas tarefas juntas. |
| 15/12/2026 | Tarefa 3: `modules/approvals` (`ApprovalService.act(locationId, postId, { action, comment, version }, actor)` com `actor` = `USER`/`CLIENT`/`SYSTEM`; `events`; `setMode`), funções de transição em `approval-store.ts` usadas também pelo `PostsService` (`AUTO_APPROVE` em `create`/`schedule` por quem publica; `RESET` em `update` quando muda legenda, comentário, mídia ou destinos), filtro `approval` na lista, nos ids e no calendário, e a trava em `PublishService.reserve` (mesma transação e trava do post). Desvios: o cliente pode mandar `APPROVE`/`REQUEST_CHANGES` com `actor.kind = 'CLIENT'` (o service troca por `CLIENT_*`); `PUT approval-mode` devolve o `LocationDetailDto` (com `approvalMode`, que entra também em `GET /locations/:id`); o evento do `RESET` fica como `SYSTEM` no histórico (`user_id` nulo) e a auditoria guarda quem editou; `AUTO_APPROVE` é auditado como `post.approval_approved` com `auto: true` (3.7 não tinha ação própria); voltar o modo a `NONE` libera os destinos retidos por `APPROVAL_PENDING` pela regra de APR-05.2 (sem isso ficariam presos, já que a trava não age mais); o `PostDispatcher` passa a ser exportado pelo `PostsModule`. Pendente para decisão: ocorrências de série materializadas pelo worker (sem usuário no contexto) nascem em `NONE` e ficam retidas no envio quando o modo exige aprovação. |
| 15/12/2026 | Tarefa 6: página `/aprovar` em `apps/web/src/features/approvals/public-approval-*`. Desvios: a decisão recusada por versão chega como `POST_VERSION_CONFLICT` (409, ver tarefa 1) e a página mostra o texto próprio do cliente "Este post mudou. Veja a versão nova." (não a mensagem da equipe) e recarrega o inspect; o token é lido de `#<token>` e também de `#token=<token>` (formato do convite da spec 01); o progresso "N de M aprovados" é contado dos posts carregados (fica certo logo após cada decisão, sem novo inspect); status com rótulos próprios para o cliente ("Aguardando sua aprovação", "Aprovado", "Ajuste pedido"). |
| 15/12/2026 | Tarefa 4: link do cliente na api (`modules/approvals`: `approval-links.service.ts`, `approval-links.controller.ts`, `public-approval-links.controller.ts`, `approval-link-token.ts`, `approval-links.module.ts`). O formato do token foi extraído para `common/security/tenant-token.ts` (idêntico ao do convite; `connect-invite-token.ts` reexporta com os nomes antigos). Desvios: conflito de versão na decisão responde `POST_VERSION_CONFLICT` (ver tarefa 1); token fora do formato responde 400 `VALIDATION_ERROR` (o schema é o do convite) e só o token bem formado inexistente/vencido/revogado (ou com a sub-conta arquivada) dá 404 `APPROVAL_LINK_INVALID`; criar link fora dos modos com cliente responde 409 `APPROVAL_DISABLED`; `includePosts` só age no modo `CLIENT` (no `INTERNAL_AND_CLIENT` o post chega ao cliente pela aprovação interna) e pula, sem falhar a criação, o post que mudou entre a leitura e a ação; `CHANGES_REQUESTED` só aparece ao cliente (e nas contagens da lista) quando o último evento que levou a ele é `CLIENT_REQUEST_CHANGES`; destinos cancelados e mídias do tipo documento ficam fora da prévia; `approval_public` entra na lista de limites que falham fechados sem o Redis; a lista interna também usa o limite `posts_write`. Enquanto a tarefa 3 não chega, `approval.service.ts` e `approvals.module.ts` são provisórios (sem liberar destinos retidos), a substituir pelos da tarefa 3. |
| 15/12/2026 | Tarefa 5 (web da equipe): bloco "Aprovação" nas configurações, faixa e histórico no composer (`features/approvals/approval-bar.tsx`), selos no card e na Lista, filtro `?aprovacao=` (`PENDING` ou `CHANGES_REQUESTED`) na barra do calendário (escondido no modo `NONE`), página `/l/:locationId/aprovacoes` (item "Aprovações" no menu, `POSTS_VIEW`). Desvios: o `LocationDetailDto` do shared não traz `approvalMode` e não há rota que leia o modo da sub-conta; o web lê `approvalMode` de `GET /locations/:id` como campo opcional (`features/approvals/location-mode.ts`, ausente = `NONE`) — **a tarefa 3 precisa devolvê-lo nessa rota** (e o shared declará-lo no fechamento). A lista de links é paginada (`ApprovalLinkList`); a mudança de post durante a decisão é tratada como `POST_VERSION_CONFLICT` (e `POST_CHANGED`, se vier). O destino retido por aprovação mostra "Aguardando aprovação" no painel dos destinos. |
| 15/12/2026 | Tarefa 7 (parte: web e E2E): `LocationDetailDto` declara `approvalMode` e o web o lê sem cast (`features/approvals/location-mode.ts`; sem sub-conta carregada vale `NONE`). E2E `e2e/tests/approvals.spec.ts` (APR-02.2, APR-03.1, APR-03.2, APR-03.5) numa sub-conta própria, "E2E Aprovação", com um EDITOR e um MANAGER novos; o db-setup apaga os links de aprovação e volta o modo de aprovação de todas as sub-contas E2E a `NONE` a cada execução e no teardown, para os E2E do calendário, do loop e dos relatórios seguirem sem aprovação. O EDITOR não agenda (sem `POSTS_PUBLISH`): o cenário usa um rascunho enviado para aprovação. |
| 15/12/2026 | Tarefa 7, revisão de código do servidor. Decisão do ponto pendente da tarefa 3: a ocorrência de série materializada (pelo worker ou pela api) numa sub-conta com modo ≠ `NONE` nasce na primeira etapa do modo (`approvalFirstStage`), com evento do sistema no histórico (`SUBMIT` → `PENDING_INTERNAL` ou `SEND_TO_CLIENT` → `PENDING_CLIENT`, sem usuário) e auditoria sem usuário; no modo `NONE` continua `NONE`. O primeiro post da série, agendado por quem publica, segue aprovado pelo `AUTO_APPROVE` (APR-02.3). Correções: (1) `AUTO_APPROVE` só ao agendar um rascunho (todos os destinos vivos em `DRAFT`): reagendar ou arrastar um post já agendado e pendente não o aprova mais (APR-04.2); (2) `includePosts` não manda ao cliente post já publicado, em envio, parcialmente falho ou cancelado (só `DRAFT`, `SCHEDULED`, `ON_HOLD` e `FAILED`); (3) a trava no envio falha fechada: sem a sub-conta visível, o destino de post não aprovado fica retido. |
| 15/12/2026 | Tarefa 7 concluída; spec **Implementada**. Verificação completa em 15/12/2026: lint, format, typecheck verdes; shared 928, web 557, server unit 496, integração 1510/1511 (a falha, `queue-shutdown` com 15,09 s contra 15 s sob carga, passa sozinha em 8 s); E2E 17/17. Ponto para o dono: no modo `INTERNAL`, a série agendada por quem publica tem o primeiro post aprovado e as demais ocorrências pedem aprovação uma a uma. |
