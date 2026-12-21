# 14 — Conector MCP para o Claude (modo entrega) · Spec

> Status: **Aprovado** (21/12/2026, modo entrega) · Prefixo: `MCP` · Depende de: 00 (Fundação), 02 (Motor), 03 (Composer), 06 (Loop inteligente), 08 (Aprovação), 12 (Categorias e tags) · Marco: M7 (O5, loop inteligente)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez.

## 1. Contexto e escopo

A equipe planeja o conteúdo de cada cliente em projetos do Claude (uma pasta por cliente) e depois redigita tudo no composer, ou exporta um CSV sem mídia (spec 06). Esta entrega põe o CRM **dentro do Claude** como conector MCP remoto: o Claude enxerga as sub-contas, as contas conectadas, a biblioteca de mídia, o calendário e os melhores horários, e **cria os posts já configurados** (rascunho ou agendado) na sub-conta certa.

Um **único Claude da agência** (conectado por um OWNER ou ADMIN) gerencia todas as sub-contas. A ligação **pasta do Claude ↔ sub-conta** fica nas instruções de cada projeto do Claude. O CRM gera esse texto pronto ("Instruções para o Claude"), com o id da sub-conta e as regras de cada rede. O Claude não enxerga as pastas sozinho.

**Entra:**
- **Servidor MCP remoto** em `https://<app>/api/mcp` (transporte Streamable HTTP), que funciona como conector personalizado do Claude (claude.ai, Desktop e Claude Code).
- **Login OAuth 2.1 do conector**: um OWNER ou ADMIN clica em "Conectar" no Claude, entra no CRM (com as 2 etapas), vê a tela de consentimento e autoriza. A conexão é **da agência**: vale para todas as sub-contas ativas, e o que o Claude faz fica registrado como "via Claude" com quem autorizou.
- **Ferramentas** (seção 3.4): listar sub-contas, contas, mídia, categorias e tags; ler o calendário; sugerir melhores horários; **enviar mídia criada ou anexada no Claude** para a biblioteca da sub-conta; criar posts (um ou em lote), editar e apagar rascunhos e agendados.
- **Conexão do Claude** em Agência → Integrações (só OWNER e ADMIN): conexão ativa, quem autorizou, último uso e "Revogar".
- **"Instruções para o Claude"** em Configurações da sub-conta: texto para colar no projeto do Claude, com o endereço do conector, o id e o nome da sub-conta e as regras de cada rede conectada.
- Auditoria de tudo que o conector cria, muda ou apaga, com a marca "via Claude".

**Fora desta entrega:**
- Vídeos acima de 100 MB pelo conector (sobem pela tela de Mídia).
- Aprovar posts, publicar na hora, mexer em conexões, usuários, configurações, filas, séries ou relatórios pelo conector.
- Ler métricas detalhadas por post ou relatórios pelo conector (só os melhores horários, que já resumem as métricas).
- Chave de API pessoal (token fixo) para scripts ou n8n; webhooks.
- Conector para outros assistentes além do Claude (o protocolo é aberto, mas só o Claude é testado).

## 2. Requisitos (EARS)

### MCP-01 — Conexão (OAuth)
- MCP-01.1 — O sistema DEVE publicar os metadados OAuth do recurso (RFC 9728) e do servidor de autorização (RFC 8414), e responder 401 com `WWW-Authenticate: Bearer resource_metadata="…"` a quem chamar `/api/mcp` sem token válido.
- MCP-01.2 — O sistema DEVE aceitar o registro dinâmico de clientes (RFC 7591) só com `redirect_uris` da lista permitida (callbacks do Claude e `http://localhost`/`http://127.0.0.1` em qualquer porta, para o Claude Code e o Desktop); SE algum endereço estiver fora da lista, ENTÃO DEVE recusar com `invalid_redirect_uri`.
- MCP-01.3 — QUANDO o Claude pedir autorização, o sistema DEVE exigir sessão no CRM de um OWNER ou ADMIN (MEMBER vê "Só o dono ou um administrador da agência pode conectar o Claude" e nada é emitido) (login com 2 etapas quando a pessoa as usa), mostrar a tela de consentimento com o nome do cliente, o que o conector pode fazer e o que não pode, e só emitir o código com "Autorizar".
- MCP-01.4 — O fluxo DEVE exigir PKCE `S256`, código de uso único com validade de 10 min, e `redirect_uri` idêntico ao do pedido; qualquer divergência DEVE falhar sem emitir token.
- MCP-01.5 — O sistema DEVE emitir token de acesso opaco com validade de 1 h e token de renovação com validade de 30 dias e rotação a cada uso; SE um token de renovação já usado for reapresentado, ENTÃO DEVE revogar a autorização inteira (detecção de reuso).
- MCP-01.6 — Tokens DEVEM ser guardados só como HMAC, nunca aparecer em logs, e deixar de valer QUANDO a autorização for revogada, ou QUANDO quem autorizou for desativado ou deixar de ser OWNER ou ADMIN.
- MCP-01.7 — Agência → Integrações DEVE listar, para OWNER e ADMIN, as conexões do Claude da agência (nome do cliente, quem autorizou, criada em, último uso) com "Revogar"; revogar DEVE invalidar na hora os tokens daquela conexão. Autorizar uma conexão nova a partir do mesmo cliente NÃO DEVE derrubar as outras (o claude.ai e o Claude Code contam como clientes diferentes).

### MCP-02 — Ferramentas de leitura
- MCP-02.1 — `listar_subcontas` DEVE devolver as sub-contas ativas da agência, com id, nome, fuso, modo de aprovação e as redes conectadas.
- MCP-02.2 — `listar_contas` DEVE devolver as contas conectadas da sub-conta (id, rede, tipo, nome, @, status) e marcar as que não podem receber posts (reconexão pendente ou desconectada).
- MCP-02.3 — `listar_midia` DEVE devolver os arquivos prontos da biblioteca da sub-conta (id, nome, tipo, dimensões, duração, tamanho, data), com busca por nome e paginação.
- MCP-02.4 — `listar_categorias_e_tags` DEVE devolver as categorias ativas (id, nome, cor) e as tags da sub-conta.
- MCP-02.5 — `ver_calendario` DEVE devolver os posts da sub-conta entre duas datas (no máximo 62 dias), com id, dia e hora no fuso da sub-conta, redes, status, início da legenda, categoria e tags, sem modelos ocultos nem apagados.
- MCP-02.6 — `melhores_horarios` DEVE devolver as sugestões de horário da sub-conta, com o mesmo cálculo do modal de agendar (LOP-01).
- MCP-02.7 — `regras_das_redes` DEVE devolver, para as redes conectadas da sub-conta, os limites que a validação aplica (legenda, hashtags, menções, mídias por post, formatos e proporções aceitos, primeiro comentário), lidos dos mesmos contratos do shared.

### MCP-03 — Ferramentas de escrita
- MCP-03.0 — `enviar_midia` DEVE gravar na biblioteca da sub-conta uma imagem ou vídeo vindo do Claude, por conteúdo em base64 (até 8 MB) ou por link `https` (até 100 MB), com as mesmas regras de tipo, tamanho e medição do upload da tela (FND-09, ADR-021), e devolver o id da mídia pronta; SE o link apontar para endereço interno ou privado, redirecionar para um, passar do tamanho, demorar mais de 60 s ou o conteúdo não bater com o tipo, ENTÃO DEVE recusar sem gravar nada. O processo da api DEVE baixar ou decodificar no máximo 2 mídias ao mesmo tempo; o pedido seguinte espera na fila até 30 s e, SE não houver vaga, ENTÃO DEVE receber o erro de ferramenta `MCP_MEDIA_BUSY` ("Outra mídia está sendo enviada. Tente de novo em instantes.").
- MCP-03.1 — `criar_post` DEVE criar um post com as mesmas regras do composer: contas de destino, formato por destino, legenda-base e ajustes por rede, primeiro comentário, mídia da biblioteca (por id, na ordem dada), categoria e tags, e o dia e a hora no fuso da sub-conta.
- MCP-03.2 — `criar_post` DEVE aceitar o modo `rascunho` (padrão: dia e hora planejados, sem agendar) ou `agendar`; `agendar` exige horário a partir de 15 min no futuro; SE o horário for mais cedo, ENTÃO DEVE recusar o post com a mensagem do motivo.
- MCP-03.3 — ONDE a sub-conta exigir aprovação (spec 08), o post agendado pelo conector DEVE seguir a mesma regra de um post agendado na tela (entra pendente de aprovação e só sai depois de aprovado). O conector NUNCA aprova, envia para o cliente aprovar nem publica na hora.
- MCP-03.4 — `criar_posts_em_lote` DEVE aceitar de 1 a 31 posts na mesma sub-conta e tratar cada um como `criar_post` isolado: os válidos são criados e cada recusado volta com o índice e o motivo, sem desfazer os outros.
- MCP-03.5 — SE a validação recusar um post (legenda longa, mídia incompatível com a rede, conta indisponível, id de outra sub-conta), ENTÃO a ferramenta DEVE responder erro de ferramenta com o código estável, a mensagem em pt-BR e o campo, para o Claude corrigir e tentar de novo.
- MCP-03.6 — `editar_post` DEVE alterar legenda, ajustes, primeiro comentário, mídia, categoria, tags, contas ou dia e hora de um post em rascunho ou agendado, com a versão do post (concorrência otimista, como no composer); post já em envio, publicado, cancelado ou apagado DEVE ser recusado. SE a sub-conta estiver no modo de aprovação `CLIENT` ou `INTERNAL_AND_CLIENT` e o post estiver aguardando o cliente (`PENDING_CLIENT`) ou aprovado (`APPROVED`), ENTÃO DEVE ser recusado com `MCP_POST_IN_CLIENT_APPROVAL` ("Este post já está com o cliente para aprovação ou foi aprovado por ele. Edite pelo CRM."), sem mudar nada; a regra é só do conector (a tela segue a spec 08). No modo `INTERNAL`, o aprovado editado volta a `PENDING_INTERNAL` (MCP-03.3).
- MCP-03.7 — `apagar_post` DEVE apagar (logicamente) um post em rascunho ou agendado e nada mais; post publicado ou em envio DEVE ser recusado, e o post com o cliente ou aprovado por ele, como em MCP-03.6, com `MCP_POST_IN_CLIENT_APPROVAL`.
- MCP-03.8 — Toda criação, edição e exclusão pelo conector DEVE gravar a auditoria das ações equivalentes da tela com `via: 'mcp'` e o id da autorização, e os posts criados DEVEM aparecer no calendário como os outros.

### MCP-04 — Instruções para o Claude
- MCP-04.1 — Configurações da sub-conta DEVE ter a seção "Claude" com o endereço do conector e o botão "Copiar instruções", que gera o texto do projeto do Claude: nome e id da sub-conta, fuso, modo de aprovação, redes conectadas e as regras de MCP-02.7, e a orientação de sempre usar esse id.

### MCP-05 — Acesso, isolamento e limites
- MCP-05.1 — Cada chamada de ferramenta DEVE rodar no contexto do tenant (CLS + RLS) da sub-conta pedida; sub-conta arquivada, inexistente ou de outra agência DEVE responder o mesmo erro "sub-conta não encontrada" (equivalente ao 404).
- MCP-05.2 — O conector DEVE ter só estas permissões, em qualquer sub-conta da agência: `LOCATION_VIEW`, `SOCIAL_ACCOUNTS_VIEW`, `MEDIA_VIEW`, `MEDIA_UPLOAD`, `POSTS_VIEW`, `POSTS_EDIT`, `POSTS_PUBLISH` (só para agendar, nunca para publicar na hora) e `METRICS_VIEW`. Aprovar, mexer em conexões, usuários, configurações, filas, séries e relatórios NÃO DEVE ser possível por nenhuma ferramenta.
- MCP-05.3 — As rotas novas (OAuth e `/api/mcp`) DEVEM ter limites nomeados, com 429 `RATE_LIMITED` e `Retry-After`; as chamadas de ferramenta DEVEM ter limite por autorização.
- MCP-05.4 — Ids de qualquer recurso (conta, mídia, categoria, tag, post) de outra sub-conta DEVEM ser tratados como inexistentes, e as rotas e ferramentas novas entram na suíte de isolamento.
- MCP-05.5 — Logs NÃO DEVEM conter tokens, códigos, verificadores PKCE, legendas nem argumentos inteiros das ferramentas; só o nome da ferramenta, a sub-conta, a autorização, a duração e o resultado.

### Não funcionais
- MCP-NF1 — `criar_posts_em_lote` com 31 posts DEVE responder em até 10 s (p95) e as ferramentas de leitura em até 1 s (p95).
- MCP-NF2 — O conector DEVE funcionar adicionado como conector personalizado no claude.ai e no Claude Code, conferido na tarefa de fechamento.

## 3. Design

### 3.1 Visão geral
- **Servidor MCP** dentro da `api`, em `POST /api/mcp`, modo **sem estado** (cada pedido JSON-RPC é independente; sem sessão em memória, que quebraria com duas réplicas da api). `GET` e `DELETE` em `/api/mcp` respondem 405.
- **Servidor de autorização próprio** em `/api/mcp-oauth/*`: o CRM já tem login, 2 etapas e sessão; o conector só ganha consentimento, códigos e tokens. Isso vira o **ADR-030**.
- **Conexão da agência:** só OWNER e ADMIN autorizam; a autorização guarda quem autorizou e vale para todas as sub-contas ativas da agência. Cada ferramenta roda como esse usuário (OWNER/ADMIN já têm acesso a todas as sub-contas), com a permissão limitada à lista de MCP-05.2.
- **As ferramentas chamam os services que já existem** (nomes indicativos, conferidos na tarefa 4: `PostsService`, `ScheduleService`, `BestTimesService`, `AssetsService`, `LabelsService`, `SocialAccountsService`), dentro de `runInTenant`, com o mesmo `LocationGuard` lógico (acesso, papel efetivo) feito por um helper `McpTenant.enter(authorization, locationId)`. Nada de regra de negócio nova na camada MCP: ela traduz argumentos e erros.
- **SDK oficial** `@modelcontextprotocol/sdk` para o protocolo (dependência nova, no ADR-030). A tarefa 1 confere a compatibilidade com o zod do projeto; SE não for compatível, o servidor implementa o mínimo do JSON-RPC (`initialize`, `tools/list`, `tools/call`, `ping`) à mão, sem dependência, com os schemas expostos como JSON Schema gerado pelo `z.toJSONSchema` do zod 4.

### 3.2 Dados (migration `<timestamp>_mcp`)
- **`mcp_clients`** — classe Sistema (registro dinâmico; não é de ninguém até a autorização):
  - `id` uuid PK; `client_id` text único (público, aleatório);
  - `client_name` text (1 a 100, sanitizado); `redirect_uris` text[] (1 a 5, todos da lista permitida);
  - `token_endpoint_auth_method` text (`none` ou `client_secret_post`); `client_secret_hash` text nulo;
  - `created_at`, `last_used_at` timestamptz. Clientes sem nenhuma autorização são apagados após 7 dias (job diário).
- **`mcp_authorizations`** — classe Agência (`agency_id`):
  - `id` uuid PK; `agency_id`; `user_id` uuid FK → users `ON DELETE CASCADE` (quem autorizou, OWNER ou ADMIN); `client_id` uuid FK → mcp_clients;
  - `scopes` text[] (hoje só `crm`); `created_at`, `last_used_at`, `revoked_at` timestamptz nulos;
  - índice (`user_id`, `created_at desc`).
- **`mcp_auth_codes`** — classe Sistema: `code_hash` text PK (HMAC); `authorization_id` FK cascata; `code_challenge` text; `redirect_uri` text; `resource` text; `expires_at`; `used_at` nulo.
- **`mcp_tokens`** — classe Sistema: `token_hash` text PK (HMAC); `authorization_id` FK cascata; `kind` enum `mcp_token_kind` (`ACCESS`, `REFRESH`); `family_id` uuid (cadeia de renovação); `expires_at`; `used_at` nulo (renovação usada); `created_at`. Índices (`authorization_id`), (`expires_at`).
- **RLS:** `ENABLE` + `FORCE` em `mcp_authorizations` com política por `app.agency_id`. As três tabelas de Sistema seguem o padrão de `refresh_tokens` (sem RLS, acessadas só pelo módulo `mcp-auth`, na lista justificada do `rls-coverage`). `crm_system` sem acesso às quatro (`REVOKE`).
- **Auditoria:** ações `mcp.authorized`, `mcp.revoked`, `mcp.token_reuse_detected`; as ações de post e de mídia ganham `data.via = 'mcp'` e `data.mcpAuthorizationId`.

### 3.3 OAuth (rotas e regras)
| Rota | Função |
| --- | --- |
| `GET /.well-known/oauth-protected-resource/api/mcp` | RFC 9728: `resource`, `authorization_servers`, `scopes_supported: ['crm']` |
| `GET /.well-known/oauth-authorization-server/api/mcp-oauth` (e `/.well-known/oauth-authorization-server`) | RFC 8414: endpoints, `code_challenge_methods_supported: ['S256']`, `grant_types_supported: ['authorization_code','refresh_token']`, `token_endpoint_auth_methods_supported: ['none','client_secret_post']` |
| `POST /api/mcp-oauth/register` | RFC 7591, público, limite `mcp_register` |
| `GET /api/mcp-oauth/authorize` | Confere cliente, `redirect_uri`, `response_type=code`, PKCE `S256`, `state`, `resource`; erro antes de validar o `redirect_uri` vira página de erro, depois vira redirecionamento com `error`. Redireciona ao web `/mcp/autorizar?pedido=<id>` (pedido guardado no Redis por 10 min, nunca com os parâmetros crus na URL do web) |
| `GET /api/v1/mcp/requests/:id` | Sessão do CRM: dados da tela (nome do cliente, conta logada) |
| `POST /api/v1/mcp/requests/:id/approve` e `/deny` | Sessão do CRM: grava `mcp_authorizations` + código, devolve a URL de retorno (`redirect_uri?code=…&state=…` ou `error=access_denied`) |
| `POST /api/mcp-oauth/token` | `authorization_code` (PKCE, uso único, mesmo `redirect_uri`, `resource`) e `refresh_token` (rotação, reuso revoga a família e a autorização) |
| `POST /api/mcp-oauth/revoke` | RFC 7009 |
| `GET /api/v1/mcp-authorizations`, `DELETE /api/v1/mcp-authorizations/:id` | Conexões do Claude da agência; só OWNER e ADMIN (`USERS_MANAGE`) |

- **Lista permitida de `redirect_uri`** (`MCP_ALLOWED_REDIRECTS` no shared, conferida na tarefa 1 com a documentação atual do Claude): `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`, e `http://localhost:*` / `http://127.0.0.1:*` com qualquer caminho.
- **Token de acesso:** opaco, 32 bytes aleatórios em base64url, prefixo `crm_mcp_`, validade 1 h; o resource server busca pelo HMAC, confere autorização não revogada, usuário ativo e ainda OWNER ou ADMIN, e `resource` = `https://<app>/api/mcp`. `last_used_at` atualizado no máximo uma vez por minuto.
- **Edge (Caddy):** nova regra `handle /.well-known/oauth-*` → `crm-api:3000`; o resto já passa por `/api/*`.

### 3.4 Ferramentas MCP
Nomes em português (a equipe lê o que o Claude chama). Todas exigem `subconta_id` (uuid), menos `listar_subcontas`. Descrições das ferramentas em pt-BR, orientando o Claude (ex.: "use o id da sub-conta das instruções do projeto"). Anotações MCP: leitura com `readOnlyHint`; `apagar_post` com `destructiveHint`.

| Ferramenta | Permissão | Service | Notas |
| --- | --- | --- | --- |
| `listar_subcontas` | — | `LocationsService.list` | ativas, com redes conectadas |
| `listar_contas` | `SOCIAL_ACCOUNTS_VIEW` | `SocialAccountsService.list` | `pode_receber_posts` |
| `listar_midia` | `MEDIA_VIEW` | `AssetsService.list` | `busca`, `tipo`, `cursor`; só `READY` |
| `listar_categorias_e_tags` | `POSTS_VIEW` | `LabelsService` | |
| `ver_calendario` | `POSTS_VIEW` | `PostsService.calendar` | `de`, `ate` (datas locais, ≤ 62 dias) |
| `melhores_horarios` | `METRICS_VIEW` | `BestTimesService` | mesmo contrato do LOP-01 |
| `enviar_midia` | `MEDIA_UPLOAD` | `AssetsService` (mesmo caminho do upload + medição) | `nome`, `conteudo_base64` (≤ 8 MB) ou `url` (`https`, ≤ 100 MB); devolve `midia_id` |
| `regras_das_redes` | `SOCIAL_ACCOUNTS_VIEW` | shared (limites de validação) | só redes conectadas |
| `criar_post` | `POSTS_EDIT` (+ `POSTS_PUBLISH` para `agendar`; nunca "publicar agora") | `PostsService.create` + `ScheduleService.schedule` | numa transação por post |
| `criar_posts_em_lote` | idem | idem, por item | 1 a 31 itens |
| `editar_post` | `POSTS_EDIT` (+ `POSTS_PUBLISH` se agendado) | `PostsService.update` | exige `versao` |
| `apagar_post` | `POSTS_EDIT` (+ `POSTS_PUBLISH` se agendado) | `PostsService.delete` | rascunho ou agendado |

- **Argumentos do post** (`McpPostInput`, zod `strict()` no shared): `contas[]` (id e formato), `legenda`, `ajustes[]` (por conta: legenda, primeiro comentário), `primeiro_comentario`, `midia_ids[]` (0 a 10, ordem), `categoria_id`, `tags[]` (nomes; criadas se não existirem, como no composer, até 10), `data` (`AAAA-MM-DD`), `hora` (`HH:MM`, fuso da sub-conta), `modo` (`rascunho` | `agendar`). O shared converte para o `PostCreateBody`/`ScheduleInput` que já existem.
- **Respostas:** JSON curto com ids, status e o link do post no CRM (`https://<app>/l/<sub-conta>/posts/<id>`), para o Claude mostrar à pessoa. Erros de ferramenta: `isError: true` com `{ codigo, mensagem, campo, indice? }`, usando os códigos e as mensagens pt-BR já existentes.
- **`enviar_midia` por link (SSRF):** só `https` na porta 443; o host é resolvido antes e recusado se algum endereço for privado, de loopback, link-local, CGNAT, multicast ou do próprio servidor (IPv4 e IPv6); a conexão usa o IP já conferido (sem nova resolução); redirecionamento só para `https` e conferido de novo (até 3); tempo total 60 s; corte no tamanho máximo durante a leitura; tipo conferido pelos primeiros bytes (assinatura), não pelo cabeçalho. O arquivo vai para o storage pelo adapter, com a chave gerada no servidor, e passa pela mesma medição do upload da tela (ADR-021). Feito em `integrations/fetch/safe-fetch.ts`, sem dependência nova.
- **Limites:** `mcp_tools` (60 chamadas por minuto por autorização), `mcp_media` (30 envios de mídia por hora por autorização), `mcp_token` (30/min por IP), `mcp_register` (10/h por IP), `mcp_authorize` (30/min por IP). Em `/api/mcp`, o 429 volta como resposta HTTP com `Retry-After` (o cliente MCP reenvia).

### 3.5 Servidor
- **`modules/mcp-auth`:** metadados, registro, authorize, consentimento (só OWNER e ADMIN), token, revogação, conexões da agência, limpeza diária (códigos vencidos, tokens vencidos há mais de 1 dia, clientes órfãos com mais de 7 dias), invalidação ao desativar quem autorizou ou ao rebaixá-lo a MEMBER (`UsersService` revoga as autorizações dele).
- **`modules/mcp`:** controller `POST /api/mcp` (rota `@Public()` do JWT, com guard próprio `McpTokenGuard` que põe `userId`, `agencyId` e `authorizationId` no CLS), servidor do SDK em modo sem estado, registro das ferramentas, `McpTenant.enter` (mesma conferência do `LocationGuard` + papel efetivo + intersecção com MCP-05.2), mapeamento de erros de domínio para erro de ferramenta, log enxuto (MCP-05.5).
- **Auditoria "via Claude":** o `AuditService` lê `mcpAuthorizationId` do CLS e acrescenta `via: 'mcp'` nos registros de post; a tela de auditoria mostra "via Claude".

### 3.6 Web
- **`/mcp/autorizar`** (rota fora de `/l/:locationId`, exige login; sem sessão, vai ao login e volta; MEMBER vê o aviso de MCP-01.3): cartão com "**<nome do cliente>** quer acessar o CRM Sociais da agência, em todas as sub-contas", a lista do que pode (ver sub-contas, contas, mídia, calendário e melhores horários; enviar mídia; criar, editar e apagar rascunhos e agendados) e do que **não** pode (aprovar, publicar na hora, mexer em conexões, usuários e configurações), botões "Autorizar" e "Cancelar". Depois, redireciona para a URL devolvida.
- **Agência → "Integrações"** (OWNER e ADMIN): seção "Claude" com o endereço do conector, o passo a passo para adicionar no Claude, e a tabela das conexões (cliente, quem autorizou, conectada em, último uso) com "Revogar" (confirmação).
- **Configurações da sub-conta → "Claude":** "Copiar instruções" para o projeto do Claude daquele cliente (texto de MCP-04.1, montado no web a partir de `GET` já existentes e das regras do shared).

### 3.7 Testes
- **Shared:** `McpPostInput` → `PostCreateBody`/`ScheduleInput` (fuso, ajustes, tags), lista permitida de `redirect_uri` (portas, caminhos, esquemas recusados), limites.
- **Server (Testcontainers):**
  - OAuth ponta a ponta com um cliente de teste: registro, authorize, consentimento (MEMBER recusado), token, renovação com rotação, reuso revogando tudo, PKCE errado, código reusado ou vencido, `redirect_uri` divergente, revogação, quem autorizou desativado ou rebaixado;
  - `enviar_midia`: base64 válido, tipo falso pela assinatura, acima do limite; link com IP privado, `localhost`, IPv6 de loopback, redirecionamento para endereço interno, `http`, tamanho excedido no meio da leitura e tempo esgotado (servidor de teste local, nunca a internet);
  - metadados e 401 com `WWW-Authenticate`;
  - cada ferramenta com sucesso, sub-conta de outra agência e arquivada (mesmo erro), ids de outra sub-conta (MCP-05.4), e a ausência de qualquer caminho para aprovar ou publicar na hora;
  - `criar_post` em rascunho e agendado, com aprovação ligada (fica pendente), horário a menos de 15 min, lote com itens válidos e recusados (MCP-03.4), edição com versão velha, apagar publicado recusado;
  - auditoria com `via: 'mcp'`; logs sem token nem legenda (MCP-05.5);
  - 429 nos quatro limites; MCP-NF1.
- **Web:** tela de consentimento (autorizar, cancelar, sem sessão, MEMBER), Integrações da agência (revogar), seção "Claude" da sub-conta (copiar instruções com as redes dela).
- **E2E:** fluxo de consentimento no navegador com um cliente de teste e a chamada `criar_post` pelo cliente MCP do SDK, vendo o post no calendário.

## 4. Tarefas

> Regras do modo entrega: cada tarefa com testes e `graphify update .`, commit `feat(mcp): <resumo> [IDs]`. **Onda 1** num agente; **onda 2** com três agentes em paralelo (OAuth, ferramentas, web); **onda 3** fecha. Os contratos de 3.2 a 3.4 são o acordo entre as tarefas paralelas.

### Onda 1
- [x] 1. **Contratos no shared + ADR-030**
  - `mcp.ts`: lista permitida de `redirect_uri`, escopo, validades, limites, nomes das ferramentas, `McpPostInput` e conversões, schemas das respostas, códigos de erro e mensagens pt-BR, texto das instruções (função pura).
  - ADR-030: conector MCP com servidor de autorização próprio, sem estado, SDK oficial (ou JSON-RPC mínimo).
  - Conferir na documentação atual do Claude: URLs de callback, registro dinâmico, `resource`, e a compatibilidade do SDK com o zod 4; registrar o resultado no ADR.
  - _Requisitos: MCP-01.2, MCP-03.1, MCP-03.2, MCP-05.2, MCP-05.3_
- [x] 2. **Schema com RLS**
  - Migration `<timestamp>_mcp`: enum, quatro tabelas, índices, `ENABLE`/`FORCE` e política em `mcp_authorizations`, grants, `REVOKE` do `crm_system`; `data-model.md` no mesmo commit; ajuste de `rls-coverage`.
  - _Requisitos: MCP-01.5, MCP-01.6, MCP-05.1_

### Onda 2 (em paralelo)
- [x] 3. **Servidor: OAuth e apps conectados**
  - `modules/mcp-auth` (3.3 e 3.5), metadados, rotas, limpeza, revogação ao desativar ou rebaixar quem autorizou, auditoria, limites; regra do Caddy de borda.
  - Expõe `McpTokenService.verify(token) → { authorizationId, userId, agencyId } | null` para a tarefa 4.
  - _Requisitos: MCP-01.1–01.7, MCP-05.3, MCP-05.5_
- [x] 4. **Servidor: ferramentas MCP**
  - `modules/mcp` (3.4 e 3.5), `McpTokenGuard` contra a interface de `McpTokenService` (nos testes, tokens gravados direto no banco), as doze ferramentas, `safe-fetch` do `enviar_midia`, erros, auditoria "via Claude", log enxuto; MCP-NF1.
  - _Requisitos: MCP-02.1–02.7, MCP-03.0–03.8, MCP-05.1–05.5, MCP-NF1_
- [x] 5. **Web: consentimento, apps conectados e instruções**
  - Tela `/mcp/autorizar`, "Integrações" da agência, seção "Claude" em Configurações da sub-conta, "via Claude" na auditoria.
  - _Requisitos: MCP-01.3, MCP-01.7, MCP-04.1_

### Onda 3
- [ ] 6. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor (foco em OAuth e isolamento), E2E do consentimento + `criar_post`, deploy, e conferência real: adicionar o conector no claude.ai e no Claude Code, num projeto com as instruções da sub-conta de teste, criar 3 posts (rascunho, agendado, lote) e conferir no calendário (MCP-NF2). Status desta spec e do `README.md`.
  - _Requisitos: MCP-NF2_

## 5. Decisões aprovadas (21/12/2026)

1. **O Claude não aprova nem publica na hora.** Ele cria rascunhos ou agenda com pelo menos 15 min de antecedência; com aprovação ligada, o post fica pendente até alguém da equipe aprovar no CRM.
2. **Mídia criada ou anexada no Claude entra no CRM** pela ferramenta `enviar_midia` (conteúdo até 8 MB ou link `https` até 100 MB, com proteção contra SSRF). A biblioteca do CRM continua valendo.
3. **Um Claude só, da agência, gerencia todas as sub-contas.** Quem conecta é um OWNER ou ADMIN; a conexão vale para todas as sub-contas ativas e aparece em Agência → Integrações, com "Revogar".
4. **O conector edita e apaga só rascunhos e agendados**, nunca o que já saiu ou está saindo.
5. **Lote de até 31 posts por chamada** (um mês de um post por dia), cada um validado sozinho.
6. **Pasta ↔ cliente pelas instruções do projeto do Claude**, geradas pelo CRM com o id da sub-conta. O conector exige o id em toda ferramenta, para o Claude nunca "adivinhar" o cliente.
7. **Tudo em português:** nomes e descrições das ferramentas, argumentos, respostas e mensagens de erro.

## Changelog

| Data | Mudança |
| --- | --- |
| 21/12/2026 | Versão inicial em modo entrega, pedida pelo dono antes do piloto (exceção ao plano de entrega mínima). `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
| 21/12/2026 | Aprovada pelo dono com mudanças: mídia criada no Claude entra pela ferramenta `enviar_midia` (base64 ou link `https` com proteção contra SSRF), e a conexão passa a ser única da agência (OWNER ou ADMIN autoriza, vale para todas as sub-contas, gerida em Agência → Integrações). |
| 21/12/2026 | Tarefa 1 (`packages/shared/src/mcp.ts`, `schemas/mcp.ts`, ADR-030), detalhado além do texto: (a) documentação do Claude conferida: só `https://claude.ai/api/mcp/auth_callback` é citado (o de `claude.com` fica na lista pela spec); o Claude Code declara `http://localhost/callback` e `http://127.0.0.1/callback` e muda a porta a cada sessão, então o retorno local casa **sem a porta** entre o registro e o `authorize` (`mcpRedirectUriMatches`; entre `authorize` e `token` segue exato); sem CIMD (o Claude cai no DCR quando o servidor não anuncia `client_id_metadata_document_supported`); `/token` em `application/x-www-form-urlencoded`; `scopes_supported` sem `offline_access`. (b) Endereços de retorno só na forma canônica do `URL` (porta padrão explícita, maiúsculas no host, `..`, `\`, userinfo e fragmento recusados) e até 2.048 caracteres. (c) Token de renovação com prefixo próprio `crm_mcpr_`. (d) Corpos do OAuth em `z.object` não estrito (o RFC 7591 manda ignorar metadados desconhecidos); o resto estrito. (e) `McpPostInput`: data e hora juntas ou nenhuma (rascunho sem dia é aceito), `agendar` exige as duas; opções por rede em `youtube`/`tiktok`/`facebook` por conta (sem elas o YouTube não teria título); as tags vão por nome e a conversão devolve `tagNames` à parte, para o servidor só criar tags depois de o post passar na conferência. (f) `listar_midia` pagina por `pagina` (número), não `cursor`, como o `AssetsService`. (g) Limite `mcp_tools`/`mcp_media` com o rastreador novo `authorization` (`trackers.ts`, cai no IP sem autorização no contexto). (h) SDK 1.32.3 compatível com o zod 4.6.7 (`peerDependencies` `zod ^3.25 \|\| ^4.0`). |
| 21/12/2026 | Tarefa 2 (migration `20261224000000_mcp`), além da seção 3.2: `mcp_auth_codes` e `mcp_tokens` ganham `agency_id` com FK composta (`authorization_id`, `agency_id`) → `mcp_authorizations`, porque o guard acha o token pelo HMAC sem tenant e só lê a autorização (classe Agência, RLS) depois de entrar no contexto da agência; as duas entram na lista justificada do `rls-coverage`. Quem autorizou com FK composta (`user_id`, `agency_id`) → `users` (novo único (`id`, `agency_id`)). `mcp_authorizations.client_id` com `ON DELETE RESTRICT`: a limpeza dos clientes órfãos (tarefa 3) roda no worker sem agência, enxerga zero autorizações pelo RLS e precisa apagar cliente a cliente (a FK recusa o que tem conexão) ou ler as autorizações agência por agência. `created_at` em `mcp_auth_codes`. |
| 21/12/2026 | Tarefa 4 (`modules/mcp`, `test/integration/mcp-tools.int-spec.ts`), além do texto: (a) o guard de identidade do conector (`McpIdentityModule`, global) roda antes do rate limit, como o `AuthIdentityGuard`, para o `mcp_tools`/`mcp_media` contarem por autorização; a recusa 401 (com `WWW-Authenticate` e `error="invalid_token"` quando veio token) fica no `McpTokenGuard` da rota, depois do limite. (b) O guard de identidade confere o token pelo `McpTokenService` da tarefa 3 (importa o `McpAuthModule`); os testes gravam tokens com `newMcpToken` e `mcpTokenHash`. (c) Só `tools/call` conta no `mcp_tools`, e só `enviar_midia` no `mcp_media` (inclusive com argumentos inválidos); `initialize` e `tools/list` não. (d) SDK em baixo nível (`Server` + `StreamableHTTPServerTransport` sem sessão, resposta JSON), um servidor por requisição, para manter o formato de erro `{codigo, mensagem, campo, indice?}`; o resultado vai em texto JSON e em `structuredContent`. (e) MCP-03.3: o conector agenda como EDITOR (`SUBMIT`): `INTERNAL` e `INTERNAL_AND_CLIENT` → `PENDING_INTERNAL`; em `CLIENT` o post fica `NONE` e a trava do envio (ADR-026) segura; editar um aprovado volta a pedir aprovação como EDITOR. Nunca `APPROVE`, `SEND_TO_CLIENT` nem `AUTO_APPROVE`. (f) MCP-03.7: `PostsService.cancelAndRemove` cancela os destinos e apaga numa transação, com o post travado; publicado, em envio ou com algum destino fora de `DRAFT`/`SCHEDULED`/`ON_HOLD` é recusado. (g) MCP-02.5: até 62 dias em duas consultas de 42 dias ao `CalendarService` (o limite da rota não muda). (h) Tags por nome criadas na mesma transação do post (`PostsService.create` com `tagNames`; só ficam se o post passar); na edição, pelo caminho das marcações (`changePostLabels`, auditoria `post.labels_changed`). (i) `enviar_midia` usa `AssetsService.createFromBytes` (mesma chave, HEAD, auditoria `asset.uploaded` e medição pelo worker: largura/altura ficam nulas até a medição, como na tela), `safeFetch` com `MCP_BLOCKED_ADDRESSES` (novo, opcional, IPs separados por vírgula, inclusive mapeados em IPv6) e só `jpeg`/`png`/`webp`/`mp4`/`quicktime`; nome com extensão de outro tipo → `MCP_MEDIA_TYPE_MISMATCH`. (j) A auditoria marca `via: 'mcp'` e `mcpAuthorizationId` em todo registro não-sistema feito no contexto do conector. (k) Corpo de até 12 MB só em `/api/mcp`; `api/mcp` entra em `UNPREFIXED_ROUTES` (fora do prefixo e com o middleware do contexto montado à parte). (l) `/api/mcp` na lista de rotas públicas (a autenticação é o token do conector) e com suíte própria de zod/isolamento (MCP-05.1 e MCP-05.4 no teste do conector). |
| 21/12/2026 | Tarefa 5 (web), além da seção 3.6: (a) a tela usa os tipos do shared (`McpAuthRequestView`, `McpAuthDecisionResponse`, `McpAuthorizationDto`, sem schema novo); MEMBER é reconhecido pelo papel da sessão, por `canAuthorize: false` ou pelo 403 `MCP_OWNER_OR_ADMIN_REQUIRED` (no `GET` ou no `approve`), sem botões; 404 no pedido (ou na decisão) mostra "Pedido vencido" com a instrução de clicar em "Conectar" de novo no Claude. (b) A URL de retorno só é seguida se for `http(s)` (nunca `javascript:`). (c) A rota fica dentro do `RequireAuth` e fora do `AppLayout` (layout das telas de entrada). (d) Integrações exige `USERS_MANAGE` (OWNER/ADMIN), como a API. (e) Seção "Claude" das Configurações visível com `SOCIAL_ACCOUNTS_VIEW` (todo papel da sub-conta); as contas são buscadas ao clicar em "Copiar instruções" (`ensureQueryData` da consulta já existente) e contam como conectadas as que não estão `DISCONNECTED`; o link para Integrações só aparece para OWNER/ADMIN. (f) Auditoria: etiqueta "via Claude" quando `data.via === 'mcp'`. |
| 21/12/2026 | Tarefa 3 (`modules/mcp-auth`), detalhado além do texto: (a) as rotas fora de `/api/v1` (`/.well-known/oauth-*`, com e sem o sufixo do caminho, e `/api/mcp-oauth/{register,authorize,token,revoke}`) são excluídas do prefixo global por caminho exato (`UNPREFIXED_ROUTES` em `configure-api.ts`) e recebem o middleware do `nestjs-cls` à parte, porque o Nest só o monta sob o prefixo; `/api/mcp-oauth` ganha parser form-urlencoded (`extended: false`, 16 kB). (b) Erros do `authorize` antes de confiar no retorno (cliente desconhecido, `redirect_uri` não registrado) viram página HTML 400 da própria api, sem redirecionar; os demais voltam ao cliente com `error` e `state` (`unsupported_response_type`, `invalid_scope`, `invalid_target`, `invalid_request`). (c) Pedido no Redis em `mcp:auth-request:<id>` (id de 32 bytes em base64url, 10 min), consumido com `GETDEL` na primeira decisão; `GET /api/v1/mcp/requests/:id` serve qualquer pessoa logada (MEMBER recebe `canAuthorize: false`), e `approve`/`deny` exigem OWNER ou ADMIN relido do banco (403 `MCP_OWNER_OR_ADMIN_REQUIRED`; pedido vencido ou usado: 404 `MCP_REQUEST_NOT_FOUND`); `GET /api/v1/mcp-authorizations` devolve `{ items }`, e revogar o que não existe ou é de outra agência responde 404 `MCP_AUTHORIZATION_NOT_FOUND`. (d) O código é gasto em qualquer tentativa (PKCE, `redirect_uri`, `resource` ou cliente errados também o invalidam); código reapresentado conta como reuso, como a renovação: `mcp.token_reuse_detected` e a autorização revogada (RFC 6749, 4.1.2). Renovação de outro cliente é recusada sem derrubar a conexão. (e) O `resource` é conferido no `authorize` e no `token` e não fica gravado no token (só há um recurso); `McpTokenService.verify` confere HMAC, tipo, validade, autorização ativa e quem autorizou ativo e OWNER/ADMIN. Na renovação, quem deixou de ser elegível derruba a conexão (`mcp.revoked`, `reason: user_ineligible`). (f) Revogação RFC 7009: token de renovação revoga a conexão; de acesso, apaga só aquele token; desconhecido, 200. (g) HMAC com prefixo por uso (`mcp-token:`, `mcp-code:`, `mcp-client:`; `mcpTokenHash` exportado para os testes das ferramentas). `client_id` no formato `mcpc_` + 24 caracteres, conferido antes de ir ao banco. (h) Limpeza diária como job scheduler do BullMQ no worker (fila `mcp-auth`, 04:30 de São Paulo, id fixo, sem tenant), não como varredura do scheduler: só toca tabelas da classe Sistema; clientes órfãos saem um a um (FK `RESTRICT`), e só os com `created_at` e `last_used_at` de mais de 7 dias são tentados. (i) `mcp_register`, `mcp_authorize` e `mcp_token` fecham sem contador (Redis fora: 503), como o `oauth`; o `/revoke` conta no `mcp_token`. |
| 21/12/2026 | Revisão de segurança do conector. Corrigidos: (1) MCP-05.3 — lote JSON-RPC (lista de mensagens) em `POST /api/mcp` é recusado com 400 `-32600`: o SDK aceita até 100 mensagens por pedido, que contavam uma vez só no `mcp_tools`/`mcp_media` e rodavam em paralelo (até 100 downloads de 100 MB); (2) MCP-05.3 — o corpo de 12 MB em `/api/mcp` só vale com `Authorization: Bearer crm_mcp_…`; sem ele, o parser geral de 1 MB (413), para ninguém sem token fazer a api ler 12 MB antes do rate limit; (3) MCP-03.2/MCP-03.3 — `editar_post` recusa (`MCP_SCHEDULE_TOO_SOON`, campo `contas`) incluir conta nova num post agendado que sai em menos de 15 min ou retido com horário já passado: o destino novo entra no horário atual do post (Regra 1.7) e sairia na hora, mesmo com reagendamento no mesmo pedido (a edição roda antes de mover). Conferidos sem mudança: PKCE `S256`, código de uso único com reuso revogando, rotação e reuso da renovação, `redirect_uri` exato (porta livre só no loopback), sem open redirect (erro de cliente/retorno vira página), decisão com JWT em cabeçalho (sem CSRF), papel relido do banco, sub-conta arquivada/de outra agência, ids de outra sub-conta via RLS, `safeFetch` (IP fixado, redirecionamentos, IPv6, mapeados, lista extra), logs, `cancelAndRemove` com os destinos travados contra o dispatcher. Em aberto para decisão: no modo `CLIENT`, editar pelo conector um post `APPROVED` volta a `PENDING_CLIENT` (o `RESET` da spec 08 vale para qualquer editor), o que deixa o post visível no link do cliente sem a equipe mandar; e até 30 downloads de 100 MB por autorização podem rodar ao mesmo tempo (memória), sem semáforo por processo. |
| 21/12/2026 | Fechados os dois pontos em aberto da revisão de segurança, dentro das decisões do dono (o Claude nunca aprova, nunca envia ao cliente, nunca publica na hora). (1) MCP-03.3/MCP-03.6/MCP-03.7 — `editar_post` e `apagar_post` recusam, com `MCP_POST_IN_CLIENT_APPROVAL` (campo `post_id`), post `PENDING_CLIENT` ou `APPROVED` em sub-conta no modo `CLIENT` ou `INTERNAL_AND_CLIENT` (`mcpPostInClientApproval` no shared), conferido depois da recusa por status (`MCP_POST_NOT_EDITABLE`/`MCP_POST_NOT_DELETABLE`) e antes de mudar qualquer coisa, inclusive só dia e hora ou só marcações: no `CLIENT` o `RESET` levaria o post de volta ao link do cliente sem a equipe mandar, e no aguardando cliente a edição mudaria o que o cliente vê. Só no conector; a regra da tela (spec 08) não muda. No modo `INTERNAL` o aprovado editado continua voltando a `PENDING_INTERNAL` (como EDITOR) e fica retido até nova aprovação: não é recusado. `PENDING_INTERNAL`, `CHANGES_REQUESTED` e `NONE` seguem editáveis nos modos com cliente. (2) MCP-03.0 — `McpMediaSlots`: semáforo por processo (sem dependência nova) com 2 vagas (`MCP_MEDIA.maxConcurrent`) para download ou decodificação até a gravação no storage (os bytes ficam na memória até lá); fila por ordem de chegada com espera de até 30 s (`MCP_MEDIA.queueWaitMs`), depois `MCP_MEDIA_BUSY`; a vaga é liberada em `finally` e passa direto ao próximo da fila. |
