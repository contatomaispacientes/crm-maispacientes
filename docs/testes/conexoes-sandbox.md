# Conexões — conferências manuais com as redes (spec 01)

Feitas só com apps de teste e contas da própria agência, nunca com contas de clientes (CON-NF2).

## Tarefa 5 — Instagram sem Página (Unified Login, ADR-019)

**Estado: pendente.** O app da Meta ainda não existe (`docs/integrations/revisoes-plataformas.md`).

Pré-requisitos: app do tipo Business no portfólio da agência, com as duas configurações do Login do Facebook para Empresas (`META_FACEBOOK_CONFIG_ID` e `META_INSTAGRAM_CONFIG_ID`, esta "Instagram Login Compatible" e sem expiração). O Unified Login não aceita usuários de teste: usar uma conta profissional do Instagram de um portfólio que a agência controla, com quem tem papel no app.

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | `id` de `/me/assigned_instagram_accounts` × `instagram_business_account.id` da mesma conta pelo Login do Facebook | Iguais (CON-02.5) | | |
| 2 | `debug_token` no token do Unified Login | `is_valid`, `user_id` e `scopes` com `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` | | |
| 3 | `expires_at` e `data_access_expires_at` do mesmo `debug_token` | `expires_at` 0 (sem expiração); anotar se vier janela de acesso a dados | | |
| 4 | Campos `name` e `profile_picture_url` em `/me/assigned_instagram_accounts` | Presentes | | |
| 5 | Consentimento do Facebook com `config_id` (configuração de token de usuário) e `/me/accounts` com o token longo | Lista as Páginas com `tasks` e Instagram vinculado | | |

Se algum resultado divergir, parar e atualizar o design antes de seguir (tarefas 5 e 18). Trocar as fixtures de `apps/server/test/fixtures/social/meta-instagram/` pelas respostas reais, sem tokens nem ids de clientes.

## Tarefa 19 — TikTok (Login Kit para Web)

**Estado: pendente.** O app do TikTok ainda não existe (`docs/integrations/revisoes-plataformas.md`).

Pré-requisitos: app no TikTok for Developers com Login Kit (Web) e os produtos de publicação e de métricas no modo sandbox, `redirect_uri` = `APP_URL/api/v1/oauth/tiktok/callback` (em dev, a URL do túnel), conta de teste adicionada como usuário do sandbox, `TIKTOK_CLIENT_KEY` e `TIKTOK_CLIENT_SECRET` em `infra/app.env`.

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Conectar a conta de teste pelo menu "Conectar rede" | Volta à seleção com um perfil; confirmar cria a conta `ACTIVE` com "vence em N dias" (prazo do refresh) | | |
| 2 | Conferir o retorno real do callback | Parâmetros (`code`, `scopes`, `state`) aceitos pelo `OAuthCallbackQuerySchema`; gravar o que divergir em `test/fixtures/social/tiktok/` | | |
| 3 | Troca do código **sem PKCE** | Token obtido; se o TikTok exigir `code_verifier` no app Web, voltar o adapter a `usesPkce = true` e conferir o formato do desafio (base64url ou hex) | | |
| 4 | Negar uma permissão na tela do TikTok | Retorno com "Permissões que faltaram" (CON-01.6), nada gravado | | |
| 5 | Forçar a renovação (`access_expires_at` no passado no banco de dev) e rodar o `token-refresh` | Acesso e refresh novos gravados; o refresh antigo deixa de valer | | |
| 6 | Remover o app nas configurações do TikTok e rodar a verificação diária | Conta `NEEDS_REAUTH` (`TOKEN_REVOKED`), banner e e-mail | | |
| 7 | Desconectar | Revogação feita (`platformRevoke: 'DONE'` na auditoria); o app some dos apps conectados do TikTok | | |
