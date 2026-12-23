# 16 — Posts em colaboração (collab) no Instagram e no Facebook (modo entrega) · Spec

> Status: **Implementado** (23/12/2026, modo entrega) · Prefixo: `COL` · Depende de: 02 (Motor), 03 (Composer), 14 (Conector MCP) · Afeta: 08 (Aprovação: prévia do cliente), 15 (Histórico: posts nativos) · Marco: O1 (publicar no horário)
> Modo entrega: um documento só (requisitos, design e tarefas), aprovado uma vez. Pedida pelo dono em 23/12/2026: "Preciso que dê para colocar posts em collab no insta e facebook."

## 1. Contexto e escopo

Hoje um post sai só no perfil da sub-conta. Em clínicas é comum publicar **em colaboração**: o post sai no perfil do médico e no da clínica (ou de um parceiro), com os dois nomes no topo, somando alcance e seguidores.

**O que a Meta oferece pela API (conferido em 23/12/2026):**
- **Instagram:** a criação do container (`POST /{ig-user-id}/media`) aceita `collaborators`, uma lista de até **3 nomes de usuário**. Funciona em foto, carrossel (no container pai) e reel; não funciona em stories. A conta convidada recebe um convite, e o post só aparece no perfil dela depois que ela aceita. O status de cada convite (pendente, aceito, recusado) pode ser lido em `GET /{ig-media-id}/collaborators`. Há relatos de que o aviso do convite nem sempre chega ao convidado.
- **Facebook:** a documentação oficial **não** tem convite de colaborador para post comum de Página (feed, foto, vídeo). Um intermediário de mercado (Ayrshare) diz que só **Reels do Facebook** aceitam um colaborador (o id de uma Página), e que a Meta às vezes recusa o convite em silêncio. Isso ainda não foi confirmado na documentação da Meta. Além disso, hoje o sistema não publica Reel no Facebook: os vídeos vão para `/{page}/videos`.

**Entra:**
- **Instagram:** escolher até 3 colaboradores (pelo @) num post de foto, carrossel ou reel, no composer e no conector MCP. Eles vão junto na publicação.
- O andamento de cada convite (Pendente, Aceito, Recusado), visto no post publicado e atualizado junto com a coleta de métricas.
- Selo "Collab" no calendário, na lista, na prévia de aprovação do cliente e nas Estatísticas, mais o filtro "Em colaboração".
- **Facebook:** uma **verificação** primeiro (tarefa 5). Se a Meta oferecer oficialmente colaborador em Reel do Facebook, entram a publicação de Reel no Facebook e um colaborador (uma Página). Se não oferecer, o Facebook fica fora, e a tela explica isso (decisão 2).

**Fora desta entrega:**
- Aceitar ou recusar, pelo CRM, convites de colaboração que outras contas mandam para os clientes. A API do Instagram permite, mas fica para depois (decisão 4).
- Collab em stories (a API não aceita) e em TikTok e YouTube (as redes não oferecem).
- "Parceria paga" ou conteúdo de marca (`branded content`): é outra função, com outras regras.
- Marcar pessoas na foto (`user_tags`). É diferente de colaboração e pode virar uma spec curta depois.

## 2. Requisitos (EARS)

### COL-01 — Escolher colaboradores (Instagram)
- COL-01.1 — No composer, o destino Instagram nos formatos Foto, Carrossel e Reel DEVE ter o campo "Colaboradores (até 3)". Cada um é digitado como @usuário e vira um chip removível.
- COL-01.2 — Cada colaborador DEVE ser validado como nome de usuário do Instagram: 1 a 30 caracteres, só letras, números, ponto e sublinhado, sem ponto no início ou no fim nem ponto duplo. O `@` inicial é retirado e tudo é guardado em minúsculas. Também valem estas regras:
  - repetição é recusada;
  - o próprio @ da conta que publica é recusado;
  - um 4º colaborador é recusado.
  Os erros aparecem em pt-BR, ao lado do campo.
- COL-01.3 — Em formato sem colaboração (Texto, Link, Vídeo de feed, se existir) o campo NÃO DEVE aparecer. Se o formato mudar para um sem suporte, os colaboradores saem e um aviso explica isso.
- COL-01.4 — A tela DEVE explicar: "Cada conta convidada recebe um convite no Instagram. O post só aparece no perfil dela depois que ela aceitar. Peça para conferir em Atividade → Convites de colaboração."
- COL-01.5 — O conector MCP DEVE aceitar `colaboradores` (lista de @, mesmas regras) em `criar_post`, `criar_posts_em_lote` e `editar_post`, para destinos Instagram, e `regras_das_redes` DEVE descrever a regra.
- COL-01.6 — Os colaboradores DEVEM ficar nas opções do destino (`post_targets.options`) e entrar na versão do post: mudar colaboradores é editar o post (refaz a aprovação, como qualquer edição).

### COL-02 — Publicar
- COL-02.1 — QUANDO o destino Instagram com colaboradores for publicado, o publisher DEVE enviar `collaborators` na criação do container. No carrossel, só no container pai.
- COL-02.2 — SE a rede recusar por causa de um colaborador (conta inexistente, privada, que não aceita convites, ou nome inválido), ENTÃO o destino DEVE falhar com `CONTENT_REJECTED` e a mensagem pt-BR "O Instagram recusou um colaborador. Confira os @ e se as contas são públicas e aceitam convites de colaboração." Isso NÃO conta como falha temporária e não gera nova tentativa automática.
- COL-02.3 — A idempotência e a retomada do container (spec 02, `reusable`) DEVEM continuar valendo. Os colaboradores não mudam o fluxo de "nunca criar um segundo container".
- COL-02.4 — Depois da publicação, os colaboradores NÃO podem mudar (o motor já bloqueia editar destino publicado).

### COL-03 — Andamento dos convites
- COL-03.1 — Depois da publicação, o sistema DEVE ler o status de cada convite (`GET /{media-id}/collaborators`) junto com cada coleta de métricas do destino (T+1h, T+24h, T+7d). Para cada @ grava o status: Pendente, Aceito, Recusado ou Desconhecido (o @ não veio na resposta).
- COL-03.2 — O post publicado DEVE mostrar, por colaborador, o @ e o status com a data da última leitura. Também DEVE mostrar a dica "Se o convite não chegou, peça para a conta abrir o perfil dela → Atividade → Convites de colaboração."
- COL-03.3 — SE a leitura do status falhar, ENTÃO o último status gravado continua e a falha não conta como erro de métricas: a coleta das métricas segue normalmente.

### COL-04 — Selo e filtros
- COL-04.1 — Calendário, lista, prévia de aprovação interna e link de aprovação do cliente DEVEM mostrar o selo "Collab", com os @ no rótulo acessível e na dica.
- COL-04.2 — O filtro "Em colaboração" (sim ou não) DEVE existir no calendário, na lista e nas Estatísticas, e entrar no CSV como coluna "Colaboradores".

### COL-05 — Facebook (condicionado à tarefa 5)
- COL-05.1 — A tarefa 5 DEVE confirmar, na documentação oficial da Meta e com a Pagina Teste em modo de desenvolvimento, se `POST /{page-id}/video_reels` aceita colaborador. O resultado vai para o Changelog com o link da documentação.
- COL-05.2 — ONDE a verificação confirmar o suporte, o sistema DEVE:
  - ganhar o formato Reel no Facebook (upload em 3 fases do `video_reels`, com as regras de vídeo da Meta);
  - ganhar o campo "Colaborador (uma Página)" no destino Facebook Reel, escolhido entre as Páginas conectadas na agência ou pelo id da Página;
  - aplicar ao Facebook as mesmas regras de COL-02 e COL-03 que a API permitir.
- COL-05.3 — ENQUANTO o Facebook não oferecer colaboração, o destino Facebook DEVE mostrar a nota "O Facebook não permite convidar colaboradores por integração neste tipo de post." Se o mesmo post tiver Instagram em collab, a nota lembra que só o Instagram sai em colaboração.

### COL-06 — Acesso e segurança
- COL-06.1 — Os colaboradores são texto validado por zod `strict()` e nunca viram URL nem consulta livre. A leitura do status usa só o id da mídia guardado.
- COL-06.2 — Os @ dos colaboradores não são dados sensíveis, mas não vão para os logs junto com tokens. Os logs do publisher continuam sem payload.
- COL-06.3 — Recurso de outra sub-conta continua respondendo 404. As rotas existentes, que ganham o campo, continuam na suíte de isolamento.

### Não funcionais
- COL-NF1 — Ler o status dos convites deve custar no máximo 1 chamada a mais por coleta de destino com colaboradores. Destinos sem colaboradores não fazem a chamada.

## 3. Design

### 3.1 Contratos
- **Shared:**
  - `InstagramOptions` ganha `collaborators: z.array(InstagramHandle).max(3).default([])`, onde `InstagramHandle` normaliza (tira o `@`, põe em minúsculas) e valida pelo regex de COL-01.2. Os formatos permitidos ficam em `COLLAB_FORMATS.INSTAGRAM = ['PHOTO','CAROUSEL','REEL']`.
  - A validação cruzada (sem repetição, sem o próprio @ da conta, só nos formatos permitidos) fica em `validateTargetOptions`, reaproveitada pelo composer, pela api e pelo MCP.
  - Enum `CollabInviteStatus` (`PENDING`, `ACCEPTED`, `DECLINED`, `UNKNOWN`) com rótulos pt-BR, e as mensagens de COL-01.4, COL-02.2, COL-03.2 e COL-05.3.
  - `PostSummary`, `CalendarItem`, `PostDetail` e `MetricsPostItem` ganham `collaborators: string[]` por destino. `PostDetail` ganha também `collabInvites: { username, status, checkedAt }[]`.
- **MCP:** `McpConta` ganha `colaboradores?: string[]` (só Instagram).
- **Adapter:**
  - O publisher do Instagram lê `options.collaborators` e envia `collaborators` (lista JSON de @, como `["a","b"]`; a documentação só mostra uma lista entre colchetes, ver `docs/integrations/colaboracao-meta.md`, a conferir no sandbox) no container de foto, de reel ou no pai do carrossel.
  - Método novo `collabInvites(credentials, mediaId): Promise<{ username, status }[]>` no adapter de métricas do Instagram (e no falso). Mapeia `Accepted` / `Pending` / `Declined` (o formato exato da resposta é conferido no sandbox e anotado nos fixtures).
- **Erros:** o código de erro da Meta para colaborador recusado é mapeado no `instagram.publisher` para `ContentRejectedError` com a mensagem de COL-02.2. A lista de códigos e subcódigos é conferida no sandbox; até lá, o mapeamento vale para erros de parâmetro `collaborators` da Meta (código 100 com o campo citado).

### 3.2 Dados (migration `…_colaboracao`, com `data-model.md` no mesmo commit)
- Enum `collab_invite_status` (`PENDING`, `ACCEPTED`, `DECLINED`, `UNKNOWN`).
- **`post_collaborators`**, classe Tenant (`ENABLE` + `FORCE`):

  | Coluna | Tipo e regra |
  | --- | --- |
  | `target_id` | FK composta (`target_id`, `location_id`) → `post_targets`, `ON DELETE CASCADE` |
  | `location_id` | uuid |
  | `username` | text, CHECK pelo mesmo regex, em minúsculas |
  | `status` | `collab_invite_status` |
  | `checked_at` | timestamptz |

  PK (`target_id`, `username`). Uma linha por convite lido depois da publicação. Antes de publicar, os colaboradores vivem só em `options`.
- Roles: `crm_app` com DML; `crm_system` sem acesso (`REVOKE ALL`).
- O filtro "Em colaboração" usa `jsonb_array_length(options->'collaborators') > 0`, com índice parcial (`location_id`) onde há colaboradores, se a medição pedir.

### 3.3 Coleta
`collect.service` chama `collabInvites` depois de `postMetrics` quando o destino é Instagram, está publicado e tem colaboradores. O resultado vai para `post_collaborators` com upsert. Uma falha só registra o erro no log, sem token nem payload (COL-03.3).

### 3.4 Web
- **Composer:** campo de chips no destino Instagram, com validação ao vivo e a nota COL-01.4. No Facebook, a nota COL-05.3 até a tarefa 5 dizer o contrário.
- **Post publicado (composer em leitura e detalhe):** lista dos convites com o status e a dica.
- **Calendário, lista, prévia e link do cliente:** o selo "Collab". Nas Estatísticas, o filtro.

## 4. Tarefas

> Regras do modo entrega: cada tarefa cabe num agente, com testes e `graphify update .`, commit `feat(colaboracao): <resumo> [IDs]`. A **onda 1** roda em paralelo; a **onda 2**, depois da 1; a **onda 3** fecha.

### Onda 1 (em paralelo)
- [x] 1. **Shared e MCP:** `InstagramHandle`, `collaborators` nas opções, `COLLAB_FORMATS`, a validação cruzada, `CollabInviteStatus`, mensagens, campos nas respostas, `colaboradores` no MCP e em `regras_das_redes`. _COL-01.2, COL-01.3, COL-01.5, COL-01.6, COL-06.1_
- [x] 2. **Dados:** migration `…_colaboracao` (3.2), `data-model.md`. _COL-03.1, COL-06.3_
- [x] 5. **Verificação do Facebook:** documentação oficial da Meta sobre `video_reels` com colaborador, e um roteiro curto para o dono testar com a Pagina Teste em modo de desenvolvimento. Resultado e decisão no Changelog. _COL-05.1_

### Onda 2 (em paralelo, depois da 1)
- [x] 3. **Servidor:**
  - `collaborators` no publisher do Instagram;
  - o erro de colaborador recusado;
  - `collabInvites` no adapter e no falso, com a leitura junto da coleta;
  - colaboradores nas respostas de post, calendário, métricas e CSV, e o filtro;
  - testes de publicação, falha, idempotência, isolamento e MCP.
  _COL-01.5, COL-01.6, COL-02.1–02.4, COL-03.1, COL-03.3, COL-04.2, COL-06.1–06.3, COL-NF1_
- [x] 4. **Web:**
  - campo de colaboradores no composer, com as notas;
  - convites no post publicado;
  - selo e filtro no calendário, na lista, na aprovação e nas Estatísticas.
  _COL-01.1–01.4, COL-03.2, COL-04.1, COL-04.2, COL-05.3_

### Onda 3
- [x] 6. **Fechamento:**
  - E2E (adapter falso);
  - roteiro `docs/testes/colaboracao-sandbox.md`;
  - deploy;
  - um post de teste em collab entre a conta de teste e uma segunda conta, conferindo o convite e o status;
  - se a tarefa 5 confirmar o Facebook, uma spec curta ou uma extensão desta para o Reel do Facebook.
  _todos_

## 5. Decisões para o dono aprovar

1. **Instagram agora, com até 3 colaboradores** em foto, carrossel e reel, pelo composer e pelo Claude (MCP). É o que a API oficial permite.
2. **Facebook depende de uma verificação.** A Meta não documenta colaboração em post comum de Página, só há relatos de colaborador em Reel do Facebook. Primeiro confirmamos na documentação oficial e com a Pagina Teste. Se funcionar, entram o Reel do Facebook e um colaborador. Se não, o Facebook fica fora, com uma nota na tela, para não prometer o que a rede não entrega.
3. **Andamento dos convites** lido junto com a coleta de métricas (T+1h, T+24h, T+7d), sem chamadas extras para posts sem collab. Como o aviso do convite nem sempre chega ao convidado, a tela orienta onde ele aceita.
4. **Aceitar convites recebidos pelos clientes** (outra conta convida o médico) fica para depois. A API permite, mas é outra tela e outro fluxo.
5. **Mudar colaboradores é editar o post:** entra na versão e, com aprovação ligada, pede aprovação de novo.

## Changelog

| Data | Mudança |
| --- | --- |
| 23/12/2026 | Versão inicial em modo entrega (collab no Instagram; Facebook condicionado a uma verificação da API oficial). |
| 23/12/2026 | Aprovada pelo dono, com as cinco decisões da seção 5. |
| 23/12/2026 | Tarefa 5 (COL-05.1), verificação na documentação oficial: **o Facebook aceita colaborador em Reel de Página**, numa chamada separada, não como parâmetro do `video_reels`: `POST /{video-id}/collaborators` com `target_id` (id de outra Página, só Página), 10 convites por Página em 24 h, status em `GET /{video-id}/collaborators` (`Accepted`, `Declined`, `Pending`). Link: https://developers.facebook.com/docs/video-api/guides/reels-publishing. Post comum de Página (feed, foto, vídeo) continua sem colaborador. Falta o teste prático com a Pagina Teste (roteiro em `docs/integrations/colaboracao-meta.md`). COL-05.2 vale em princípio, mas exige o Reel no Facebook (formato novo); fica para a spec curta ou extensão prevista na tarefa 6, fora desta entrega. Até lá, a nota de COL-05.3 continua nos formatos atuais do Facebook. No Instagram, a seção 3.1 passa a enviar `collaborators` como lista JSON (a documentação não mostra lista separada por vírgula); a leitura documenta só `Accepted` e `Pending` (o mapeamento aceita também `Declined`), e não há código de erro oficial para colaborador inválido (relatos: 210/2207066, ou publicação sem o @ inválido). |
| 23/12/2026 | Tarefa 2 (Dados): migration `20261226000000_colaboracao` com `post_collaborators` (RLS, CHECK do @, FK composta em cascata com o destino) e `collab_invite_status`; `data-model.md` atualizado; testes `rls-colaboracao` e `rls-coverage`. COL-03.1, COL-06.3. |
| 23/12/2026 | Tarefa 1 (Shared e MCP): `collab.ts` no shared (`COLLAB_MAX`, `COLLAB_FORMATS`, `INSTAGRAM_HANDLE_REGEX`, `normalizeInstagramHandle`, `supportsCollaborators`, `COLLAB_INVITE_STATUSES` e rótulos, `CollabInvite`, `COLLAB_MESSAGES` com os textos de COL-01.4, COL-02.2, COL-03.2 e COL-05.3, e `collaboratorIssues`); `InstagramHandle`, `InstagramCollaborators` e `InstagramOptions.collaborators` (padrão `[]`); `AccountConstraints.username` para recusar o próprio @; `colaboradores` em `McpConta`, mapeado para `options.collaborators`, e a regra em `regras_das_redes` e nas instruções do projeto. Desvios: a validação cruzada fica em `collaboratorIssues`, chamada por `validateTarget` (não existe `validateTargetOptions`); colaboradores em rede sem collab recebem a mensagem "Colaboradores só valem no Instagram."; `collaborators` nas respostas (`PostTargetView`, alvos de `PostSummary` e `CalendarItem`, `MetricsPostItem`) e `PostDetail.collabInvites` ficam opcionais até a tarefa 3 preencher, e cada convite leva também o `targetId` (um post pode ter mais de uma conta do Instagram); a recusa do próprio @ depende do servidor passar `account.username` à validação (tarefa 3). |
| 23/12/2026 | Tarefa 4 (Web): campo "Colaboradores (até 3)" no destino Instagram (Foto, Carrossel, Reel) com chips, @ + Enter ou vírgula, recusa ao vivo do 4º, do @ inválido, do repetido e do próprio @ das contas do Instagram escolhidas (a validação do destino passa `account.username`), e a nota de COL-01.4; formato sem colaboração tira os colaboradores com aviso inline (sem toast); nota COL-05.3 no Facebook, com a variante quando o Instagram está em collab; convites por @ no destino publicado (painel "Destinos do post"), com status, "lido em" e "Aguardando leitura" antes da primeira leitura, e a dica de COL-03.2; selo "Collab" (os @ no rótulo acessível e na dica) no cartão do calendário (Mês, Semana, Dia e prévia), na Lista, na faixa de aprovação interna, na página do cliente e na tabela das Estatísticas; filtro "Em colaboração" (todos, sim, não) no calendário, na Lista e nas Estatísticas, na URL como `colab=sim\|nao`. Desvios: o shared ganhou `COLLAB_FILTERS` (`yes`, `no`), `CollabFilter`, `COLLAB_FILTER_LABELS`, o parâmetro `collab` em `ListPostsQuery`, `CalendarQuery` e no filtro das métricas (`MetricsFilter`, posts, export e breakdown), e `collaborators?` nos destinos de `ApprovalPostView` (a tarefa 3 preenche); como o Instagram só tem Foto, Carrossel e Reel, a remoção por formato só acontece com dado salvo fora dessas opções. COL-01.1–01.4, COL-03.2, COL-04.1, COL-04.2, COL-05.3. |
| 23/12/2026 | Tarefa 3 (Servidor): `collaborators` (lista JSON) no container de foto, reel e pai do carrossel, só com colaboradores; recusa de colaborador (210/2207066, ou `#100` cuja mensagem, `error_user_title` ou `error_user_msg` cite `collaborator`, só em destino com colaboradores) → `CONTENT_REJECTED` com a chave nova `POST_FAILURE_MESSAGES.COLLABORATOR_REJECTED` (texto de COL-02.2), sem nova tentativa; `MetaError` passa a guardar `message`, `error_user_title` e `error_user_msg` (só para os mapas, nunca vão a log); `collabInvites` no adapter de métricas do Instagram e no falso (`collabValues`, `willCollab`, `collabCalls`), lido depois das métricas do destino Instagram publicado com colaboradores, com upsert em `post_collaborators` por @ da opção (ausente → `UNKNOWN`); falha só no log (`collab_invites_error`, sem token, payload nem @), sem contar como erro de métricas nem mudar a conta. Respostas: `collaborators` nos destinos de detalhe, lista, calendário, tabela das Estatísticas e prévia do link do cliente (`ApprovalPostView.targets[].collaborators`, já no shared pela tarefa 4), `collabInvites` no detalhe; filtro `collab=yes\|no` (`COLLAB_FILTERS` da tarefa 4) aplicado em `ListPostsQuery` (lista e ids), `CalendarQuery` e no filtro das métricas (por destino nas Estatísticas, por post com algum destino não cancelado em collab na lista e no calendário), SQL parametrizado (`common/db/collab.ts`); coluna "Colaboradores" no fim do CSV das Estatísticas (`@a @b`; a célula ganha o `'` da proteção contra fórmulas de REL-02.5). Desvios: o próprio @ e o formato são conferidos já na gravação (`resolveTargets` lê `social_accounts.username`), e a união das opções em `TargetInput` devolve a mensagem do colaborador em vez de "Entrada inválida"; `collaboratorsOf` foi para o shared; não há CSV de posts fora das Estatísticas; o índice parcial do filtro não foi criado (a medição não pediu). |
| 23/12/2026 | Revisão de código: (1) a comparação das opções do destino na edição (`preparedDiffers`/`differs`) normaliza os dois lados pelo schema da rede (`POST_OPTIONS_SCHEMAS`, com os padrões), e o destino Instagram antigo com options `{}` não conta mais como mudado frente a `{collaborators: []}`: salvar sem mudança não sobe a versão, não descarta a preparação nem reinicia a aprovação (COL-01.6, sem backfill); (2) o selo "Collab" (`postCollaborators` na web) ignora destinos cancelados, como o filtro "Em colaboração" do servidor (COL-04.1); (3) o mapa de recusa do colaborador vale também no `media_publish` do destino com colaboradores, sem virar falha temporária com nova tentativa (COL-02.2). |
| 23/12/2026 | Tarefa 6 (Fechamento), parte local; a tarefa segue aberta. E2E `e2e/tests/collab.spec.ts` na sub-conta nova "E2E Colaboração" (Instagram `@clinica.e2e` com grant falso e uma foto `READY` na biblioteca, mais um post agendado sem colaboradores): colaboradores em chips no composer, com o próprio @ recusado e a nota do convite (COL-01.1, COL-01.2, COL-01.4); selo "Collab" no Mês e na Lista (COL-04.1); filtro "Em colaboração" sim e não na Lista e nas Estatísticas (COL-04.2); "Publicar agora" pelo publisher falso e os convites (Aceito, Pendente, "lido em", dica) no post publicado (COL-03.2). O worker do E2E (`e2e/fixtures/collab-worker.ts`) publica e roda a coleta T+1h a pedido do teste. `reports.spec.ts` passa a esperar a coluna "Colaboradores" no fim do CSV. Resultados: `pnpm e2e` **46/46**; integração do server **2137/2138 na suíte completa** (a falha foi [LOP-NF2], de tempo sob carga, que passa isolado: `imports.int-spec.ts` 20/20); nada da spec 16 falhou. Roteiro do dono em `docs/testes/colaboracao-sandbox.md`. **Falta:** deploy; o post de teste em collab entre a conta de teste do Instagram e uma segunda conta (convite, aceite, status no CRM, formato aceito do parâmetro e o que acontece com @ inválido); o Reel do Facebook com colaborador, como extensão futura (spec curta), conforme a tarefa 5. |
| 23/12/2026 | Primeiro teste real: o destino em collab ficou em "Tentando de novo" sem convite. O log só dizia `BAD_RESPONSE`; o erro temporário da Meta passa a levar o código e o subcódigo (`providerCode`, ex. `100/2207066`, nunca a mensagem nem o token) nos logs `publish_retrying`, `publish_uncertain` e `prepare_error`, para o diagnóstico. |
| 23/12/2026 | O log do teste real mostrou `110/2207018` (código 110 = "Invalid user id") ao criar o container com `@gabriel.araujol`: a Meta não reconheceu o colaborador. Com colaboradores no destino, o código 110 passa a ser recusa definitiva do colaborador (`COLLABORATOR_REJECTED`, sem nova tentativa) em vez de falha temporária. Causa a confirmar no roteiro: conta pessoal ou privada, colaboração desativada na conta convidada, ou app em modo de desenvolvimento sem acesso à conta. |
| 23/12/2026 | Tarefa 6 fechada com o teste real em produção (app da Meta em modo de desenvolvimento): o 110/2207018 vinha da conta convidada ser **privada**. Com `@gabriel.araujol` pública, o post saiu em collab e o convite chegou. Confirmado: o formato lista JSON (`["usuario"]`) funciona; conta privada recusa com 110/2207018 já na criação do container (antes do post sair, sem convite), agora tratado como recusa sem nova tentativa. A mensagem de COL-02.2 passa a citar "públicas". Resultados em `docs/testes/colaboracao-sandbox.md`. O Reel do Facebook com colaborador fica como extensão futura (tarefa 5). Spec **Implementada**. |
