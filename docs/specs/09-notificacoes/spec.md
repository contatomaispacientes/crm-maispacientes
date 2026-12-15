# 09 — Notificações (modo entrega) · Spec

> Status: **Implementado** (15/12/2026, modo entrega; aprovado em 15/12/2026) · Prefixo: `NOT` · Depende de: 08 (Aprovação), 07 (Relatórios), 02 (Motor), 01 (Conexões) · Marco: M10
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez. Escolhida pelo dono em 15/12/2026 como próxima spec; fecha o que a spec 08 deixou para depois ("Notificações: sino e e-mail").

## 1. Contexto e escopo

Hoje o sistema só manda e-mail em três casos (conta precisando reconectar ou perto de vencer, falha de publicação, contas conectadas pelo convite) e não tem nenhum aviso dentro da plataforma. Com a aprovação (spec 08), a equipe precisa saber, sem ficar abrindo o calendário, que um post espera a sua decisão, que o cliente aprovou ou pediu ajuste, ou que um post ficou retido na hora de sair por falta de aprovação.

**Entra:**
- **Sino no topo da tela:** contador de não lidas, lista das últimas notificações (todas as sub-contas que a pessoa acessa), marcar como lida, marcar todas, clicar leva ao lugar certo (composer do post, contas da sub-conta, estatísticas). Página "Notificações" com a lista completa e filtro "só não lidas".
- **Novos eventos (sino + e-mail):** post enviado para aprovação interna; equipe aprovou ou pediu ajuste; cliente aprovou ou pediu ajuste pelo link (e-mail agrupado por link); post retido na hora do envio por falta de aprovação; envio automático do relatório mensal falhou.
- **Eventos que já mandam e-mail passam a aparecer também no sino:** falha de publicação, conta precisando reconectar, conta perto de vencer, contas conectadas pelo convite.
- **Preferências por pessoa:** em "Minha conta", ligar ou desligar o **e-mail** de cada grupo (Aprovação, Publicação, Conexões, Relatórios). O sino é sempre ligado.

**Fora desta entrega:**
- Tempo real por WebSocket (o sino atualiza por consulta periódica, a cada 60 s e ao voltar à aba); push no navegador ou celular; WhatsApp.
- E-mail para o cliente (médico): o link de aprovação continua sendo enviado pela equipe.
- Resumo diário/semanal por e-mail; preferências por sub-conta; menções (@) em comentários.

## 2. Requisitos (EARS)

### NOT-01 — Sino e lista
- NOT-01.1 — O sistema DEVE mostrar no topo de toda tela autenticada um sino com a quantidade de notificações não lidas da pessoa (até "99+"), atualizado ao menos a cada 60 s enquanto a aba estiver visível e ao voltar à aba.
- NOT-01.2 — QUANDO a pessoa abrir o sino, o sistema DEVE listar as 20 notificações mais recentes, de todas as sub-contas que ela acessa, com título, sub-conta, quando ("há 5 min") e destaque nas não lidas.
- NOT-01.3 — QUANDO a pessoa clicar numa notificação, o sistema DEVE marcá-la como lida e levar ao destino dela (ex.: composer do post na sub-conta).
- NOT-01.4 — O sistema DEVE permitir marcar uma notificação como lida e marcar todas como lidas.
- NOT-01.5 — O sistema DEVE ter a página "Notificações" (`/notificacoes`) com a lista paginada (mais recentes primeiro) e o filtro "só não lidas".
- NOT-01.6 — SE a pessoa perdeu o acesso à sub-conta da notificação, ENTÃO o sistema NÃO DEVE mostrá-la nem contá-la.
- NOT-01.7 — O sistema DEVE apagar notificações com mais de 90 dias.

### NOT-02 — Eventos de aprovação
- NOT-02.1 — QUANDO um post entrar em "Aguardando aprovação interna" (`PENDING_INTERNAL`) por ação de uma pessoa, o sistema DEVE notificar quem pode aprovar na sub-conta (MEMBERs `MANAGER` e OWNER/ADMIN), exceto quem fez a ação.
- NOT-02.2 — QUANDO a equipe aprovar ou pedir ajuste num post, o sistema DEVE notificar o autor do post e quem o enviou para aprovação, exceto quem fez a ação; o pedido de ajuste DEVE trazer o começo do comentário (até 140 caracteres).
- NOT-02.3 — QUANDO o cliente aprovar ou pedir ajuste pelo link, o sistema DEVE notificar no sino o autor do post e quem criou o link (uma notificação por post); o e-mail DEVE ser **agrupado por link**: um só e-mail por pessoa para as decisões que chegarem em até 10 minutos, com a lista dos posts e o que o cliente decidiu.
- NOT-02.4 — QUANDO um destino for retido na hora do envio por falta de aprovação (`APPROVAL_PENDING`), o sistema DEVE notificar o autor e quem pode aprovar, uma vez por post e por horário de envio.
- NOT-02.5 — Ocorrências de série e ações do sistema (`AUTO_APPROVE`, `RESET`, ocorrência que nasce pedindo aprovação) NÃO DEVEM gerar notificação de NOT-02.1 a NOT-02.2.

### NOT-03 — Eventos que já existiam por e-mail
- NOT-03.1 — QUANDO o sistema mandar os avisos que já existem (falha de publicação, conta precisando reconectar, conta perto de vencer, contas conectadas pelo convite), o sistema DEVE criar também a notificação no sino para as mesmas pessoas, com os mesmos destinatários de hoje.
- NOT-03.2 — QUANDO o envio automático do relatório mensal terminar em `FAILED`, o sistema DEVE notificar quem pode gerenciar relatórios na sub-conta (MEMBERs `MANAGER` e OWNER/ADMIN).

### NOT-04 — Preferências e e-mail
- NOT-04.1 — O sistema DEVE permitir à pessoa, em "Minha conta", ligar ou desligar o e-mail de cada grupo: **Aprovação** (NOT-02), **Publicação** (falha e retenção), **Conexões** (reconectar, vencimento, convite), **Relatórios** (NOT-03.2). Todos começam ligados.
- NOT-04.2 — ENQUANTO o e-mail de um grupo estiver desligado, o sistema NÃO DEVE mandar e-mail desse grupo à pessoa e DEVE continuar criando a notificação no sino.
- NOT-04.3 — O sistema DEVE mandar no máximo um e-mail por pessoa e por evento, mesmo com o job repetido (idempotência).
- NOT-04.4 — Todo e-mail DEVE ter o link para "Minha conta" (preferências) no rodapé.

### NOT-05 — Acesso, isolamento e limites
- NOT-05.1 — A pessoa DEVE ver, marcar e contar só as próprias notificações; a de outra pessoa (mesmo id adivinhado) responde 404.
- NOT-05.2 — As notificações DEVEM ficar isoladas por agência no banco (RLS), e a lista DEVE respeitar o acesso atual às sub-contas (NOT-01.6).
- NOT-05.3 — As rotas DEVEM ter rate limit nomeado; entradas validadas por zod `strict()`.
- NOT-05.4 — O texto da notificação NÃO DEVE conter e-mails, tokens ou o comentário inteiro; os logs só levam ids.

### Não funcionais
- NOT-NF1 — A contagem de não lidas responde em p95 ≤ 100 ms com 10.000 notificações da pessoa.
- NOT-NF2 — Criar as notificações de um evento não atrasa a ação que o gerou: a gravação é feita depois do commit da ação (ou em job), e uma falha nela não desfaz a ação.

## 3. Design

### 3.1 Visão geral

```
ação (aprovar, decisão do cliente, retenção, falha, aviso de conta, relatório FAILED)
   └─ depois do commit ─► NotificationsService.notify(event)   (api ou worker)
          ├─ resolve destinatários (RecipientsService) e tira quem fez a ação
          ├─ grava `notifications` (uma por pessoa, dedupe_key único)  ──► sino (GET /me/notifications…)
          └─ para cada pessoa com o e-mail do grupo ligado: job `notification-email` (jobId = id da notificação)
                 └─ decisões do cliente: job `client-decisions-digest` por (link, pessoa), atraso de 10 min, jobId fixo da janela
```

- O sino não usa WebSocket: TanStack Query com `refetchInterval: 60_000` só com a aba visível e `refetchOnWindowFocus` (decisão 2).
- Os e-mails que já existem (falha, avisos de conta, convite) continuam saindo pelo caminho atual; a tarefa 4 acrescenta a notificação no sino ao lado de cada um e faz esses e-mails respeitarem as preferências (NOT-04.2).

### 3.2 Catálogo (shared, `packages/shared/src/notifications.ts`)

| `kind` | Grupo | Título (pt-BR) | Destino (`href`) |
| --- | --- | --- | --- |
| `APPROVAL_REQUESTED` | APPROVAL | "{autor} enviou um post para aprovação" | `/l/:loc/posts/:postId` |
| `APPROVAL_APPROVED` | APPROVAL | "{quem} aprovou um post" | idem |
| `APPROVAL_CHANGES_REQUESTED` | APPROVAL | "{quem} pediu ajuste num post" + trecho | idem |
| `CLIENT_APPROVED` | APPROVAL | "{cliente} aprovou um post" ("O cliente" sem nome) | idem |
| `CLIENT_CHANGES_REQUESTED` | APPROVAL | "{cliente} pediu ajuste num post" + trecho | idem |
| `APPROVAL_HELD` | PUBLISHING | "Post retido: aguardando aprovação" | idem |
| `POST_FAILED` | PUBLISHING | "Falha ao publicar um post" | idem |
| `ACCOUNT_NEEDS_REAUTH` | CONNECTIONS | "{conta} precisa ser reconectada" | `/l/:loc/contas` |
| `ACCOUNT_EXPIRING` | CONNECTIONS | "{conta} vence em {n} dias" | `/l/:loc/contas` |
| `INVITE_ACCOUNTS_CONNECTED` | CONNECTIONS | "O cliente conectou {n} conta(s)" | `/l/:loc/contas` |
| `REPORT_FAILED` | REPORTS | "O relatório de {mês} não foi enviado" | `/l/:loc/estatisticas` |

- O título é montado no **web** a partir de `kind` + `data` (sem texto pronto no banco), com os rótulos do shared; `data` só leva ids, nomes de exibição (pessoa, conta, cliente), `excerpt` (≤ 140) e números. Nunca e-mails nem tokens (NOT-05.4).
- `NOTIFICATION_GROUPS` (`APPROVAL`, `PUBLISHING`, `CONNECTIONS`, `REPORTS`) com rótulos e descrições; `notificationGroupOf(kind)`; `notificationHref(kind, locationId, data)`.
- Schemas: `NotificationListQuery` (`cursor` opcional, `limit` 1–50 padrão 20, `unread` boolean), `NotificationDto` (`id`, `kind`, `locationId`, `locationName`, `data`, `readAt`, `createdAt`), `NotificationListResponse` (`items`, `nextCursor`), `UnreadCountResponse` (`count`), `NotificationPreferencesDto`/`Body` (`emailDisabled: NotificationGroup[]`, strict).
- Limites: `notifications_read` (120/min por usuário: contagem e lista) e `notifications_write` (60/min por usuário: marcar e preferências).

### 3.3 Dados (entram no `data-model.md` na tarefa 2, depois da aprovação)

Enums: `notification_kind` (os 11 acima) · `notification_group` (os 4).

**`notifications` — classe Agência** (política por `app.agency_id`; o service **sempre** filtra `user_id` da sessão, como em `users`)
| Coluna | Tipo | Regra |
| --- | --- | --- |
| id | uuid PK | |
| agency_id | uuid | |
| user_id | uuid FK → users | `ON DELETE CASCADE` |
| location_id | uuid | FK composta (`location_id`, `agency_id`) → locations (`id`, `agency_id`), `ON DELETE CASCADE` |
| kind | `notification_kind` | |
| data | jsonb | Ids, nomes de exibição, trecho e números (3.2) |
| dedupe_key | text | ex.: `approval-event:<eventId>`, `held:<targetId>:<runAt>`, `post-failed:<targetId>:<attempt>`; único (`user_id`, `dedupe_key`) |
| read_at | timestamptz nulo | |
| created_at | timestamptz | Índices: (`user_id`, `created_at desc`); parcial (`user_id`) onde `read_at IS NULL` (NOT-NF1); (`created_at`) para a limpeza |

**`notification_preferences` — classe Agência** · PK `user_id`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| user_id | uuid FK → users | `ON DELETE CASCADE` |
| agency_id | uuid | |
| email_disabled | `notification_group`[] | Padrão `{}`; sem repetição |
| updated_at | timestamptz | |

Sem linha = tudo ligado. Roles: `crm_app` com DML nas duas; `crm_system` sem acesso (a limpeza roda no worker por agência, 3.4).

### 3.4 Api e worker

- **`NotificationsService.notify(event)`** (`modules/notifications`), importável por api e worker. Contrato entre as tarefas paralelas:
  ```ts
  notify(e: {
    agencyId: string; locationId: string; kind: NotificationKind;
    recipients: string[];           // userIds já resolvidos
    excludeUserId?: string | null;  // quem fez a ação
    dedupeKey: string;              // por evento; o service sufixa por pessoa
    data: NotificationData;
  }): Promise<void>
  ```
  Roda em `runInTenant` (agência e sub-conta), grava com `createMany … skipDuplicates`, lê as preferências e enfileira `notification-email` só para quem tem o grupo ligado e acabou de receber a linha (idempotência, NOT-04.3). Erros são logados (só ids) e engolidos (NOT-NF2).
  `notification-email` **não** sai para `CLIENT_APPROVED`/`CLIENT_CHANGES_REQUESTED` (o e-mail é só o resumo do link, NOT-02.3) nem para `POST_FAILED`, `ACCOUNT_NEEDS_REAUTH`, `ACCOUNT_EXPIRING` e `INVITE_ACCOUNTS_CONNECTED` (já têm o e-mail próprio, que passa a consultar `emailEnabled`).
- **Destinatários** (`RecipientsService`, novos métodos): `approvers(agencyId, locationId)` = MEMBERs `MANAGER` ativos + OWNER/ADMIN ativos com senha; `postStakeholders(agencyId, locationId, postId)` = autor + quem fez o último `SUBMIT` (se ainda acessa a sub-conta); `postAuthor` (NOT-02.4); `linkCreator`. Os existentes (`postFailed`, `connectionNotice`, `inviteAccountsConnected`) seguem iguais.
- **Ganchos** (tarefa 4): `approval-store.ts` depois do commit de cada passo com ator `USER` ou `CLIENT` (NOT-02.1–02.3; `SYSTEM` não notifica, NOT-02.5); `publish.service.ts` ao reter por `APPROVAL_PENDING` (NOT-02.4, `dedupe_key` com o `run_at`); `post-failed-mail.ts`, o processor dos avisos de conta e o do convite (NOT-03.1); `report-delivery.service.ts` ao marcar `FAILED` `AUTO` (NOT-03.2).
- **E-mails novos** (pt-BR, mesmo layout dos atuais, rodapé com link para `/conta`): `notification-email` (um evento) e `client-decisions-digest` (fila `mail`; janelas fixas de 10 min pelo `created_at` da notificação, `jobId` `digest-<linkId>-<userId>-<início da janela>`, roda 15 s depois do fim da janela; ao rodar, junta as notificações `CLIENT_*` desse link e pessoa criadas na janela e manda um e-mail com a lista: janelas disjuntas, então cada decisão vai num resumo só). Os e-mails existentes passam a consultar `emailDisabled` antes de enviar.
- **Rotas** (sem `:locationId`; `@` da sessão; RLS por agência + filtro `user_id`):
  - `GET /api/v1/me/notifications?cursor&limit&unread` → `NotificationListResponse` (só sub-contas que a pessoa acessa agora: OWNER/ADMIN todas as ativas; MEMBER as de `location_users`).
  - `GET /api/v1/me/notifications/unread-count` → `{ count }`.
  - `POST /api/v1/me/notifications/:id/read` → 204 (de outra pessoa: 404 `NOTIFICATION_NOT_FOUND`).
  - `POST /api/v1/me/notifications/read-all` → 204.
  - `GET` / `PUT /api/v1/me/notification-preferences`.
- **Limpeza** (NOT-01.7): o scheduler, uma vez por dia (marca no Redis), enfileira `notifications-cleanup` por agência ativa (lê só `agencies.id` com o `crm_system`); o worker apaga em lotes, em `runInTenant` da agência, `created_at < now() - 90 dias`.

### 3.5 Web
- `NotificationBell` no `AppLayout` (topo, ao lado do menu da conta): ícone `Bell` (lucide), selo com a contagem, `Popover` com as 20 últimas, "Marcar todas como lidas" e "Ver todas". Item: título (montado por `kind`), sub-conta, tempo relativo, ponto de não lida; clique marca lida e navega por `notificationHref`.
- Página `/notificacoes` (fora de `/l/:locationId`): lista com "Carregar mais" (cursor), filtro "Só não lidas", mesmo item do sino.
- "Minha conta" (`/conta`): bloco "Notificações por e-mail" com os 4 grupos (interruptor + descrição); salvar com `PUT`.
- Acessível: sino com `aria-label="Notificações, N não lidas"`, lista navegável por teclado; axe nos testes.

### 3.6 Permissão, limite e erros
- Toda pessoa logada usa as rotas de `/me` (sem permissão de sub-conta; o filtro de acesso é o de NOT-01.6).
- Erros: `NOTIFICATION_NOT_FOUND` (404). Ações de auditoria: nenhuma (notificação não é ação de negócio); mudar preferências grava `user.notification_preferences_updated`.

### 3.7 Testes
- Shared: catálogo completo (grupo, href e título para cada `kind`), schemas.
- Server: `notify` (dedupe, exclusão do autor, preferências, e-mail só para linha nova, falha engolida); cada gancho de 3.4 cria as notificações certas e só elas (inclusive NOT-02.5); digest junta decisões em 10 min num e-mail; rotas (paginação, `unread`, contagem, marcar, read-all, 404 de outra pessoa, sub-conta sem acesso some, outra agência isolada, 429); limpeza de 90 dias; NOT-NF1 com 10.000 linhas; nenhum e-mail/token em `data` nem nos logs.
- Web: sino (contagem, 99+, lista, clique marca e navega, marcar todas, axe), página (cursor, filtro), preferências.
- E2E: editor envia para aprovação → manager vê o sino com 1, clica e cai no composer; cliente pede ajuste pelo link → autor vê a notificação.

## 4. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(notificacoes): <resumo> [IDs]`. **Onda 1** num agente (1 e 2); **onda 2** em paralelo, um agente por tarefa; **onda 3** fecha. Os contratos de 3.2–3.4 são o acordo entre as tarefas paralelas: quem precisar mudá-los atualiza esta spec antes.

### Onda 1
- [x] 1. **Contratos no shared**
  - `notifications.ts` (catálogo, grupos, rótulos, `notificationHref`), schemas, limites `notifications_read`/`notifications_write`, erro `NOTIFICATION_NOT_FOUND` com mensagem, ação de auditoria com rótulo no web.
  - _Requisitos: NOT-01.2, NOT-04.1, NOT-05.3, NOT-05.4_
- [x] 2. **Schema com RLS**
  - Migration `<timestamp>_notificacoes` (enums, duas tabelas, índices, único `(user_id, dedupe_key)`, FKs, `ENABLE`/`FORCE`, políticas, grants), `data-model.md`, `rls-coverage`.
  - _Requisitos: NOT-05.2, NOT-NF1_

### Onda 2 (em paralelo, depois da 1 e da 2)
- [x] 3. **Núcleo na api e no worker**
  - `NotificationsService.notify`, `RecipientsService` novos, rotas de `/me`, preferências, job `notification-email` e e-mail, limpeza (scheduler + worker), testes (inclusive NOT-NF1) e suítes de isolamento/injeção.
  - _Requisitos: NOT-01.1–01.7, NOT-04.1–04.4, NOT-05.1–05.4, NOT-NF1, NOT-NF2_
- [x] 4. **Ganchos dos eventos e digest**
  - Ganchos de 3.4 (aprovação, retenção, falha, avisos de conta, convite, relatório), digest do cliente, e-mails existentes respeitando preferências; testes por evento. Contra o contrato de `notify` (até a tarefa 3 chegar ao main, um stub com a mesma assinatura em `modules/notifications/notifications.service.ts`, trocado no merge).
  - _Requisitos: NOT-02.1–02.5, NOT-03.1, NOT-03.2, NOT-04.2, NOT-04.3_
- [x] 5. **Web**
  - Sino, página, preferências em "Minha conta"; testes com `fetch-mock`.
  - _Requisitos: NOT-01.1–01.6, NOT-04.1_

### Onda 3
- [x] 6. **Fechamento**
  - Verificação completa, revisão de código do servidor, E2E de 3.7, status desta spec e do `README.md`.
  - _Requisitos: NOT-01.3, NOT-02.1, NOT-02.3_

## 5. Decisões para o dono aprovar

1. **Escopo:** sino + e-mail para a equipe, com os eventos de aprovação novos, retenção por falta de aprovação, falha do relatório e os avisos que já existiam; sem e-mail para o cliente, sem push, sem WhatsApp.
2. **Sem WebSocket por enquanto:** o sino atualiza a cada 60 s (e ao voltar à aba). Tempo real fica para quando houver necessidade.
3. **Quem recebe:** pedido de aprovação → quem pode aprovar na sub-conta (MANAGER, OWNER, ADMIN); decisões → autor do post e quem enviou para aprovação (e, no caso do cliente, quem criou o link); quem fez a ação nunca é notificado do próprio ato.
4. **Decisões do cliente por e-mail vêm agrupadas** (um e-mail por link a cada 10 min); no sino, uma por post.
5. **Preferências só de e-mail, por grupo e por pessoa**, todas ligadas no começo; o sino não se desliga.
6. **Notificações somem depois de 90 dias.**

## Changelog

| Data | Mudança |
| --- | --- |
| 15/12/2026 | Versão inicial em modo entrega (sino, e-mail de aprovação, retenção, relatório, avisos existentes no sino, preferências). |
| 15/12/2026 | Aprovada pelo dono, com as seis decisões da seção 5. |
| 15/12/2026 | Tarefa 1: `data` de cada tipo fixado em `NotificationDataByKind` (ids, `actorName`/`clientName`/`accountName`, `excerpt`, `days`, `count`, `month` `AAAA-MM`) com schema zod por tipo (`NotificationDataSchemas`, `parseNotificationData`: strict, uuid, sem texto com cara de e-mail); acréscimos ao catálogo: `notificationTitle`, `notificationDetail` (o trecho dos pedidos de ajuste) e `notificationExcerpt` (corta em 140). `NotificationDto` é tipo TS (união por `kind`), como as outras respostas; `unread` na query é `'true'`/`'false'`; cursor opaco `[A-Za-z0-9_-]{1,200}`. Mensagem web de `NOTIFICATION_NOT_FOUND` em `lib/agency-errors.ts`. |
| 15/12/2026 | Tarefa 2 (migration `20261219000000_notificacoes`): além da seção 3.3, `email_disabled` não nulo no CHECK (o Prisma não marca listas como NOT NULL), função imutável `notification_groups_distinct`, `crm_system` com o privilégio padrão revogado nas duas tabelas (ele já lia `agencies.id`, nada novo para a limpeza); sem FK de `agency_id` para `agencies` (a FK composta com `locations` já amarra a agência da notificação; nas preferências vale o `WITH CHECK` do RLS). |
| 15/12/2026 | Tarefa 5 (web): no desktop o sino fica numa barra fina no topo da coluna do conteúdo (o menu da conta está no pé do trilho, longe do topo); no celular, na barra superior; um só sino por vez. Preferências salvam a cada interruptor (otimista, desfaz no erro), sem botão "Salvar". O filtro "Só não lidas" fica na URL (`?nao-lidas=1`). O item mostra o trecho do pedido de ajuste (`notificationDetail`) e a lista anda com as setas além do Tab. |
| 15/12/2026 | Tarefa 4 (ganchos e resumo): `dedupe_key` da retenção por post e horário (`held:<postId>:<runAt>`, uma por post e horário, NOT-02.4) no lugar do exemplo por destino; chaves dos avisos antigos `post-failed:<targetId>:<attempt>` (o último destino com falha do e-mail do post: uma notificação por e-mail de falha, não por destino), `account-notice:<accountId>:<kind>:<ciclo>`, `invite-connected:<inviteId>:<resumo das contas>` e `report-failed:<deliveryId>`; resumo do cliente por janelas fixas de 10 min (3.4); `notify` sem `notification-email` para `CLIENT_*` e para os tipos com e-mail próprio (3.4); `RecipientsService.postAuthor`; os e-mails antigos ganham o rodapé de "Minha conta" (NOT-04.4); NOT-03.2 usa `approvers`. |
| 15/12/2026 | Tarefa 3: fila própria `notifications` (jobs `notification-email` com `jobId` = id da notificação, e `notifications-cleanup` com `jobId` por agência e dia), consumida pelo `NotificationsWorkerModule`; o `notify` grava com `createManyAndReturn` + `skipDuplicates` (o `createMany` do Prisma não diz quais linhas são novas), valida `data` com `parseNotificationData` e só grava para pessoas ativas da agência; `emailEnabled(agencyId, userId, group)` é método do `NotificationsService` (erro de leitura → `true`). `approvers`, `postStakeholders`, `postAuthor` e `linkCreator` (unificados com a tarefa 4: devolvem `Recipient[]`) abrem o próprio `runInTenant` da sub-conta. O job de e-mail confere de novo a preferência, a pessoa ativa e o acesso à sub-conta ativa antes de enviar. Marcar como lida (e read-all) respeita o mesmo filtro de acesso da lista (404 para sub-conta sem acesso). O `GET` das preferências usa `notifications_write` como o `PUT` (3.2: "marcar e preferências"). A `dedupe_key` gravada é a do evento sufixada por pessoa (`<dedupeKey>:<userId>`, como na 3.4). O `notify` só enfileira `notification-email` para os tipos de `NOTIFICATION_EMAIL_KINDS` (`APPROVAL_REQUESTED`, `APPROVAL_APPROVED`, `APPROVAL_CHANGES_REQUESTED`, `APPROVAL_HELD`, `REPORT_FAILED`): `CLIENT_*` saem no resumo e os avisos antigos no próprio e-mail (sem duplicata). O e-mail usa o rodapé comum `withPreferencesFooter`. Limpeza a partir das 03:00 de São Paulo (marca `scheduler:notifications-cleanup:<dia>`), em lotes de 1.000. |
| 15/12/2026 | Tarefa 6 (E2E): `e2e/tests/notifications.spec.ts` cobre o sino no modo Interna (NOT-02.1, NOT-01.3), o pedido de ajuste do cliente visto em `/notificacoes` (NOT-02.3) e as preferências de e-mail em "Minha conta" (NOT-04.1). O db-setup apaga as notificações e as preferências da Agência E2E a cada execução e cria 1 post no mês B da "E2E Aprovação" (o link deste teste é só desse mês; os do mês A ficam com o E2E da spec 08). A contagem do sino é atualizada no teste pelo `visibilitychange` (a consulta de 60 s não espera). Os e-mails ficam fora do E2E (dependem do worker). |
| 15/12/2026 | Tarefa 6, revisão do servidor: (1) um nome (pessoa, cliente do link, conta) ou comentário com e-mail fazia o schema de `data` recusar a gravação e a notificação (e, nas decisões do cliente, o resumo) se perdia em silêncio; agora o `notify` troca o que tem cara de e-mail por `[e-mail]` (`redactEmails` no shared) e `notificationExcerpt` faz o mesmo antes do corte (um e-mail cortado ao meio não seria reconhecido) (NOT-05.4, NOT-02.3). (2) Fechamento das filas: cada fila registrada num módulo é uma instância própria e o Nest as fechava uma por vez, cada uma podendo esperar mais 2 s de força depois do prazo comum; com as filas `reports` e `notifications`, o `app.close` com o Redis fora chegava a 19 s. O `QueueShutdownGuard` agora fecha todas em paralelo na primeira chamada, sob o mesmo prazo (total ≤ `QUEUE_CLOSE_TIMEOUT_MS + 2 * QUEUE_FORCE_WAIT_MS`, qualquer que seja o número de filas); o teste `queue-shutdown` caiu de ~19 s para ~6 s, com o limite de 15 s mantido. |
| 15/12/2026 | Tarefa 6 concluída; spec **Implementada**. Verificação completa: lint, format, typecheck e build verdes; shared 950, web 578, server unit 501, integração 1574/1575, E2E 20/20. A falha (`[REL-NF2]` do CSV com 500 sob carga) era real: a exportação rodava no prazo padrão de 5 s da transação do Prisma; ganhou prazo próprio de 30 s (`EXPORT_TX` em `metrics.service.ts`), e `metrics-export` + `metrics` passam (23/23). |
