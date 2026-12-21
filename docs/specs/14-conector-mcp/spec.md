# 14 — Conector MCP para o Claude (modo entrega) · Spec

> Status: **Em revisão** (21/12/2026, modo entrega) · Prefixo: `MCP` · Depende de: 00 (Fundação), 02 (Motor), 03 (Composer), 06 (Loop inteligente), 08 (Aprovação), 12 (Categorias e tags) · Marco: M7 (O5, loop inteligente)
> Modo entrega: um documento só (requisitos + design + tarefas), aprovado uma vez.

## 1. Contexto e escopo

A equipe planeja o conteúdo de cada cliente em projetos do Claude (uma pasta por cliente) e depois redigita tudo no composer, ou exporta um CSV sem mídia (spec 06). Esta entrega põe o CRM **dentro do Claude** como conector MCP remoto: o Claude enxerga as sub-contas, as contas conectadas, a biblioteca de mídia, o calendário e os melhores horários, e **cria os posts já configurados** (rascunho ou agendado) na sub-conta certa.

A ligação **pasta do Claude ↔ sub-conta** fica nas instruções de cada projeto do Claude. O CRM gera esse texto pronto ("Instruções para o Claude"), com o id da sub-conta e as regras de cada rede. O Claude não enxerga as pastas sozinho.

**Entra:**
- **Servidor MCP remoto** em `https://<app>/api/mcp` (transporte Streamable HTTP), que funciona como conector personalizado do Claude (claude.ai, Desktop e Claude Code).
- **Login OAuth 2.1 do conector**: a pessoa clica em "Conectar" no Claude, entra no CRM (com as 2 etapas), vê a tela de consentimento e autoriza. O conector age **como aquela pessoa**, com os papéis que ela tem em cada sub-conta.
- **Ferramentas** (seção 3.4): listar sub-contas, contas, mídia, categorias e tags; ler o calendário; sugerir melhores horários; criar posts (um ou em lote), editar e apagar rascunhos e agendados.
- **Apps conectados** em "Minha conta": lista de conectores autorizados, último uso e "Revogar".
- **"Instruções para o Claude"** em Configurações da sub-conta: texto para colar no projeto do Claude, com o endereço do conector, o id e o nome da sub-conta e as regras de cada rede conectada.
- Auditoria de tudo que o conector cria, muda ou apaga, com a marca "via Claude".

**Fora desta entrega:**
- Enviar mídia pelo Claude (arquivo do projeto ou URL). A mídia vem da biblioteca do CRM (ver decisão 2).
- Aprovar posts, publicar na hora, mexer em conexões, usuários, configurações, filas, séries ou relatórios pelo conector.
- Ler métricas detalhadas por post ou relatórios pelo conector (só os melhores horários, que já resumem as métricas).
- Chave de API pessoal (token fixo) para scripts ou n8n; webhooks.
- Conector para outros assistentes além do Claude (o protocolo é aberto, mas só o Claude é testado).

## 2. Requisitos (EARS)

### MCP-01 — Conexão (OAuth)
- MCP-01.1 — O sistema DEVE publicar os metadados OAuth do recurso (RFC 9728) e do servidor de autorização (RFC 8414), e responder 401 com `WWW-Authenticate: Bearer resource_metadata="…"` a quem chamar `/api/mcp` sem token válido.
- MCP-01.2 — O sistema DEVE aceitar o registro dinâmico de clientes (RFC 7591) só com `redirect_uris` da lista permitida (callbacks do Claude e `http://localhost`/`http://127.0.0.1` em qualquer porta, para o Claude Code e o Desktop); SE algum endereço estiver fora da lista, ENTÃO DEVE recusar com `invalid_redirect_uri`.
- MCP-01.3 — QUANDO o Claude pedir autorização, o sistema DEVE exigir sessão no CRM (login com 2 etapas quando a pessoa as usa), mostrar a tela de consentimento com o nome do cliente, o que o conector pode fazer e o que não pode, e só emitir o código com "Autorizar".
- MCP-01.4 — O fluxo DEVE exigir PKCE `S256`, código de uso único com validade de 10 min, e `redirect_uri` idêntico ao do pedido; qualquer divergência DEVE falhar sem emitir token.
- MCP-01.5 — O sistema DEVE emitir token de acesso opaco com validade de 1 h e token de renovação com validade de 30 dias e rotação a cada uso; SE um token de renovação já usado for reapresentado, ENTÃO DEVE revogar a autorização inteira (detecção de reuso).
- MCP-01.6 — Tokens DEVEM ser guardados só como HMAC, nunca aparecer em logs, e deixar de valer QUANDO a autorização for revogada ou a pessoa for desativada.
- MCP-01.7 — "Minha conta" DEVE listar os apps conectados da pessoa (nome do cliente, criado em, último uso) com "Revogar"; revogar DEVE invalidar na hora os tokens daquela autorização.

### MCP-02 — Ferramentas de leitura
- MCP-02.1 — `listar_subcontas` DEVE devolver só as sub-contas ativas a que a pessoa tem acesso, com id, nome, fuso, papel dela e modo de aprovação.
- MCP-02.2 — `listar_contas` DEVE devolver as contas conectadas da sub-conta (id, rede, tipo, nome, @, status) e marcar as que não podem receber posts (reconexão pendente ou desconectada).
- MCP-02.3 — `listar_midia` DEVE devolver os arquivos prontos da biblioteca da sub-conta (id, nome, tipo, dimensões, duração, tamanho, data), com busca por nome e paginação.
- MCP-02.4 — `listar_categorias_e_tags` DEVE devolver as categorias ativas (id, nome, cor) e as tags da sub-conta.
- MCP-02.5 — `ver_calendario` DEVE devolver os posts da sub-conta entre duas datas (no máximo 62 dias), com id, dia e hora no fuso da sub-conta, redes, status, início da legenda, categoria e tags, sem modelos ocultos nem apagados.
- MCP-02.6 — `melhores_horarios` DEVE devolver as sugestões de horário da sub-conta, com o mesmo cálculo do modal de agendar (LOP-01).
- MCP-02.7 — `regras_das_redes` DEVE devolver, para as redes conectadas da sub-conta, os limites que a validação aplica (legenda, hashtags, menções, mídias por post, formatos e proporções aceitos, primeiro comentário), lidos dos mesmos contratos do shared.

### MCP-03 — Ferramentas de escrita
- MCP-03.1 — `criar_post` DEVE criar um post com as mesmas regras do composer: contas de destino, formato por destino, legenda-base e ajustes por rede, primeiro comentário, mídia da biblioteca (por id, na ordem dada), categoria e tags, e o dia e a hora no fuso da sub-conta.
- MCP-03.2 — `criar_post` DEVE aceitar o modo `rascunho` (padrão: dia e hora planejados, sem agendar) ou `agendar`; `agendar` exige `POSTS_PUBLISH` e horário a partir de 15 min no futuro; SE faltar a permissão ou o horário for mais cedo, ENTÃO DEVE recusar o post com a mensagem do motivo.
- MCP-03.3 — ONDE a sub-conta exigir aprovação (spec 08), o post agendado pelo conector DEVE seguir a mesma regra de um post agendado na tela (entra pendente de aprovação e só sai depois de aprovado); o conector NUNCA aprova.
- MCP-03.4 — `criar_posts_em_lote` DEVE aceitar de 1 a 31 posts na mesma sub-conta e tratar cada um como `criar_post` isolado: os válidos são criados e cada recusado volta com o índice e o motivo, sem desfazer os outros.
- MCP-03.5 — SE a validação recusar um post (legenda longa, mídia incompatível com a rede, conta indisponível, id de outra sub-conta), ENTÃO a ferramenta DEVE responder erro de ferramenta com o código estável, a mensagem em pt-BR e o campo, para o Claude corrigir e tentar de novo.
- MCP-03.6 — `editar_post` DEVE alterar legenda, ajustes, primeiro comentário, mídia, categoria, tags, contas ou dia e hora de um post em rascunho ou agendado, com a versão do post (concorrência otimista, como no composer); post já em envio, publicado, cancelado ou apagado DEVE ser recusado.
- MCP-03.7 — `apagar_post` DEVE apagar (logicamente) um post em rascunho ou agendado e nada mais; post publicado ou em envio DEVE ser recusado.
- MCP-03.8 — Toda criação, edição e exclusão pelo conector DEVE gravar a auditoria das ações equivalentes da tela com `via: 'mcp'` e o id da autorização, e os posts criados DEVEM aparecer no calendário como os outros.

### MCP-04 — Instruções para o Claude
- MCP-04.1 — Configurações da sub-conta DEVE ter a seção "Claude" com o endereço do conector e o botão "Copiar instruções", que gera o texto do projeto do Claude: nome e id da sub-conta, fuso, modo de aprovação, redes conectadas e as regras de MCP-02.7, e a orientação de sempre usar esse id.

### MCP-05 — Acesso, isolamento e limites
- MCP-05.1 — Cada chamada de ferramenta DEVE rodar no contexto do tenant (CLS + RLS) da sub-conta pedida, com o papel efetivo da pessoa nela; sub-conta sem acesso, inexistente ou de outra agência DEVE responder o mesmo erro "sub-conta não encontrada" (equivalente ao 404).
- MCP-05.2 — O conector DEVE ter no máximo estas permissões, sempre cruzadas com o papel da pessoa: `LOCATION_VIEW`, `SOCIAL_ACCOUNTS_VIEW`, `MEDIA_VIEW`, `POSTS_VIEW`, `POSTS_EDIT`, `POSTS_PUBLISH` e `METRICS_VIEW`; ferramenta sem a permissão necessária DEVE responder erro de ferramenta `FORBIDDEN`.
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
- **As ferramentas chamam os services que já existem** (nomes indicativos, conferidos na tarefa 4: `PostsService`, `ScheduleService`, `BestTimesService`, `AssetsService`, `LabelsService`, `SocialAccountsService`), dentro de `runInTenant`, com o mesmo `LocationGuard` lógico (acesso, papel efetivo) feito por um helper `McpTenant.enter(authorization, locationId)`. Nada de regra de negócio nova na camada MCP: ela traduz argumentos e erros.
- **SDK oficial** `@modelcontextprotocol/sdk` para o protocolo (dependência nova, no ADR-030). A tarefa 1 confere a compatibilidade com o zod do projeto; SE não for compatível, o servidor implementa o mínimo do JSON-RPC (`initialize`, `tools/list`, `tools/call`, `ping`) à mão, sem dependência, com os schemas expostos como JSON Schema gerado pelo `z.toJSONSchema` do zod 4.

### 3.2 Dados (migration `<timestamp>_mcp`)
- **`mcp_clients`** — classe Sistema (registro dinâmico; não é de ninguém até a autorização):
  - `id` uuid PK; `client_id` text único (público, aleatório);
  - `client_name` text (1 a 100, sanitizado); `redirect_uris` text[] (1 a 5, todos da lista permitida);
  - `token_endpoint_auth_method` text (`none` ou `client_secret_post`); `client_secret_hash` text nulo;
  - `created_at`, `last_used_at` timestamptz. Clientes sem nenhuma autorização são apagados após 7 dias (job diário).
- **`mcp_authorizations`** — classe Agência (`agency_id`):
  - `id` uuid PK; `agency_id`; `user_id` uuid FK → users `ON DELETE CASCADE`; `client_id` uuid FK → mcp_clients;
  - `scopes` text[] (hoje só `crm`); `created_at`, `last_used_at`, `revoked_at` timestamptz nulos;
  - índice (`user_id`, `created_at desc`).
- **`mcp_auth_codes`** — classe Sistema: `code_hash` text PK (HMAC); `authorization_id` FK cascata; `code_challenge` text; `redirect_uri` text; `resource` text; `expires_at`; `used_at` nulo.
- **`mcp_tokens`** — classe Sistema: `token_hash` text PK (HMAC); `authorization_id` FK cascata; `kind` enum `mcp_token_kind` (`ACCESS`, `REFRESH`); `family_id` uuid (cadeia de renovação); `expires_at`; `used_at` nulo (renovação usada); `created_at`. Índices (`authorization_id`), (`expires_at`).
- **RLS:** `ENABLE` + `FORCE` em `mcp_authorizations` com política por `app.agency_id`. As três tabelas de Sistema seguem o padrão de `refresh_tokens` (sem RLS, acessadas só pelo módulo `mcp-auth`, na lista justificada do `rls-coverage`). `crm_system` sem acesso às quatro (`REVOKE`).
- **Auditoria:** ações `mcp.authorized`, `mcp.revoked`, `mcp.token_reuse_detected`; as ações de post ganham `data.via = 'mcp'` e `data.mcpAuthorizationId`.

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
| `GET /api/v1/me/mcp-authorizations`, `DELETE /api/v1/me/mcp-authorizations/:id` | Apps conectados da própria pessoa |

- **Lista permitida de `redirect_uri`** (`MCP_ALLOWED_REDIRECTS` no shared, conferida na tarefa 1 com a documentação atual do Claude): `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`, e `http://localhost:*` / `http://127.0.0.1:*` com qualquer caminho.
- **Token de acesso:** opaco, 32 bytes aleatórios em base64url, prefixo `crm_mcp_`, validade 1 h; o resource server busca pelo HMAC, confere autorização não revogada, usuário ativo e `resource` = `https://<app>/api/mcp`. `last_used_at` atualizado no máximo uma vez por minuto.
- **Edge (Caddy):** nova regra `handle /.well-known/oauth-*` → `crm-api:3000`; o resto já passa por `/api/*`.

### 3.4 Ferramentas MCP
Nomes em português (a equipe lê o que o Claude chama). Todas exigem `subconta_id` (uuid), menos `listar_subcontas`. Descrições das ferramentas em pt-BR, orientando o Claude (ex.: "use o id da sub-conta das instruções do projeto"). Anotações MCP: leitura com `readOnlyHint`; `apagar_post` com `destructiveHint`.

| Ferramenta | Permissão | Service | Notas |
| --- | --- | --- | --- |
| `listar_subcontas` | — | `LocationsService.listAccessible` | |
| `listar_contas` | `SOCIAL_ACCOUNTS_VIEW` | `SocialAccountsService.list` | `pode_receber_posts` |
| `listar_midia` | `MEDIA_VIEW` | `AssetsService.list` | `busca`, `tipo`, `cursor`; só `READY` |
| `listar_categorias_e_tags` | `POSTS_VIEW` | `LabelsService` | |
| `ver_calendario` | `POSTS_VIEW` | `PostsService.calendar` | `de`, `ate` (datas locais, ≤ 62 dias) |
| `melhores_horarios` | `METRICS_VIEW` | `BestTimesService` | mesmo contrato do LOP-01 |
| `regras_das_redes` | `SOCIAL_ACCOUNTS_VIEW` | shared (limites de validação) | só redes conectadas |
| `criar_post` | `POSTS_EDIT` (+ `POSTS_PUBLISH` para `agendar`) | `PostsService.create` + `ScheduleService.schedule` | numa transação por post |
| `criar_posts_em_lote` | idem | idem, por item | 1 a 31 itens |
| `editar_post` | `POSTS_EDIT` (+ `POSTS_PUBLISH` se agendado) | `PostsService.update` | exige `versao` |
| `apagar_post` | `POSTS_EDIT` (+ `POSTS_PUBLISH` se agendado) | `PostsService.delete` | rascunho ou agendado |

- **Argumentos do post** (`McpPostInput`, zod `strict()` no shared): `contas[]` (id e formato), `legenda`, `ajustes[]` (por conta: legenda, primeiro comentário), `primeiro_comentario`, `midia_ids[]` (0 a 10, ordem), `categoria_id`, `tags[]` (nomes; criadas se não existirem, como no composer, até 10), `data` (`AAAA-MM-DD`), `hora` (`HH:MM`, fuso da sub-conta), `modo` (`rascunho` | `agendar`). O shared converte para o `PostCreateBody`/`ScheduleInput` que já existem.
- **Respostas:** JSON curto com ids, status e o link do post no CRM (`https://<app>/l/<sub-conta>/posts/<id>`), para o Claude mostrar à pessoa. Erros de ferramenta: `isError: true` com `{ codigo, mensagem, campo, indice? }`, usando os códigos e as mensagens pt-BR já existentes.
- **Limites:** `mcp_tools` (60 chamadas por minuto por autorização), `mcp_token` (30/min por IP), `mcp_register` (10/h por IP), `mcp_authorize` (30/min por IP). Em `/api/mcp`, o 429 volta como resposta HTTP com `Retry-After` (o cliente MCP reenvia).

### 3.5 Servidor
- **`modules/mcp-auth`:** metadados, registro, authorize, consentimento, token, revogação, apps conectados, limpeza diária (códigos vencidos, tokens vencidos há mais de 1 dia, clientes órfãos com mais de 7 dias), invalidação ao desativar usuário (`UsersService.deactivate` revoga as autorizações).
- **`modules/mcp`:** controller `POST /api/mcp` (rota `@Public()` do JWT, com guard próprio `McpTokenGuard` que põe `userId`, `agencyId` e `authorizationId` no CLS), servidor do SDK em modo sem estado, registro das ferramentas, `McpTenant.enter` (mesma conferência do `LocationGuard` + papel efetivo + intersecção com MCP-05.2), mapeamento de erros de domínio para erro de ferramenta, log enxuto (MCP-05.5).
- **Auditoria "via Claude":** o `AuditService` lê `mcpAuthorizationId` do CLS e acrescenta `via: 'mcp'` nos registros de post; a tela de auditoria mostra "via Claude".

### 3.6 Web
- **`/mcp/autorizar`** (rota fora de `/l/:locationId`, exige login; sem sessão, vai ao login e volta): cartão com "**<nome do cliente>** quer acessar o CRM Sociais como **<seu nome>**", a lista do que pode (ver sub-contas, contas, mídia, calendário e melhores horários; criar, editar e apagar rascunhos e agendados) e do que **não** pode (aprovar, publicar na hora, mexer em conexões, usuários e configurações), botões "Autorizar" e "Cancelar". Depois, redireciona para a URL devolvida.
- **Minha conta → "Apps conectados":** tabela (nome, conectado em, último uso) com "Revogar" (confirmação).
- **Configurações da sub-conta → "Claude":** endereço do conector com "Copiar", passo a passo curto ("No Claude: Configurações → Conectores → Adicionar conector personalizado → colar o endereço") e "Copiar instruções" (texto de MCP-04.1, montado no web a partir de `GET` já existentes e das regras do shared).

### 3.7 Testes
- **Shared:** `McpPostInput` → `PostCreateBody`/`ScheduleInput` (fuso, ajustes, tags), lista permitida de `redirect_uri` (portas, caminhos, esquemas recusados), limites.
- **Server (Testcontainers):**
  - OAuth ponta a ponta com um cliente de teste: registro, authorize, consentimento, token, renovação com rotação, reuso revogando tudo, PKCE errado, código reusado ou vencido, `redirect_uri` divergente, revogação, usuário desativado;
  - metadados e 401 com `WWW-Authenticate`;
  - cada ferramenta com sucesso, sem permissão (`FORBIDDEN`), sub-conta de outra agência e sem acesso (mesmo erro), ids de outra sub-conta (MCP-05.4);
  - `criar_post` em rascunho e agendado, com aprovação ligada (fica pendente), horário a menos de 15 min, lote com itens válidos e recusados (MCP-03.4), edição com versão velha, apagar publicado recusado;
  - auditoria com `via: 'mcp'`; logs sem token nem legenda (MCP-05.5);
  - 429 nos quatro limites; MCP-NF1.
- **Web:** tela de consentimento (autorizar, cancelar, sem sessão), apps conectados (revogar), seção "Claude" (copiar instruções com as redes da sub-conta).
- **E2E:** fluxo de consentimento no navegador com um cliente de teste e a chamada `criar_post` pelo cliente MCP do SDK, vendo o post no calendário.

## 4. Tarefas

> Regras do modo entrega: cada tarefa com testes e `graphify update .`, commit `feat(mcp): <resumo> [IDs]`. **Onda 1** num agente; **onda 2** com três agentes em paralelo (OAuth, ferramentas, web); **onda 3** fecha. Os contratos de 3.2 a 3.4 são o acordo entre as tarefas paralelas.

### Onda 1
- [ ] 1. **Contratos no shared + ADR-030**
  - `mcp.ts`: lista permitida de `redirect_uri`, escopo, validades, limites, nomes das ferramentas, `McpPostInput` e conversões, schemas das respostas, códigos de erro e mensagens pt-BR, texto das instruções (função pura).
  - ADR-030: conector MCP com servidor de autorização próprio, sem estado, SDK oficial (ou JSON-RPC mínimo).
  - Conferir na documentação atual do Claude: URLs de callback, registro dinâmico, `resource`, e a compatibilidade do SDK com o zod 4; registrar o resultado no ADR.
  - _Requisitos: MCP-01.2, MCP-03.1, MCP-03.2, MCP-05.2, MCP-05.3_
- [ ] 2. **Schema com RLS**
  - Migration `<timestamp>_mcp`: enum, quatro tabelas, índices, `ENABLE`/`FORCE` e política em `mcp_authorizations`, grants, `REVOKE` do `crm_system`; `data-model.md` no mesmo commit; ajuste de `rls-coverage`.
  - _Requisitos: MCP-01.5, MCP-01.6, MCP-05.1_

### Onda 2 (em paralelo)
- [ ] 3. **Servidor: OAuth e apps conectados**
  - `modules/mcp-auth` (3.3 e 3.5), metadados, rotas, limpeza, revogação ao desativar usuário, auditoria, limites; regra do Caddy de borda.
  - Expõe `McpTokenService.verify(token) → { authorizationId, userId, agencyId } | null` para a tarefa 4.
  - _Requisitos: MCP-01.1–01.7, MCP-05.3, MCP-05.5_
- [ ] 4. **Servidor: ferramentas MCP**
  - `modules/mcp` (3.4 e 3.5), `McpTokenGuard` contra a interface de `McpTokenService` (nos testes, tokens gravados direto no banco), as onze ferramentas, erros, auditoria "via Claude", log enxuto; MCP-NF1.
  - _Requisitos: MCP-02.1–02.7, MCP-03.1–03.8, MCP-05.1–05.5, MCP-NF1_
- [ ] 5. **Web: consentimento, apps conectados e instruções**
  - Tela `/mcp/autorizar`, "Apps conectados" em Minha conta, seção "Claude" em Configurações, "via Claude" na auditoria.
  - _Requisitos: MCP-01.3, MCP-01.7, MCP-04.1_

### Onda 3
- [ ] 6. **Fechamento**
  - Verificação completa (`verificador`), revisão de código do servidor (foco em OAuth e isolamento), E2E do consentimento + `criar_post`, deploy, e conferência real: adicionar o conector no claude.ai e no Claude Code, num projeto com as instruções da sub-conta de teste, criar 3 posts (rascunho, agendado, lote) e conferir no calendário (MCP-NF2). Status desta spec e do `README.md`.
  - _Requisitos: MCP-NF2_

## 5. Decisões para aprovação

1. **O Claude não aprova nem publica na hora.** Ele cria rascunhos ou agenda com pelo menos 15 min de antecedência; com aprovação ligada, o post fica pendente até alguém da equipe aprovar no CRM.
2. **Mídia só da biblioteca do CRM.** A equipe sobe as artes em Mídia (como hoje) e o Claude escolhe pelo nome. Enviar arquivo do projeto do Claude ou link de Drive/Canva fica para depois (exige upload por URL com proteção contra SSRF).
3. **Cada pessoa conecta o próprio Claude**, com os mesmos papéis que tem no CRM, e pode revogar em "Minha conta". Não há chave da agência compartilhada.
4. **O conector edita e apaga só rascunhos e agendados**, nunca o que já saiu ou está saindo.
5. **Lote de até 31 posts por chamada** (um mês de um post por dia), cada um validado sozinho.
6. **Pasta ↔ cliente pelas instruções do projeto do Claude**, geradas pelo CRM com o id da sub-conta. O conector exige o id em toda ferramenta, para o Claude nunca "adivinhar" o cliente.
7. **Nomes das ferramentas em português**, para a equipe entender o que o Claude está fazendo nas confirmações.

## Changelog

| Data | Mudança |
| --- | --- |
| 21/12/2026 | Versão inicial em modo entrega, pedida pelo dono antes do piloto (exceção ao plano de entrega mínima). `README.md` e `data-model.md` são atualizados depois da aprovação (o `data-model.md` na tarefa 2). |
