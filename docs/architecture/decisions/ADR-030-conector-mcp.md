# ADR-030 — Conector MCP com servidor de autorização próprio, sem estado, conexão única da agência e SDK oficial

**Status:** Aceito · 21/12/2026 · Spec 14 (aprovada pelo usuário em modo entrega)

## Contexto
A spec 14 põe o CRM dentro do Claude como conector MCP remoto: o Claude lista sub-contas, contas, mídia e calendário, envia mídia e cria posts. Havia quatro perguntas:

1. Quem emite os tokens do conector: um provedor externo (Auth0, Keycloak) ou o próprio CRM.
2. Servidor MCP com sessão (estado em memória por conexão Streamable HTTP) ou sem estado.
3. De quem é a conexão: de cada usuário, por sub-conta, ou da agência.
4. Implementar o protocolo com o SDK oficial `@modelcontextprotocol/sdk` ou à mão.

Conferido na documentação de conectores do Claude (claude.com/docs/connectors/building/authentication, 21/12/2026):
- O claude.ai (web, Desktop, celular, Cowork) usa o retorno `https://claude.ai/api/mcp/auth_callback`. O de `claude.com` não aparece na documentação; fica na lista pela spec, sem custo.
- O Claude Code usa retorno local (RFC 8252) com porta variável e declara `http://localhost/callback` e `http://127.0.0.1/callback`: o servidor precisa casar os dois **sem a porta**.
- Registro do cliente: DCR (RFC 7591) é o padrão; o Claude só usa Client ID Metadata Document (CIMD) se o servidor anunciar `client_id_metadata_document_supported: true` e `none` em `token_endpoint_auth_methods_supported`. Sem o anúncio, cai no DCR.
- PKCE `S256` em todo pedido; `401` com `WWW-Authenticate: Bearer resource_metadata="…"` é obrigatório para iniciar o login (o Claude ignora o cabeçalho num `200`); o `resource` dos metadados precisa ser igual ao endereço digitado; só o primeiro item de `authorization_servers` vale.
- O `/token` recebe `application/x-www-form-urlencoded` (o registro é JSON); renovação inválida responde `invalid_grant`; o Claude renova até 5 min antes de vencer e espera 10 s (30 s na renovação).
- O Claude acrescenta `offline_access` ao escopo só se ele estiver em `scopes_supported`.

Compatibilidade do SDK (`npm view @modelcontextprotocol/sdk`, 21/12/2026): versão **1.32.3**, licença MIT, `peerDependencies` `zod: ^3.25 || ^4.0` (não opcional) e `@cfworker/json-schema` (opcional), `engines` Node ≥ 18, exporta ESM e CJS (`./server`, `./*`). O projeto usa zod **4.6.7** e Node 24: **compatível**. Dependências diretas do SDK: `express` 5 (o projeto já usa 5.3.0), `hono` e `@hono/node-server`, `ajv`, `jose`, `cors`, `express-rate-limit`, `eventsource`, `pkce-challenge`, `zod-to-json-schema`, entre outras (≈ 4,5 MB descompactado).

## Decisão
- **Servidor de autorização próprio** em `/api/mcp-oauth/*` (módulo `mcp-auth`), com metadados RFC 9728 e RFC 8414, DCR (RFC 7591), `authorize` com consentimento no web, `token` com PKCE e rotação, e revogação (RFC 7009). O CRM já tem login, 2 etapas e sessão; um provedor externo traria outra conta para cada pessoa, outro serviço na VPS e a sincronização de papéis.
  - Tokens opacos (`crm_mcp_` / `crm_mcpr_` + 32 bytes aleatórios em base64url), guardados só como HMAC, como os `refresh_tokens` (MCP-01.6). Acesso 1 h, renovação 30 dias com rotação e detecção de reuso que revoga a autorização (MCP-01.5).
  - Lista permitida de `redirect_uri` no shared (`MCP_ALLOWED_REDIRECTS`, `isAllowedMcpRedirectUri`): os dois callbacks hospedados exatos e `http://localhost`/`http://127.0.0.1` com qualquer porta e caminho; recusa userinfo, fragmento, outros esquemas e formas não canônicas. Entre o registro e o `authorize`, o retorno local casa sem a porta (`mcpRedirectUriMatches`); entre o `authorize` e o `token`, a comparação é exata.
  - **Sem CIMD nesta entrega:** o servidor não anuncia `client_id_metadata_document_supported`, e o Claude Code e o claude.ai usam o DCR. CIMD fica para quando houver listagem no diretório.
  - `scopes_supported: ['crm']`, sem `offline_access`: o token de renovação sai sempre.
- **Modo sem estado:** cada `POST /api/mcp` é um pedido JSON-RPC independente (o transporte Streamable HTTP do SDK com `sessionIdGenerator: undefined` e um servidor por pedido). `GET` e `DELETE` respondem 405. Nada fica em memória, e a `api` pode ter duas réplicas.
- **Conexão única da agência:** só OWNER e ADMIN autorizam (MCP-01.3). A autorização (`mcp_authorizations`, classe Agência) guarda quem autorizou; cada ferramenta roda como essa pessoa, que já tem acesso a todas as sub-contas ativas, com a permissão cortada por `MCP_PERMISSIONS` (MCP-05.2). Desativar ou rebaixar quem autorizou derruba a conexão (MCP-01.6). Clientes e tokens são classe Sistema, como `refresh_tokens`, porque existem antes da autorização (registro) ou são buscados pelo HMAC sem tenant (verificação do token).
- **SDK oficial `@modelcontextprotocol/sdk` 1.32.3** (dependência nova da `api`, versão fixada como no ADR-012), só para o protocolo: `McpServer`, `StreamableHTTPServerTransport` e o registro das ferramentas com os schemas zod do shared. O SDK não cuida do OAuth (os auxiliares de autorização dele, em Express, não são usados): o `mcp-auth` é nosso, em NestJS, com os guards, limites e auditoria do projeto. Instalação na tarefa 4.
  - **Plano B, se o SDK falhar na tarefa 4** (ex.: conflito de tipos do zod 4 ou do Express com o Nest): o servidor implementa à mão o mínimo do JSON-RPC (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`), com os schemas expostos por `z.toJSONSchema` do zod 4, sem dependência. A tarefa 4 registra a troca neste ADR.

## Consequências
- Tudo do conector passa pelos mesmos services, RLS e auditoria da tela; a camada MCP só traduz argumentos e erros (seção 3.1 da spec).
- O DCR abre um cliente novo a cada conexão do zero: a limpeza diária apaga clientes sem autorização com mais de 7 dias (seção 3.2), e o registro tem limite próprio (`mcp_register`, 10 por hora por IP).
- Os corpos do OAuth usam `z.object` não estrito (o RFC 7591 manda ignorar metadados desconhecidos e o Claude envia campos a mais); o que não está no schema é descartado e nunca gravado. É a única exceção ao `strictObject` do ADR-004, e as ferramentas seguem estritas.
- O SDK traz dependências que o projeto não usa (Hono, `express-rate-limit`, `ajv`): aumentam a imagem, não o código executado. Sobe de versão só com teste do conector no claude.ai e no Claude Code (MCP-NF2).
- O protocolo MCP é aberto, mas só o Claude é testado (fora de escopo na spec). Outros clientes com retorno fora da lista são recusados no registro.
