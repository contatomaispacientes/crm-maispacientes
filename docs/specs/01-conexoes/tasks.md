# 01 — Conexões com redes sociais · Tarefas

> Status: **Aprovado** (tarefa 5 reescrita em 08/12/2026) · Regras: uma tarefa por vez, na ordem; cada tarefa termina com testes passando, `graphify update .` e commit. Marque `[x]` ao concluir.
> As tarefas 1 a 17 rodam sem rede externa (adapter falso e respostas gravadas), **menos a conferência da tarefa 5**, que precisa do app de teste da Meta. A 18 fecha o M2 (Instagram e Facebook); a 19 e a 20 completam TikTok e YouTube em sandbox.

## Base

- [x] 1. Adicionar contratos de conexões ao `shared`
  - `social.ts` (enums, `PROVIDER_PLATFORMS`, `PROVIDER_SLUG`, `REQUIRED_SCOPES`, rótulos de motivo, `NO_ELIGIBLE_HINTS`, `OAUTH_ERROR_MESSAGES`, `daysLeft`, `INVITE_VALIDITY`) e `schemas/connections.ts`; permissões `SOCIAL_ACCOUNTS_VIEW` e `SOCIAL_ACCOUNTS_MANAGE`; limites `oauth` e `connect_invite` em `rate-limits.ts`, ligados ao throttler do server (chaves do design, fail closed com Redis fora).
  - Testes: schemas rejeitam chave desconhecida, ids repetidos e token de convite fora do formato; validade 1–30 com padrão 7; `daysLeft`; `can()` nas células novas; `REQUIRED_SCOPES` de cada provedor cobre publicação e métricas; os dois limites estouram no valor certo e respondem 503 com Redis parado.
  - _Requisitos: CON-01.1, CON-04.2, CON-04.5, CON-09.6, CON-09.7, CON-NF3_

- [x] 2. Criar as tabelas de conexões com RLS
  - `schema.prisma` e migration `<timestamp>_conexoes` com os sete enums e as cinco tabelas de `data-model.md`: `ENABLE` + `FORCE`, políticas por classe, índices (inclusive os parciais), CHECK de ator do grant, FKs compostas, grants de `crm_app` e leitura por coluna para `crm_system`.
  - Testes: `rls-coverage` cobre as tabelas novas; contexto A não lê nem insere em B; `social_account_claims` visível na agência inteira e invisível sem contexto; claim duplicada na agência viola a PK; `crm_system` não lê colunas de token.
  - _Requisitos: CON-03.1, CON-11.4_

## Integração com as redes

- [x] 3. Criar o contrato dos adapters, o adapter falso e o suporte de infraestrutura
  - `integrations/social/social-provider.ts` (contrato e erros classificados: autorização com motivo, temporário), `http.ts` (timeout, `appsecret_proof`, sem logar URL, corpo ou cabeçalho), `fake.provider.ts` (só `NODE_ENV=test`), registro por provedor; variáveis de ambiente opcionais validadas em par (`infra/app.env.example`, `.env.example`); `StorageAdapter.put` e `copy`; `redact` do pino com `*.accessToken`, `*.refreshToken`, `*.state`; trava nos testes que falha em `fetch` real para as redes.
  - Testes: par incompleto falha no boot e lista só o nome; sem credenciais o provedor fica não configurado; adapter falso não carrega fora de teste; `http.ts` não loga `code` nem `access_token` e converte timeout, 5xx e rate limit em erro temporário; `put`/`copy` no RustFS.
  - _Requisitos: CON-NF2, CON-NF1, CON-11.5_

- [x] 4. Implementar o adapter do Login do Facebook
  - `meta-facebook.provider.ts`: URL de consentimento, troca do código e token longo, `debug_token` (escopos e `data_access_expires_at`), `/me/accounts` com Instagram vinculado, elegibilidade por `CREATE_CONTENT`, verificação de saúde, mapa de erro → motivo.
  - Testes de contrato com respostas gravadas em `test/fixtures/social/meta-facebook/`: Página e Instagram como itens separados; Página sem `CREATE_CONTENT` vira `NOT_SUPPORTED`; escopos concedidos lidos; subcódigos 460, 458, 463 e códigos 10/200 mapeados; sem renovação; `reauth_at` correto.
  - _Requisitos: CON-01.1, CON-02.1, CON-02.3, CON-05.3, CON-NF2_

- [x] 5. Implementar o adapter do Instagram sem Página (Unified Login) — conferência manual pendente até o app da Meta existir (`docs/testes/conexoes-sandbox.md`)
  - `meta-graph.ts` com o que os dois provedores da Meta dividem (`debug_token`, erro → motivo, chamada com `appsecret_proof`), tirado do `meta-facebook.provider.ts`; `meta-instagram.provider.ts`: consentimento com `config_id`, troca do código sem token longo, `debug_token` (escopos, `user_id`, validade), `/me/assigned_instagram_accounts` paginado, saúde e mapa de erro. O adapter do Facebook passa a mandar `config_id` em vez de `scope`. `REQUIRED_SCOPES.META_INSTAGRAM` com os escopos novos; `env.ts`, `infra/app.env.example` e registro: saem `INSTAGRAM_APP_*`, entram `META_FACEBOOK_CONFIG_ID` e `META_INSTAGRAM_CONFIG_ID`.
  - Antes de fechar (manual, registrar em `docs/testes/conexoes-sandbox.md`, com uma conta profissional real do portfólio da agência, porque o Unified Login não aceita usuários de teste): o `id` de `/me/assigned_instagram_accounts` é igual ao `instagram_business_account.id` do caminho pelo Facebook; o `debug_token` funciona no token de usuário de sistema e devolve os escopos; a configuração gera token sem expiração. Se algo divergir, parar e atualizar o design.
  - Testes de contrato com respostas em `test/fixtures/social/meta-instagram/`: consentimento com `config_id` e sem `scope` (nos dois provedores da Meta); escopos concedidos lidos; cada conta vira `INSTAGRAM_BUSINESS` elegível; paginação; lista vazia; `reauth_at` pelo menor prazo ou nulo; sem renovação nem revogação; mapa de erro igual ao do Facebook; par incompleto e `CONFIG_ID` sem o app falham no boot.
  - _Requisitos: CON-01.1, CON-02.1, CON-02.2, CON-02.4, CON-02.5, CON-05.1, CON-05.3, CON-NF2_

## Serviço e API

- [x] 6. Implementar o início do fluxo e o callback OAuth
  - `oauth-flow.service.ts`: `state` (HMAC, fluxo no Redis por 15 min, `GETDEL`), PKCE, `POST .../social-oauth/start`, `GET .../social-providers`, `GET /oauth/:provider/callback` (modo `connect`): escopos, candidatos, fotos no storage, grant `PENDING` cifrado, redirecionamento com cada código de erro, log `oauth_callback_own_ms`. Callback na lista `@Public()`; rotas de sub-conta na suíte de isolamento.
  - Testes: assinatura adulterada, `state` ausente, vencido e reusado não trocam o código; `OAUTH_DENIED`, `OAUTH_SCOPES_MISSING` com `faltam`, `NO_ELIGIBLE_ACCOUNTS`, `PLATFORM_UNAVAILABLE` sem grant nem fotos sobrando; `PROVIDER_NOT_CONFIGURED`; `social-providers` marca o que tem credenciais, sem devolvê-las; nenhuma conta criada no callback; tokens cifrados no banco; EDITOR recebe 403; p95 ≤ 3 s em 200 execuções com o adapter falso.
  - _Requisitos: CON-01.1, CON-01.2, CON-01.5, CON-01.6, CON-01.7, CON-01.9, CON-02.2, CON-11.1, CON-11.2, CON-NF4_

- [x] 7. Implementar a seleção e a confirmação das contas
  - `selection.service.ts`: `candidates`, `confirm`, `DELETE` do grant (Regra 3 e disponibilidade); claims, reaproveitamento de registro, fusão de grants, cópia das fotos com job `avatar` (cria a fila `social-auth` e o processor no worker); auditoria `connected`/`reconnected`. Casos de isolamento.
  - Testes: contas `ACTIVE` criadas; `OAUTH_GRANT_EXPIRED` com relógio falso; grant de outro usuário → 404; id fora dos candidatos → 400; `ACCOUNT_TYPE_NOT_SUPPORTED`; conta de outra sub-conta → 409, com o nome só para quem tem acesso; dois confirms concorrentes → um 409; Instagram pelos dois caminhos = um registro; `DISCONNECTED` reaproveitada na mesma sub-conta e livre para outra; auditoria sem token.
  - _Requisitos: CON-01.2, CON-01.3, CON-01.4, CON-01.8, CON-02.3, CON-02.4, CON-02.5, CON-03.1, CON-03.2, CON-03.3, CON-03.4, CON-04.4, CON-07.3, CON-11.3, CON-11.4, CON-13.1_

- [x] 8. Implementar a lista de contas e o estado das integrações
  - `accounts.service.ts`: `GET social-accounts` (ordem do design, `validity`, `needsAttention`, `avatarUrl`, quem conectou) e `GET integration-status` sem cache. Casos de isolamento.
  - Testes: três status na lista; `auto` quando `reauth_at` é nulo e dias quando não é; `validity` nula em `DISCONNECTED`; `actionRequired` com `NEEDS_REAUTH` e ≤ 7 dias; mudança de status aparece no pedido seguinte; VIEWER lê; resposta sem nenhum campo de token.
  - _Requisitos: CON-04.1, CON-04.2, CON-04.3, CON-04.4, CON-04.6, CON-12.1, CON-12.2, CON-11.4, CON-11.5_

- [x] 9. Implementar a reconexão e a desconexão
  - `POST .../reconnect` e modo `reconnect` do callback; `disconnect-preview` com `ScheduledPostsCounter` (padrão 0); `disconnect` (Regra 8), revogação só quando o provedor permite, auditoria com `platformRevoke`. Casos de isolamento.
  - Testes: mesma conta → `ACTIVE` no mesmo registro e `notice_cycle` +1; outro login → `RECONNECT_ACCOUNT_MISMATCH` sem mudança; desconectar apaga tokens e claim, mantém o registro e apaga o grant só no último vínculo; falha de revogação não impede; desconectar duas vezes é idempotente; contagem do preview vem da interface.
  - _Requisitos: CON-07.1, CON-07.2, CON-07.3, CON-08.1, CON-08.2, CON-08.3, CON-08.4, CON-08.5, CON-11.4, CON-13.1_

- [x] 10. Implementar o token para uso, a renovação, o `NEEDS_REAUTH` e o aviso de reconexão
  - `grant-tokens.service.ts` (`getCredentials`, janelas por provedor, trava no Redis); job `token-refresh`; transição para `NEEDS_REAUTH` (Regra 6) com auditoria de sistema; `social_account_notices` (Regra 7); `RecipientsService` no módulo `users`; job `mail/connection-notice`.
  - Testes: conta não `ACTIVE` → `AccountNotUsableError`; janela de cada provedor; duas renovações concorrentes não perdem o refresh novo; erro temporário mantém o status e o job tenta de novo; erro de autorização marca todas as contas do grant uma vez; um e-mail com motivo e link para MANAGERs e OWNER/ADMIN ativos, mesmo com dois workers; token ausente do payload e do log.
  - _Requisitos: CON-05.1, CON-05.2, CON-05.3, CON-05.4, CON-06.3, CON-06.4, CON-13.1, CON-NF5_

- [x] 11. Implementar as varreduras do scheduler, a saúde diária e os avisos de vencimento
  - `modules/scheduling/connections-sweeps.ts` (a cada 10 min e diária às 05:00 de São Paulo); jobs `account-health`, `mark-expired`, `expiry-notice`, `pending-grant-cleanup`.
  - Testes: cada varredura enfileira só o que deve, uma vez por marca, com `locationId`; saúde atualiza nome, foto, `reauth_at` e `last_checked_at`; escopo removido e conta ausente → `NEEDS_REAUTH`; erro temporário não muda nada; `reauth_at` no passado → `TOKEN_EXPIRED`; avisos de 7 e 1 dia uma vez, inclusive após reinício; com ≤ 1 dia só o de 1 dia; rearme depois de voltar a `ACTIVE`; grant pendente vencido apagado com as fotos.
  - _Requisitos: CON-01.8, CON-05.1, CON-05.3, CON-05.5, CON-06.2, CON-06.4, CON-06.5, CON-NF5, CON-NF6_

- [x] 12. Implementar os convites da sub-conta
  - `connect-invites.service.ts` (parte autenticada): criar com token autocontido e hash do segredo, listar paginado com estado e `accountsConnected`, revogar; auditoria. Casos de isolamento.
  - Testes: link completo só na criação e só o hash no banco; validade fora de 1–30 → `VALIDATION_ERROR`; estados `ACTIVE`, `EXPIRED`, `REVOKED`; revogar é idempotente; EDITOR → 403; auditoria sem o token.
  - _Requisitos: CON-09.1, CON-09.2, CON-09.3, CON-09.4, CON-09.6, CON-09.7, CON-11.4, CON-13.1, CON-13.2_

- [x] 13. Implementar as rotas públicas do convite
  - `inspect` (com `providers` configurados para as redes do convite), `oauth/start`, `grants/:grantId/candidates` e `confirm` com o contexto aberto pelos ids do token; ator convite no fluxo e na seleção; auditoria `connect_invite.used`; job `mail/invite-accounts-connected`; rotas na lista `@Public()`.
  - Testes: inexistente, vencido, revogado, arquivada e ids trocados → mesmo `INVITE_INVALID`; revogado no meio do fluxo não grava; `PLATFORM_NOT_IN_INVITE`; `providers` sem os não configurados nem os de redes fora do convite; vários usos; candidatos sem nome de outra sub-conta; grant de outro convite → 404; um e-mail por confirmação ao criador, aos MANAGERs se inativo, aos OWNER/ADMIN se não houver; `connect_invite` por IP; varredura de segurança do fluxo inteiro (token, `code`, `state` e token do convite ausentes de logs, auditoria e respostas).
  - _Requisitos: CON-09.5, CON-10.1, CON-10.2, CON-10.3, CON-10.4, CON-10.5, CON-10.6, CON-10.7, CON-03.2, CON-11.1, CON-11.3, CON-11.5, CON-13.1, CON-13.2, CON-NF1, CON-NF3_

## Web

- [x] 14. Criar a tela de contas, o menu "Conectar rede" e o banner
  - Definir o visual com `impeccable`. `features/connections/`: `/l/:locationId/contas`, item "Contas" no menu, cartões, selos com ícone e texto, validade, destaque, menu de conexão (`start` → `sessionStorage` → `location.assign`), banner no `AppLayout` com consulta a cada 60 s.
  - "Em breve" vem de `GET social-providers`.
  - Testes de componente: três status; "renovação automática" e dias; destaque ≤ 7 dias; ações só para MANAGER; provedor não configurado desabilitado; banner aparece, linka e some; estados vazio, carregando e erro; `axe` e teclado.
  - _Requisitos: CON-01.1, CON-02.2, CON-04.1, CON-04.2, CON-04.3, CON-04.4, CON-04.5, CON-04.6, CON-06.1, CON-06.5, CON-12.1, CON-12.2, CON-NF7_

- [x] 15. Criar o retorno do OAuth, a seleção, a reconexão e a desconexão
  - `/conexao/retorno` e `/l/:locationId/contas/selecionar/:grantId` (grupos, motivos, contador, cancelar, tratamento de 409 e 410); ações "Reconectar" e "Desconectar" com `AlertDialog` e a contagem; invalidação das consultas.
  - Testes de componente: cada código de retorno com a mensagem pt-BR; sem dado de retorno vai para `/`; itens desabilitados com motivo; 409 desmarca e explica; 410 volta à lista; confirmação de desconexão com a contagem e a explicação sobre remover o app na rede; `axe`.
  - _Requisitos: CON-01.2, CON-01.3, CON-01.4, CON-01.5, CON-01.6, CON-01.7, CON-01.8, CON-01.9, CON-02.3, CON-02.4, CON-03.2, CON-03.3, CON-07.1, CON-07.2, CON-08.1, CON-08.2, CON-NF7_

- [x] 16. Criar a aba de convites
  - Tabela, "Novo convite" (redes e dias), link mostrado uma vez com copiar, revogar com confirmação.
  - Testes de componente: padrão 7 e limites 1–30; ao menos uma rede; link some ao fechar; estados com texto; aba invisível sem `SOCIAL_ACCOUNTS_MANAGE`; `axe`.
  - _Requisitos: CON-09.1, CON-09.2, CON-09.3, CON-09.4, CON-09.6, CON-09.7, CON-NF7_

- [x] 17. Criar a página pública do convite
  - `/conectar`, `/conectar/selecionar/:grantId`, `/conectar/concluido` e o retorno do tipo convite; token do fragmento para o `sessionStorage` e `history.replaceState`; layout sem menu, utilizável a 375 px; um botão por provedor de `PublicInvite.providers`.
  - Testes de componente: só agência, cliente, redes e capacidades; token nunca na URL de requisição nem na query; link inválido com a mensagem única; rede sem provedor aparece como "em breve"; confirmação lista as contas; nenhuma ação de desconectar; `axe` e teclado.
  - _Requisitos: CON-10.1, CON-10.2, CON-10.3, CON-10.4, CON-10.6, CON-NF7_

## Fechamento por rede

- [ ] 18. Validar Instagram e Facebook em sandbox e levar à produção (marco M2)
  - Apps de teste da Meta com os `redirect_uri` (dev por túnel cloudflared), segredos em `infra/app.env`, `docs/deploy.md` atualizado; parâmetros reais do retorno conferidos no `OAuthCallbackQuerySchema` e gravados nas fixtures; reconferir os escopos para a revisão da plataforma.
  - Testes (manual, em `docs/testes/conexoes-sandbox.md`, só contas de teste): conectar Página e Instagram; Instagram pelos dois caminhos = um registro; convite de ponta a ponta no celular; remover o app na rede e ver `NEEDS_REAUTH`, banner e e-mail; reconectar; desconectar.
  - _Requisitos: CON-01.1, CON-02.1, CON-02.2, CON-02.3, CON-02.5, CON-05.3, CON-05.5, CON-06.1, CON-07.1, CON-08.2, CON-10.2, CON-NF2_

- [x] 19. Implementar o TikTok e validar em sandbox — conferência manual pendente até o app do TikTok existir (`docs/testes/conexoes-sandbox.md`)
  - `tiktok.provider.ts` (Login Kit v2 para Web, sem PKCE pela documentação — Changelog do design de 09/12/2026, perfil, renovação com refresh rotativo, `refresh_expires_in` lido da resposta, revogação, mapa de erro); credenciais e registro no ambiente.
  - Testes de contrato: sem PKCE no app Web; um `TIKTOK_PROFILE`; escopos parciais; refresh novo gravado; revogação ao desconectar o perfil; mapa de erro. Manual: conectar, renovar e desconectar a conta de teste.
  - _Requisitos: CON-01.1, CON-01.6, CON-02.1, CON-04.1, CON-05.1, CON-05.3, CON-08.2, CON-08.4, CON-NF2, CON-NF5_

- [x] 20. Implementar o YouTube e validar em sandbox — conferência manual pendente até o projeto do Google existir (`docs/testes/conexoes-sandbox.md`)
  - `google-youtube.provider.ts` (OAuth com PKCE, `access_type=offline`, canais, renovação no uso, `invalid_grant`, sem revogar); credenciais e registro no ambiente; registrar que em "Testing" o refresh vence em 7 dias.
  - Testes de contrato: um item por canal; sem canal → `NO_ELIGIBLE_ACCOUNTS` com a dica; "renovação automática"; desconectar não revoga; mapa de erro. Manual: conectar o canal de teste e forçar a renovação.
  - _Requisitos: CON-01.1, CON-01.7, CON-02.1, CON-04.2, CON-05.1, CON-05.3, CON-08.2, CON-NF2_
