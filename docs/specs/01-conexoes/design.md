# 01 — Conexões com redes sociais · Design

> Status: **Aprovado** · 08/12/2026 · Implementa: `CON-01` … `CON-13`, `CON-NF1` … `CON-NF7` · Depende de: design da spec 00 · ADRs novos: [ADR-017](../../architecture/decisions/ADR-017-conexoes-oauth.md), [ADR-019](../../architecture/decisions/ADR-019-instagram-unified-login.md)

## Visão geral

```
apps/server/src/
├── integrations/social/                                   (CON-NF2)
│   ├── social-provider.ts          contrato comum + erros classificados
│   ├── meta-facebook.provider.ts   Login do Facebook → Páginas e Instagram vinculado
│   ├── meta-instagram.provider.ts  Unified Login (Instagram sem Página) → contas profissionais do portfólio
│   ├── meta-graph.ts               partes comuns da Meta: debug_token, erro → motivo, chamada com appsecret_proof
│   ├── tiktok.provider.ts          Login Kit v2 para Web (sem PKCE)
│   ├── google-youtube.provider.ts  OAuth do Google → canais
│   ├── http.ts                     fetch com timeout, appsecret_proof (Meta), sem logar corpo
│   └── fake.provider.ts            adapter falso, configurável por teste (só NODE_ENV=test)
├── modules/connections/
│   ├── oauth-flow.service.ts       start · callback · state · PKCE                (CON-01, 07, 10, 11)
│   ├── selection.service.ts        candidatos · confirmação · unicidade            (CON-01, 02, 03, 07)
│   ├── accounts.service.ts         lista · desconectar · integration-status       (CON-04, 08, 12)
│   ├── grant-tokens.service.ts     token válido para uso; renovação com trava     (CON-05.1, 05.4)
│   ├── health.service.ts           saúde diária, NEEDS_REAUTH, avisos             (CON-05, 06)
│   ├── connect-invites.service.ts  convites (privado) e página pública             (CON-09, 10)
│   ├── connections.processor.ts    fila `social-auth`
│   └── controllers: accounts, grants, oauth-callback, connect-invites, public-connect-invites
├── modules/scheduling/connections-sweeps.ts   varreduras com o cliente de sistema (CON-05, 06, 01.8)
└── modules/users/recipients.service.ts         destinatários de aviso (users é classe Sistema)

packages/shared/src/
├── social.ts            plataformas, provedores, escopos, rótulos de motivo, regra de validade
└── schemas/connections.ts

apps/web/src/features/connections/   contas, seleção, convites, banner, página pública
```

**Fluxo de conexão (CON-01, CON-11)**: redirecionamento de página inteira, sem popup (ADR-017).

```
web  ── POST /locations/:id/social-oauth/start {provider} ───────────► api
api  ── grava o fluxo no Redis (15 min) · devolve {authorizeUrl} (state assinado + PKCE)
web  ── sessionStorage crm.oauth.return = {kind:'location', locationId} · location.assign(authorizeUrl)
plataforma ── GET /api/v1/oauth/:provider/callback?code&state ─────────► api (público)
api  ── state: assinatura + GETDEL no Redis (uso único) → troca o code → confere escopos
     ── lista contas · copia fotos para o storage · grava social_grants PENDING (candidatos cifrados)
     ── 302 → /conexao/retorno?grant=<id>            (erros: /conexao/retorno?erro=<CÓDIGO>)
web  ── /conexao/retorno lê o sessionStorage → /l/:id/contas/selecionar/:grantId
web  ── GET  .../social-grants/:grantId/candidates  → lista com disponibilidade
web  ── POST .../social-grants/:grantId/confirm {externalIds} → contas ACTIVE
```

O mesmo fluxo atende a reconexão (`mode: 'reconnect'`, sem tela de seleção) e o convite (ator = convite, rotas públicas).

## Dados

Mudanças de schema, registradas em `data-model.md` (seção "Tabelas da spec 01") e criadas numa migration `<timestamp>_conexoes` com as políticas RLS:

| Tabela | Classe | Para quê |
| --- | --- | --- |
| `social_grants` | Tenant | Acesso obtido num login OAuth (tokens cifrados); `PENDING` até a seleção (CON-01.2, 01.8) |
| `social_accounts` | Tenant | Conta conectada; um registro por (sub-conta, rede, id externo), reaproveitado (CON-01.3, 07.3) |
| `social_account_claims` | Agência | "Esta conta externa está nesta sub-conta": garante a unicidade na agência (CON-03) |
| `social_connect_invites` | Tenant | Convites ao cliente (CON-09) |
| `social_account_notices` | Tenant | Avisos já enviados, um por conta, marco e ciclo (CON-06.4) |

Enums novos: `SocialPlatform` (`FACEBOOK`, `INSTAGRAM`, `TIKTOK`, `YOUTUBE`), `SocialAuthProvider` (`META_FACEBOOK`, `META_INSTAGRAM`, `TIKTOK`, `GOOGLE`), `SocialAccountType` (`FACEBOOK_PAGE`, `INSTAGRAM_BUSINESS`, `INSTAGRAM_CREATOR`, `TIKTOK_PROFILE`, `YOUTUBE_CHANNEL`), `SocialAccountStatus` (`ACTIVE`, `NEEDS_REAUTH`, `DISCONNECTED`), `SocialGrantStatus` (`PENDING`, `ACTIVE`), `SocialReauthReason` (`TOKEN_REVOKED`, `TOKEN_EXPIRED`, `PASSWORD_CHANGED`, `PERMISSION_REMOVED`, `ACCOUNT_UNAVAILABLE`, `AUTH_ERROR`), `SocialNoticeKind` (`EXPIRY_7D`, `EXPIRY_1D`, `NEEDS_REAUTH`).

Pontos de projeto:
- **Grant ≠ conta** (CON-01.2): o grant guarda o token do usuário; a conta guarda só o token próprio do ativo quando a rede dá um (token da Página no Facebook, usado também pelo Instagram vinculado a ela). TikTok, YouTube e o Instagram sem Página usam o token do grant.
- **Validade exibida** (CON-04.1, 04.2): `social_grants.reauth_at` = quando a pessoa terá de entrar de novo. `null` = "renovação automática". Os prazos operacionais (`access_expires_at`, `refresh_expires_at`) são internos.
- **Unicidade** (CON-03.1): `social_account_claims` tem único `(agency_id, platform, external_id)`, existe enquanto a conta não está `DISCONNECTED` e é visível em toda a agência pelo RLS de agência, sem cliente de sistema. Em `social_accounts`, único `(location_id, platform, external_id)`.
- **Mesma conta do Instagram pelos dois caminhos** (CON-02.5): o id externo é o id da conta profissional do Instagram nos dois provedores (`instagram_business_account.id` no Facebook, `id` de `/me/assigned_instagram_accounts` no Unified Login; os dois na Graph API do Facebook), então cai no mesmo registro; mudam só `auth_provider` e `grant_id`. A tarefa 5 confere essa igualdade com uma conta real antes de fechar.
- **`META_INSTAGRAM` é o Unified Login** (ADR-019): o nome do enum ficou do desenho anterior (Login do Instagram, que a Meta não libera mais para apps novos) e não muda, para não exigir migration. Usa o mesmo app da Meta do Facebook, com outra configuração do Login do Facebook para Empresas.
- **Fotos no storage** (CON-04.4): `locations/{locationId}/social-accounts/{accountId}/avatar`; as dos candidatos ficam em `locations/{locationId}/oauth/{grantId}/{n}` e são apagadas na confirmação ou na limpeza. O `StorageAdapter` ganha `put(key, bytes, mime)` e `copy(from, to)`.
- **Tokens** com `SecretCipher` (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`, com `keyVersion`) (CON-11.5, CON-NF1). Nenhum DTO tem campo de token.

## Escopos, validade e revogação por provedor

Conferido na documentação vigente em 07/12/2026; fecha a pergunta em aberto do requirements. Os escopos ficam em `packages/shared/src/social.ts` (`REQUIRED_SCOPES`); a tarefa de cada rede reconfere antes do envio à revisão da plataforma.

| Provedor | Escopos pedidos (publicar + métricas, CON-01.1) | Tokens e validade | Renovação (CON-05.1) | `reauth_at` mostrado | Revogação ao desconectar (CON-08.2) |
| --- | --- | --- | --- | --- | --- |
| `META_FACEBOOK` (Facebook Login for Business, configuração de **token de usuário**: o consentimento leva `config_id`, não `scope`) | `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `read_insights`, `business_management`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` (definidos na configuração) | Usuário: curto → longo (~60 dias). Página (obtida com o token longo): **sem data de expiração**; cai com senha trocada, permissão removida ou saída da Página. `debug_token` devolve `expires_at` (0 = sem expiração) e `data_access_expires_at` (janela de 90 dias de acesso a dados) | Não há renovação sem a pessoa | `data_access_expires_at` quando vier; senão `null` | **Não revoga**: `DELETE /{user}/permissions` derruba o app para a pessoa inteira, inclusive Páginas de outras sub-contas |
| `META_INSTAGRAM` (Instagram API with **Unified Login**: Facebook Login for Business, configuração "Instagram Login Compatible" de token de **usuário de sistema de integração** do portfólio do cliente; consentimento com `config_id`) | `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` (definidos na configuração; o que a Meta exigir a mais na configuração é pedido, mas não conferido) | Configuração com token **sem expiração** (padrão da Meta). Sem troca curto → longo. O token cai se o cliente remover o app do portfólio ou levar a conta para outro portfólio | Não há renovação sem a pessoa | Menor entre `expires_at` e `data_access_expires_at` do `debug_token`, quando vierem (≠ 0); senão `null` | Sem endpoint documentado: só apaga localmente |
| `TIKTOK` (Login Kit v2 para Web, sem PKCE) | `user.info.basic`, `user.info.stats`, `video.publish`, `video.list` | Acesso curto (`expires_in`, hoje 2 h); refresh com prazo em `refresh_expires_in` (a documentação diverge entre 180 e 365 dias: **ler sempre da resposta**); o refresh pode mudar a cada renovação | Renovar o acesso quando faltar ≤ 1 h; gravar sempre o refresh da última resposta | `refresh_expires_at` | `POST /v2/oauth/revoke/` (o grant é de um perfil só) |
| `GOOGLE` (YouTube) | `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly` (mais `openid`, só para o `sub`); `access_type=offline`, `prompt=consent` | Acesso de 1 h; refresh sem data com o app em produção. **Com o app em "Testing", o refresh vence em 7 dias** (vale para o sandbox) | Renovar no uso quando faltar ≤ 5 min | `null` | **Não revoga**: `oauth2.googleapis.com/revoke` derruba a autorização da conta Google, que pode ter canais em outras sub-contas |

A regra de revogação está no ADR-017: só se revoga quando o token é exclusivo daquela conta.

## Permissões (CON-04.5)

Novas linhas em `packages/shared/permissions.ts`:

| Permissão | OWNER | ADMIN | MANAGER | EDITOR | VIEWER |
| --- | --- | --- | --- | --- | --- |
| `SOCIAL_ACCOUNTS_VIEW` (lista, integration-status, banner) | ✔ | ✔ | ✔ | ✔ | ✔ |
| `SOCIAL_ACCOUNTS_MANAGE` (conectar, reconectar, desconectar, convites) | ✔ | ✔ | ✔ | — | — |

## API

Base `/api/v1`. Rotas de sub-conta passam pelo `LocationGuard` (404 `LOCATION_NOT_FOUND`) e entram na suíte de isolamento (CON-11.4). Rate limit `authenticated` em todas as autenticadas, mais os nomes novos (ver Schemas).

| Método | Rota | Papel · limite | Corpo / query | Resposta | Requisitos |
| --- | --- | --- | --- | --- | --- |
| GET | `/locations/:locationId/social-accounts` | `SOCIAL_ACCOUNTS_VIEW` | — | `SocialAccount[]` (todas, inclusive `DISCONNECTED`; ordem: precisa de ação → ativas → desconectadas) | CON-04.1, 04.2, 04.3, 04.6 |
| GET | `/locations/:locationId/integration-status` | `SOCIAL_ACCOUNTS_VIEW` | — | `IntegrationStatus` | CON-12.1, 12.2, 06.1 |
| GET | `/locations/:locationId/social-providers` | `SOCIAL_ACCOUNTS_MANAGE` | — | `ProviderAvailability[]` (os quatro provedores) | CON-01.1, 02.2 |
| POST | `/locations/:locationId/social-oauth/start` | `SOCIAL_ACCOUNTS_MANAGE` · `oauth` | `{ provider }` | `{ authorizeUrl }` | CON-01.1, 02.2, 11.1 |
| POST | `/locations/:locationId/social-accounts/:accountId/reconnect` | `SOCIAL_ACCOUNTS_MANAGE` · `oauth` | `{ provider? }` (só o Instagram escolhe o caminho) | `{ authorizeUrl }` | CON-07.1, 07.2, 07.3 |
| GET | `/oauth/:provider/callback` | público · `oauth` | `OAuthCallbackQuery` | 302 → `/conexao/retorno?…` (nunca JSON) | CON-01.2, 01.5–01.7, 01.9, 07.1, 07.2, 11.2, NF4 |
| GET | `/locations/:locationId/social-grants/:grantId/candidates` | `SOCIAL_ACCOUNTS_MANAGE` · `oauth` | — | `GrantCandidates` | CON-01.2, 01.4, 01.8, 02.3, 03.2, 03.3, 11.3 |
| POST | `/locations/:locationId/social-grants/:grantId/confirm` | `SOCIAL_ACCOUNTS_MANAGE` | `{ externalIds }` | 201 `SocialAccount[]` | CON-01.3, 01.8, 02.4, 02.5, 03.1–03.4, 07.3, 11.3 |
| DELETE | `/locations/:locationId/social-grants/:grantId` | `SOCIAL_ACCOUNTS_MANAGE` | — | 204 (cancelar a seleção) | CON-01.5 |
| GET | `/locations/:locationId/social-accounts/:accountId/disconnect-preview` | `SOCIAL_ACCOUNTS_MANAGE` | — | `{ scheduledPostsCount }` | CON-08.1 |
| POST | `/locations/:locationId/social-accounts/:accountId/disconnect` | `SOCIAL_ACCOUNTS_MANAGE` | — | `SocialAccount` (idempotente) | CON-08.2–08.5 |
| GET | `/locations/:locationId/connect-invites` | `SOCIAL_ACCOUNTS_MANAGE` | `?page&pageSize` | `Paginated<ConnectInvite>` | CON-09.3 |
| POST | `/locations/:locationId/connect-invites` | `SOCIAL_ACCOUNTS_MANAGE` | `{ platforms, validityDays }` | 201 `{ invite, url }` (`url` só aqui) | CON-09.1, 09.2, 09.6, 09.7 |
| POST | `/locations/:locationId/connect-invites/:inviteId/revoke` | `SOCIAL_ACCOUNTS_MANAGE` | — | `ConnectInvite` (idempotente) | CON-09.4 |
| POST | `/connect-invites/inspect` | público · `connect_invite` | `{ token }` | `PublicInvite` | CON-10.1, 10.3, 10.4 |
| POST | `/connect-invites/oauth/start` | público · `connect_invite` + `oauth` | `{ token, provider }` | `{ authorizeUrl }` | CON-10.2, 11.1 |
| POST | `/connect-invites/grants/:grantId/candidates` | público · `connect_invite` | `{ token }` | `GrantCandidates` (sem nomes de outras sub-contas) | CON-10.2, 10.3, 11.3 |
| POST | `/connect-invites/grants/:grantId/confirm` | público · `connect_invite` | `{ token, externalIds }` | 201 `PublicConnectedAccount[]` | CON-10.2, 10.5, 10.6, 10.7 |

- As rotas públicas usam `POST` com o token no corpo: ele não vai para log de acesso nem para `Referer`.
- A lista fechada de rotas `@Public()` (FND-02.6) ganha `oauth/:provider/callback` e as quatro `connect-invites/*`.
- `SocialAccount = { id, platform, type, authProvider, name, username, avatarUrl, status, statusReason, statusReasonLabel, connectedAt, connectedBy: { kind: 'user', name } | { kind: 'invite' }, validity: { kind: 'auto' } | { kind: 'days', days, expiresAt } | null, needsAttention }`. `avatarUrl = MEDIA_PUBLIC_URL/<chave>` ou `null`; `validity` é `null` em `DISCONNECTED`.
- `IntegrationStatus = { counts: { ACTIVE, NEEDS_REAUTH, DISCONNECTED }, actionRequired: [{ accountId, platform, name, kind: 'NEEDS_REAUTH' | 'EXPIRING', reasonLabel, daysLeft? }] }`.
- `GrantCandidates = { provider, expiresAt, candidates: [{ externalId, platform, type, name, username, pictureUrl, availability: 'AVAILABLE' | 'CONNECTED_HERE' | 'CONNECTED_ELSEWHERE' | 'NOT_SUPPORTED', reasonLabel?, elsewhereLocationName? }] }`. `pictureUrl` aponta para a cópia no storage.
- `ConnectInvite = { id, platforms, createdBy: { name }, createdAt, expiresAt, status: 'ACTIVE' | 'EXPIRED' | 'REVOKED', accountsConnected }`.
- `ProviderAvailability = { provider, configured }`. `configured` diz se o ambiente tem as credenciais do app; nenhuma credencial sai na resposta.
- `PublicInvite = { agencyName, locationName, platforms, providers, capabilities: ['PUBLISH', 'READ_METRICS'], expiresAt }`; `providers` traz só os provedores configurados que atendem alguma rede do convite. `PublicConnectedAccount = { platform, type, name }`.

## Schemas (packages/shared)

```ts
// social.ts
export const SocialPlatformEnum = z.enum(['FACEBOOK', 'INSTAGRAM', 'TIKTOK', 'YOUTUBE']);
export const SocialAuthProviderEnum = z.enum(['META_FACEBOOK', 'META_INSTAGRAM', 'TIKTOK', 'GOOGLE']);
export const PROVIDER_PLATFORMS = { META_FACEBOOK: ['FACEBOOK', 'INSTAGRAM'], META_INSTAGRAM: ['INSTAGRAM'], TIKTOK: ['TIKTOK'], GOOGLE: ['YOUTUBE'] } as const;
export const PROVIDER_SLUG = { META_FACEBOOK: 'meta-facebook', META_INSTAGRAM: 'meta-instagram', TIKTOK: 'tiktok', GOOGLE: 'google' } as const; // rota do callback
export const REQUIRED_SCOPES: Record<SocialAuthProvider, readonly string[]> = { /* tabela de escopos acima */ };
export const REAUTH_REASON_LABELS: Record<SocialReauthReason, string> = {
  TOKEN_REVOKED: 'O acesso foi removido na rede', TOKEN_EXPIRED: 'O acesso venceu',
  PASSWORD_CHANGED: 'A senha da conta foi trocada', PERMISSION_REMOVED: 'Uma permissão foi removida',
  ACCOUNT_UNAVAILABLE: 'A conta não aparece mais para este login', AUTH_ERROR: 'A rede recusou o acesso',
};
export const NO_ELIGIBLE_HINTS: Record<SocialAuthProvider, string> = { /* Regra 4 */ };
export const OAUTH_ERROR_MESSAGES: Record<OAuthReturnError, string> = { /* um texto pt-BR por código do callback */ };
export const EXPIRY_WARNING_DAYS = 7;                                         // CON-04.3, 06.1, 06.2
export const daysLeft = (reauthAt: Date, now: Date) => Math.max(0, Math.ceil((+reauthAt - +now) / 86_400_000));
export const INVITE_VALIDITY = { min: 1, max: 30, default: 7 } as const;   // CON-09.6

// schemas/connections.ts
const externalId = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const externalIds = z.array(externalId).min(1).max(50).refine((ids) => new Set(ids).size === ids.length);
export const OAuthStartSchema = z.object({ provider: SocialAuthProviderEnum }).strict();
export const ReconnectSchema = z.object({ provider: z.enum(['META_FACEBOOK', 'META_INSTAGRAM']).optional() }).strict();
export const GrantConfirmSchema = z.object({ externalIds }).strict();
export const ConnectInviteCreateSchema = z.object({
  platforms: z.array(SocialPlatformEnum).min(1).max(4).refine((p) => new Set(p).size === p.length),
  validityDays: z.number().int().min(INVITE_VALIDITY.min).max(INVITE_VALIDITY.max).default(INVITE_VALIDITY.default), // CON-09.6, 09.7
}).strict();
export const ConnectInviteTokenSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/),
}).strict();
export const PublicOAuthStartSchema = ConnectInviteTokenSchema.extend({ provider: SocialAuthProviderEnum }).strict();
export const PublicGrantConfirmSchema = ConnectInviteTokenSchema.extend({ externalIds }).strict();
export const ConnectInviteListQuerySchema = PaginationSchema.strict();
const param = z.string().max(2048).optional();
export const OAuthCallbackQuerySchema = z.object({          // parâmetros que as 4 redes mandam no retorno
  code: param, state: param, scope: param, scopes: param, granted_scopes: param, denied_scopes: param,
  error: param, error_code: param, error_reason: param, error_description: param, error_message: param,
  authuser: param, prompt: param, hd: param,
}).strict();
```

O callback é a única rota que recebe parâmetros escolhidos por terceiros. A lista acima cobre os que as quatro redes documentam; parâmetro novo de uma rede entra no schema numa linha (o teste de contrato usa os parâmetros reais gravados no sandbox).

`rate-limits.ts` ganha dois nomes (CON-NF3):

| Nome | Limite | Chave | Onde |
| --- | --- | --- | --- |
| `oauth` | 20 / 60 s | IP + usuário (só IP sem sessão) | start, reconnect, callback, candidates |
| `connect_invite` | 30 / 900 s | IP | todas as rotas públicas do convite (mais estrito que `anonymous`) |

Com o Redis fora, `oauth` e `connect_invite` respondem 503 (fail closed, como `auth` e `invite`).

## Regras e algoritmos

**1. Início do fluxo e `state`** (CON-01.1, 02.2, 07, 10.2, 11.1)
1. Confere se o provedor está configurado (credenciais do app no ambiente); senão 503 `PROVIDER_NOT_CONFIGURED`. No convite: token válido (Regra 9) e `PROVIDER_PLATFORMS[provider]` com alguma rede do convite; senão 400 `PLATFORM_NOT_IN_INVITE`.
2. Gera `flowId` (16 bytes) e, nos provedores que aceitam PKCE (Google), um `codeVerifier` (32 bytes).
3. Grava `oauth:flow:{flowId}` no Redis com `PX 900000` (15 min): `{ agencyId, locationId, actor: { kind: 'user', userId } | { kind: 'invite', inviteId }, provider, mode: 'connect' | 'reconnect', accountId?, codeVerifier? }`.
4. `state = flowId + '.' + base64url(HMAC-SHA256(HASH_SECRET, 'oauth-state:' + flowId))`.
5. Devolve a URL de consentimento do adapter com `redirect_uri = APP_URL + /api/v1/oauth/{slug}/callback` e os `REQUIRED_SCOPES` (na Meta, o `config_id` do provedor, cuja configuração lista os escopos).

**2. Callback** (CON-01.2, 01.5–01.7, 01.9, 07, 11.2, NF4). Toda saída é um 302 para `APP_URL/conexao/retorno`, com `?grant=`, `?reconectada=` ou `?erro=<CÓDIGO>` (mais `rede` e `faltam` quando servem).
1. Confere a assinatura do `state` em tempo constante e faz `GETDEL oauth:flow:{flowId}`. Assinatura ruim, `state` ausente ou fluxo inexistente (vencido ou já usado) → `OAUTH_STATE_INVALID`, **sem trocar o código** (CON-11.2). O `provider` da rota tem de ser o do fluxo.
2. `error` presente (`access_denied`, `user_denied` etc.) ou sem `code` → `OAUTH_DENIED` (CON-01.5).
3. Abre o contexto do tenant do fluxo (`runInTenant`). Troca o código (com o `codeVerifier`); no Facebook, troca o token curto pelo longo.
4. Lê os escopos concedidos (Meta: `debug_token`; TikTok e Google: `scope` da resposta do token). Faltando algum de `REQUIRED_SCOPES` → `OAUTH_SCOPES_MISSING` com `faltam`; o token obtido é descartado (CON-01.6).
5. Lista os candidatos (adapter, Regra 4). Nenhum elegível → `NO_ELIGIBLE_ACCOUNTS` com a dica do provedor (CON-01.7).
6. Baixa as fotos em paralelo (até 4 simultâneas, 3 s cada; falha = sem foto) para `locations/{locationId}/oauth/{grantId}/{n}`.
7. **Modo `reconnect`** (CON-07): se os candidatos não incluem o `external_id` da conta → `RECONNECT_ACCOUNT_MISMATCH`; apaga as fotos e nada muda (CON-07.2). Se incluem, roda a Regra 3 direto com esse id e redireciona com `?reconectada=<accountId>`.
8. **Modo `connect`**: grava `social_grants` `PENDING` com tokens cifrados, `pending_candidates_enc` (JSON cifrado com os candidatos e os tokens de Página), `pending_expires_at = now + 30 min`, `created_by_user_id` ou `invite_id`; redireciona com `?grant=<id>`.
9. Indisponibilidade da plataforma (5xx, timeout de 10 s, rate limit) em qualquer passo → `PLATFORM_UNAVAILABLE`. Nada fica gravado porque a escrita no banco é o último passo (CON-01.9); fotos já copiadas são apagadas. Erro inesperado → Sentry e a mesma página com mensagem genérica.
10. NF4: o tempo próprio (tudo menos as chamadas à plataforma) sai no log como `oauth_callback_own_ms`; o teste de desempenho usa o adapter falso sem latência.

**3. Confirmação da seleção** (CON-01.3, 01.4, 01.8, 02.4, 02.5, 03.1–03.4, 07.1, 07.3, 10.2, 10.5, 11.3), numa `tenantTransaction`:
1. `SELECT … FOR UPDATE` no grant. Não existe (RLS), não está `PENDING`, ou o ator não é quem iniciou (`created_by_user_id` ≠ usuário, ou `invite_id` ≠ convite do token) → 404 `NOT_FOUND` (CON-11.3).
2. `pending_expires_at < now` → apaga o grant e as fotos, 410 `OAUTH_GRANT_EXPIRED` (CON-01.8).
3. Pelo convite: relê o convite `FOR SHARE`; revogado ou vencido → 400 `INVITE_INVALID` (CON-10.5).
4. Cada `externalId` tem de estar entre os candidatos (senão 400 `VALIDATION_ERROR`) e ser elegível (senão 422 `ACCOUNT_TYPE_NOT_SUPPORTED`, com a instrução; CON-02.4).
5. Lê `social_account_claims` dos ids escolhidos (visíveis na agência inteira). Algum reivindicado por **outra** sub-conta → 409 `ACCOUNT_ALREADY_CONNECTED` e nada é gravado. `details.accounts[]` traz o `externalId` e, só quando o usuário tem acesso à outra sub-conta (OWNER/ADMIN ou vínculo em `location_users`), o `locationName`; pelo convite, nunca (CON-03.2, 03.3).
6. **Grant**: se já existe grant `ACTIVE` na sub-conta com o mesmo `(auth_provider, external_user_id)`, copia para ele os tokens, escopos e prazos do pendente e apaga o pendente; senão o pendente vira `ACTIVE` (`pending_candidates_enc = null`).
7. Para cada conta escolhida, upsert por `(location_id, platform, external_id)`:
   - nova → `INSERT` `ACTIVE`; auditoria `social_account.connected`;
   - existente `DISCONNECTED` → reaproveita o registro com o histórico (CON-07.3; `connected` com `reused: true`) e soma 1 em `notice_cycle`;
   - existente `ACTIVE`/`NEEDS_REAUTH` → atualiza o acesso (CON-02.5, 07.1); `reconnected`; se estava `NEEDS_REAUTH`, soma 1 em `notice_cycle` (CON-06.5).

   Em todos os casos: `grant_id`, `auth_provider`, `access_token_enc` (token de Página, se houver), nome, `status = ACTIVE`, `status_reason = null`, `connected_at`, `connected_by_user_id` ou `connected_via_invite_id`.
8. `INSERT` em `social_account_claims` com `ON CONFLICT (agency_id, platform, external_id) DO NOTHING` e conferência de que a linha existente é desta sub-conta. Corrida perdida → rollback e 409 `ACCOUNT_ALREADY_CONNECTED` (CON-03.1).
9. Grants que ficaram sem nenhuma conta → apagados, sem revogar (o grant novo é da mesma pessoa).
10. Depois do commit: copia as fotos escolhidas para a chave da conta e apaga as temporárias (falha → job `avatar`); pelo convite, auditoria `connect_invite.used` e e-mail (Regra 10).

Disponibilidade na lista de candidatos (CON-01.4), recalculada a cada pedido: `CONNECTED_HERE` (já nesta sub-conta, inclusive `NEEDS_REAUTH`; escolher atualiza o acesso), `CONNECTED_ELSEWHERE` (desabilitada), `NOT_SUPPORTED` (desabilitada, com motivo e instrução), `AVAILABLE`.

**4. Elegibilidade por provedor** (CON-02.1, 02.3, 02.4, 01.7)
- `META_FACEBOOK`: `GET /me/accounts?fields=id,name,picture,tasks,access_token,instagram_business_account{id,username,name,profile_picture_url}`. Página com `CREATE_CONTENT` em `tasks` → `FACEBOOK_PAGE` elegível; sem → `NOT_SUPPORTED` ("Você precisa poder publicar nesta Página"). Cada Instagram vinculado vira **item separado** `INSTAGRAM_BUSINESS` (CON-02.3), usando o token da Página. Dica sem elegíveis: "Confira se você administra a Página e se o Instagram é profissional e vinculado a ela".
- `META_INSTAGRAM`: `GET /me/assigned_instagram_accounts?fields=id,username,name,profile_picture_url` (paginado por cursor, como o `/me/accounts`). Cada item → `INSTAGRAM_BUSINESS` elegível: a Meta só deixa conectar contas profissionais nesse login, e a API não informa se é Business ou Creator (o mesmo vale para o caminho pelo Facebook; `INSTAGRAM_CREATOR` fica no enum, sem uso por enquanto). Lista vazia → `NO_ELIGIBLE_ACCOUNTS` com a dica "Mude a conta para profissional nas configurações do Instagram". `external_user_id` do grant = `user_id` do `debug_token` (o usuário de sistema do portfólio do cliente).
- `TIKTOK`: `GET /v2/user/info/?fields=open_id,display_name,avatar_url,username` → um `TIKTOK_PROFILE`; `external_id = open_id`.
- `GOOGLE`: `GET youtube/v3/channels?part=snippet&mine=true` → um `YOUTUBE_CHANNEL` por canal. Nenhum canal → "Esta conta Google não tem canal no YouTube".

**5. Token válido para uso e renovação** (CON-05.1, 05.2, 05.4, NF5)
- `GrantTokensService.getCredentials(accountId)` é a **única** porta das specs 02 e 04 para tokens: conta que não está `ACTIVE` → `AccountNotUsableError` (CON-05.4); devolve o token da conta ou o do grant, renovando antes se estiver na janela.
- Janelas: `TIKTOK` ≤ 1 h; `GOOGLE` ≤ 5 min; `META_FACEBOOK` e `META_INSTAGRAM` não renovam. Assim a renovação sempre começa antes dos 7 dias do NF5, ou no prazo que a rede permite.
- Trava: `SET social:grant-refresh:{grantId} <id> NX PX 60000`. Sem a trava, espera até 10 s e relê o grant (outro processo renovou). Com a trava: relê o grant, chama o adapter (timeout 15 s), grava **todos** os valores devolvidos numa transação (o refresh do TikTok pode mudar) e solta a trava. Sem isso, duas renovações concorrentes perderiam o refresh novo.
- Erro temporário → `PlatformUnavailableError`: o job tenta de novo com espera crescente e o status não muda enquanto `access_expires_at > now` (CON-05.2).
- Erro de autorização → Regra 6 em todas as contas do grant.

**6. Marcar `NEEDS_REAUTH`** (CON-05.3, 06.3, 13.1)
1. `UPDATE social_accounts SET status = 'NEEDS_REAUTH', status_reason = $motivo, status_changed_at = now() WHERE id = ANY($ids) AND status = 'ACTIVE' RETURNING id`: só quem mudou de fato segue (uma transição, mesmo com várias instâncias).
2. Para cada uma: auditoria `social_account.needs_reauth` com autor sistema e Regra 7 com o marco `NEEDS_REAUTH`.
3. Mapa de erro → motivo, por adapter (o mesmo nos dois provedores da Meta, em `meta-graph.ts`): Meta `code 190` com `error_subcode 460` → `PASSWORD_CHANGED`, `458` → `TOKEN_REVOKED`, `463` → `TOKEN_EXPIRED`; `code 10`/`200` → `PERMISSION_REMOVED`. TikTok `access_token_invalid` ou refresh inválido → `TOKEN_REVOKED`/`TOKEN_EXPIRED`. Google `invalid_grant` → `TOKEN_REVOKED`. Conta ausente na verificação → `ACCOUNT_UNAVAILABLE`. Outro 401/403 → `AUTH_ERROR`. Escopo ausente na verificação → `PERMISSION_REMOVED`.
4. `reauth_at` no passado (acesso vencido sem renovação) → `TOKEN_EXPIRED`, pela varredura.

**7. Avisos uma vez só** (CON-06.2–06.5)
1. `INSERT INTO social_account_notices (account_id, location_id, kind, cycle) VALUES (…, $cycle) ON CONFLICT DO NOTHING RETURNING 1`, com `cycle = social_accounts.notice_cycle`. Só envia se inseriu: reinícios e instâncias paralelas não duplicam (CON-06.4).
2. Voltar a `ACTIVE` (Regra 3, passo 7) soma 1 em `notice_cycle`, liberando os três marcos para o próximo vencimento (CON-06.5).
3. Enfileira `mail/connection-notice` `{ agencyId, locationId, accountId, kind }`. O worker monta os destinatários na hora: MEMBERs ativos com `MANAGER` na sub-conta + OWNER/ADMIN ativos com senha (`RecipientsService`, no módulo `users`). O e-mail traz conta, rede, motivo legível ou dias restantes e o link `APP_URL/l/{locationId}/contas`.
4. `EXPIRY_7D` quando `reauth_at - now ≤ 7 dias`; `EXPIRY_1D` quando `≤ 1 dia`; só para contas `ACTIVE` com `reauth_at` não nulo (CON-06.2). Conta conectada já com menos de 7 dias recebe só os marcos que ainda fazem sentido: com ≤ 1 dia, só o de 1 dia.

**8. Desconectar** (CON-08)
1. `disconnect-preview`: `scheduledPostsCount` vem de `ScheduledPostsCounter`, interface que a spec 02 implementa; até lá a implementação padrão devolve 0 (CON-08.1).
2. Transação: `SELECT … FOR UPDATE` na conta; já `DISCONNECTED` → devolve como está. Senão: `status = DISCONNECTED`, `access_token_enc = null`, `grant_id = null`, `disconnected_at = now()`, `status_reason = null`; apaga a linha de `social_account_claims` (a conta fica livre para outra sub-conta, CON-03.4). Posts e métricas não são tocados.
3. Se o grant ficou sem nenhuma conta → lê os tokens para a revogação e **apaga o grant** (CON-08.5).
4. Depois do commit, se o grant foi apagado e o provedor revoga (hoje só `TIKTOK`): revogação com timeout de 5 s; falha → log `social_revoke_failed` (sem token) e a desconexão segue concluída (CON-08.4). A auditoria `social_account.disconnected` leva `platformRevoke: 'DONE' | 'FAILED' | 'NOT_SUPPORTED' | 'NOT_LAST'`.
5. A retenção (CON-08.3) vale porque o motor só publica com `getCredentials`, que recusa conta que não está `ACTIVE`; o estado de retenção do post é da spec 02.

**9. Convites** (CON-09, CON-10)
1. Criar: `secret` = 32 bytes em base64url; `token = b64url(agencyId) + '.' + b64url(locationId) + '.' + secret` (cada uuid em 16 bytes → 22 caracteres). Guarda `token_hash = SHA-256(secret)`, `platforms` e `expires_at = now + validityDays`. A resposta traz `url = APP_URL/conectar#token=<token>` **só desta vez** (CON-09.2); o fragmento não vai ao servidor nem ao `Referer`. Auditoria `connect_invite.created`.
2. Rotas públicas: lê agência e sub-conta do próprio token, abre o contexto com elas (`runInTenant`) e procura `token_hash` sob o RLS. Token com ids trocados não acha nada. Não achou, vencido, revogado ou sub-conta arquivada → 400 `INVITE_INVALID` com a mesma mensagem nos quatro casos (CON-10.4).
3. `inspect` devolve só `PublicInvite` (CON-10.1, 10.3). Nenhuma rota pública lista contas da sub-conta nem desconecta.
4. Vários usos até vencer ou ser revogado (CON-09.5). `revoke` grava `revoked_at` e vale na hora (CON-09.4), inclusive no meio de um fluxo (Regra 3, passo 3); auditoria `connect_invite.revoked`.
5. Estado na lista: `revoked_at` preenchido → `REVOKED`; `expires_at ≤ now` → `EXPIRED`; senão `ACTIVE`. `accountsConnected` = contas com `connected_via_invite_id` igual ao convite (CON-09.3).
6. Candidatos pelo convite: `CONNECTED_ELSEWHERE` sem nome de sub-conta; `CONNECTED_HERE` aparece como "já conectada" e pode ser reautorizada.

**10. E-mail das contas conectadas pelo convite** (CON-10.7): depois do commit da Regra 3, enfileira `mail/invite-accounts-connected` `{ agencyId, locationId, inviteId, accountIds }` com `jobId = invite-connected-<grantId>` (uma confirmação, um e-mail). O worker manda para quem criou o convite; se essa pessoa estiver inativa, para os MANAGERs da sub-conta (MEMBERs com `MANAGER`); sem nenhum, para os OWNER/ADMIN ativos.

**11. Integration status** (CON-12): calculado na hora a partir de `social_accounts` e `social_grants`, sem cache, então reflete a mudança no pedido seguinte. O front consulta a cada 60 s e invalida após cada ação (CON-12.2). `actionRequired` = contas `NEEDS_REAUTH` e contas `ACTIVE` com `daysLeft ≤ 7`.

**12. Auditoria** (CON-13): ações `social_account.connected`, `social_account.reconnected`, `social_account.disconnected`, `social_account.needs_reauth`, `connect_invite.created`, `connect_invite.revoked`, `connect_invite.used`. `data = { platform, externalId, name, authProvider, actor: 'user' | 'invite' | 'system', inviteId? }`. O `data` é montado com campos escolhidos, nunca com o objeto da conta ou do grant; `redactForAudit` continua removendo `token`, `code` e `secret` por garantia (CON-13.2).

**13. Logs e segredos** (CON-11.5, NF1): o `http.ts` dos adapters nunca loga URL com `code` ou `access_token`, corpo ou cabeçalhos; o `redact` do pino ganha `*.accessToken`, `*.refreshToken` e `*.state`. Chamadas à Meta levam `appsecret_proof`. Token em claro só existe dentro do adapter e do `GrantTokensService`. O log HTTP da api grava a URL inteira, e o `redact` não alcança valores dentro dela: nas rotas `/api/v1/oauth/*` o log da requisição sai sem a query string, tanto em `req.url` quanto em `req.query` (entra junto com a rota do callback, na tarefa 6, com teste que procura `code` e `state` no log capturado).

## Jobs e eventos

| Fila | Job | Quem enfileira | Tenant | Retry | Requisitos |
| --- | --- | --- | --- | --- | --- |
| `social-auth` | `token-refresh` `{ grantId }` | varredura (10 min) | sub-conta | 8 tentativas, exponencial 60 s (≈ 4 h) | CON-05.1, 05.2, NF5 |
| `social-auth` | `account-health` `{ accountId }` | varredura diária | sub-conta | 5, exponencial 5 min | CON-05.3, 05.5, NF6 |
| `social-auth` | `mark-expired` `{ grantId }` | varredura (10 min) | sub-conta | 5 | CON-05.3 |
| `social-auth` | `expiry-notice` `{ accountId, kind }` | varredura (10 min) | sub-conta | 5 | CON-06.2, 06.4 |
| `social-auth` | `avatar` `{ accountId, fromKey? }` | confirmação (cópia falhou) | sub-conta | 3 | CON-04.4 |
| `social-auth` | `pending-grant-cleanup` `{ grantId }` | varredura (10 min) | sub-conta | 3 | CON-01.8 |
| `mail` | `connection-notice` `{ accountId, kind }` | Regras 6 e 7 | sub-conta | 5, exponencial 30 s | CON-06.2, 06.3 |
| `mail` | `invite-accounts-connected` | Regra 10 | sub-conta | 5, exponencial 30 s | CON-10.7 |

Varreduras no `scheduler` (`modules/scheduling/connections-sweeps.ts`, cliente de sistema, lendo só ids e prazos), no padrão de marca da limpeza de mídia (spec 00, tarefa 15):
- **A cada 10 min** (marca `scheduler:social-sweep:<bucket>`): grants na janela de renovação → `token-refresh` (`jobId = token-refresh-<grantId>-<bucket>`); grants com `reauth_at < now` e contas `ACTIVE` → `mark-expired`; grants `PENDING` vencidos → `pending-grant-cleanup`; contas `ACTIVE` com `reauth_at` em até 7 dias → `expiry-notice` (a deduplicação de verdade é a Regra 7).
- **Diária às 05:00 de São Paulo** (marca `scheduler:social-health:<dia>`): cada conta `ACTIVE` → `account-health` (`jobId = account-health-<accountId>-<dia>`), espalhadas em até 60 min com `delay` aleatório para não estourar limite das redes. O job confere se o token é aceito, se os escopos continuam e se a conta ainda aparece para aquele login; atualiza nome, foto e `reauth_at`; grava `last_checked_at` (CON-05.5, NF6). Erro temporário não muda o status.
- Ids de job sem `:` (lição do Financeiro). Nenhum job leva token no payload.

## Erros

| Código | HTTP | Quando |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | zod falhou; validade do convite fora de 1–30 (CON-09.7); `externalId` fora dos candidatos |
| `INVITE_INVALID` | 400 | convite inexistente, vencido, revogado ou de sub-conta arquivada, inclusive no meio do fluxo (CON-10.4, 10.5) |
| `PLATFORM_NOT_IN_INVITE` | 400 | provedor que não atende nenhuma rede do convite (CON-10.2) |
| `FORBIDDEN` | 403 | EDITOR/VIEWER em ação de MANAGER (CON-04.5) |
| `LOCATION_NOT_FOUND` | 404 | sub-conta inexistente ou sem acesso (CON-11.4) |
| `NOT_FOUND` | 404 | grant, conta ou convite de outra sub-conta; grant iniciado por outra pessoa ou outro convite (CON-11.3, 11.4) |
| `ACCOUNT_ALREADY_CONNECTED` | 409 | conta reivindicada por outra sub-conta (`details.accounts`) (CON-03.2, 03.3) |
| `LOCATION_ARCHIVED` | 409 | escrita em sub-conta arquivada (regra da spec 00) |
| `OAUTH_GRANT_EXPIRED` | 410 | seleção depois de 30 min (CON-01.8) |
| `ACCOUNT_TYPE_NOT_SUPPORTED` | 422 | conta escolhida não elegível, com a instrução (CON-02.4) |
| `RATE_LIMITED` | 429 | limites `oauth`, `connect_invite` e gerais (CON-NF3) |
| `PROVIDER_NOT_CONFIGURED` | 503 | app da rede sem credenciais no ambiente (ex.: TikTok antes de o app existir) |
| `SERVICE_UNAVAILABLE` | 503 | Redis fora em rota `oauth`/`connect_invite` |
| `OAUTH_STATE_INVALID` | 302 → `?erro=` | `state` ausente, inválido, vencido ou já usado (CON-11.2) |
| `OAUTH_DENIED` | 302 → `?erro=` | consentimento negado ou cancelado (CON-01.5) |
| `OAUTH_SCOPES_MISSING` | 302 → `?erro=&faltam=` | escopos concedidos pela metade (CON-01.6) |
| `NO_ELIGIBLE_ACCOUNTS` | 302 → `?erro=&rede=` | nenhuma conta elegível (CON-01.7) |
| `RECONNECT_ACCOUNT_MISMATCH` | 302 → `?erro=` | reconexão feita com outro login (CON-07.2) |
| `ACCOUNT_ALREADY_CONNECTED` | 302 → `?erro=` | reconexão de conta `DISCONNECTED` que, nesse meio-tempo, foi conectada em outra sub-conta (CON-03.1, 07.3) |
| `PLATFORM_UNAVAILABLE` | 302 → `?erro=` | plataforma falhou durante o callback, inclusive código recusado na troca (CON-01.9) |
| `INTERNAL_ERROR` | 302 → `?erro=` | erro inesperado no callback (vai ao Sentry); o front mostra a mensagem genérica |

Os códigos do callback chegam ao front pela URL e têm mensagem pt-BR em `OAUTH_ERROR_MESSAGES`. Formato das respostas JSON: o da spec 00.

## Front

**Rotas**

| Rota | Tela | Permissão |
| --- | --- | --- |
| `/l/:locationId/contas` | Contas conectadas + aba Convites | `SOCIAL_ACCOUNTS_VIEW` (ações: `MANAGE`) |
| `/l/:locationId/contas/selecionar/:grantId` | Seleção das contas do acesso | `SOCIAL_ACCOUNTS_MANAGE` |
| `/conexao/retorno` | Lê `?grant`, `?reconectada` ou `?erro` e o `sessionStorage` (`crm.oauth.return`) e redireciona; sem dado de retorno, vai para `/` com a mensagem | público |
| `/conectar` | Página pública do convite (lê `#token`, guarda no `sessionStorage` da aba e limpa o fragmento com `history.replaceState`) | público |
| `/conectar/selecionar/:grantId`, `/conectar/concluido` | Seleção e confirmação pelo cliente (CON-10.6) | público |

- **Lista** (CON-04): cartão por conta com ícone da rede, foto (ou iniciais), nome, `@usuário`, tipo, "conectada em … por …" (ou "pelo convite"), validade ("renovação automática" ou "vence em N dias") e selo de status com **ícone e texto**: `CheckCircle` "Conectada", `AlertTriangle` "Precisa reconectar" + motivo, `CircleOff` "Desconectada" (CON-04.6). Contas `NEEDS_REAUTH` ou com ≤ 7 dias ganham destaque e o botão "Reconectar" visível, só para quem tem `MANAGE` (CON-04.3, 04.5). Menu da conta: Reconectar, Desconectar. "Conectar rede" abre um menu: Facebook e Instagram (pelo Facebook) · Instagram sem Página · TikTok · YouTube; provedor não configurado (`GET social-providers`) aparece desabilitado com "em breve".
- **Seleção** (CON-01.2, 01.4, 02.3): caixas de seleção agrupadas por tipo; item desabilitado mostra o motivo; contador do tempo restante (30 min); "Cancelar" chama o `DELETE` do grant. Um 409 desmarca as contas de `details` e explica; um 410 volta à lista com "A autorização venceu. Conecte de novo."
- **Desconectar** (CON-08.1): `AlertDialog` com "N posts agendados ficarão retidos até reconectar" (o preview é buscado ao abrir).
- **Convites** (CON-09): tabela com redes, criador, criação, expiração, estado (selo com texto) e contas conectadas. "Novo convite" abre `Dialog` com as redes e o campo de dias (1–30, padrão 7); o link aparece **uma vez**, com botão copiar e o aviso "Copie agora: este link não será mostrado de novo". "Revogar" pede confirmação.
- **Banner** (CON-06.1, CON-12): no `AppLayout` das rotas `/l/:locationId/*`, `useQuery(['integration-status', locationId], { refetchInterval: 60_000 })`; mostra "N contas precisam de atenção" com link para `/contas` e some quando `actionRequired` fica vazio (CON-06.5). Conectar, reconectar e desconectar invalidam `social-accounts` e `integration-status`.
- **Página pública** (CON-10, NF7): nome da agência e do cliente, redes liberadas, o que a agência poderá fazer (publicar e ler métricas) e um botão por provedor de `PublicInvite.providers` (rede sem provedor configurado aparece como "em breve"); nenhum outro dado. `INVITE_INVALID` → "Este link não é válido. Peça um novo link à agência." Layout próprio sem menu, pt-BR, utilizável a 375 px, foco visível.
- O menu lateral ganha "Contas" (ícone `Link2`) para quem tem `SOCIAL_ACCOUNTS_VIEW`.
- Estados vazio, carregando e erro com `states.tsx`. Visual definido com `impeccable` na tarefa de UI.

## Variáveis de ambiente

Opcionais por provedor (sem elas o provedor fica "não configurado"): `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION`, `META_FACEBOOK_CONFIG_ID`, `META_INSTAGRAM_CONFIG_ID`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Cada par é validado junto (um sem o outro falha no boot); um `META_*_CONFIG_ID` (só dígitos) sem o par `META_APP_*` também falha. `META_FACEBOOK` fica configurado com o par da Meta e `META_FACEBOOK_CONFIG_ID`; `META_INSTAGRAM`, com o par e `META_INSTAGRAM_CONFIG_ID`. As duas configurações são do mesmo app da Meta (ADR-019). O `redirect_uri` sai de `APP_URL`; em dev, `APP_URL` é a URL do túnel (cloudflared) já prevista na spec 00. Os segredos ficam em `infra/app.env`, nunca no front.

## Testes

| Nível | O que cobre | Requisitos |
| --- | --- | --- |
| Unit (shared) | schemas (strict, validade 1–30 e padrão 7, ids repetidos, formato do token do convite), `daysLeft`, `can()` com as permissões novas, `REQUIRED_SCOPES` de cada provedor com publicação e métricas | CON-09.6, 09.7, 04.2, 04.5, 01.1 |
| Unit (server) | `state` (assinatura, adulteração, comparação em tempo constante); montagem e leitura do token do convite; mapa erro → motivo de cada adapter; janela de renovação por provedor; elegibilidade por provedor; escopos faltantes | CON-11.1, 11.2, 09.2, 05.1, 05.3, 02.1, 02.4, 01.6, NF5 |
| Contrato dos adapters | cada adapter contra respostas gravadas (`test/fixtures/social/`), sem rede real; qualquer `fetch` fora do adapter falso falha o teste | CON-NF2 |
| Integração (Testcontainers, adapter falso) | conectar → selecionar → confirmar; consentimento negado; escopos parciais; sem elegíveis; grant vencido (relógio falso); plataforma fora sem estado parcial; `state` ausente, vencido e reusado sem troca de código; Página e Instagram como itens separados; Instagram pelos dois caminhos = um registro; conta em outra sub-conta (com e sem acesso ao nome); dois confirms concorrentes → um 409; desconectada em A e conectada em B com histórico em A; reconectar com a mesma conta e com outro login; reaproveitar `DISCONNECTED`; desconectar (tokens apagados, grant apagado no último vínculo, revogação só no TikTok, falha de revogação não impede); `NEEDS_REAUTH` por erro de autorização; erro temporário mantém o status; renovação concorrente não perde o refresh; avisos 7d/1d/reconexão uma vez com dois workers e reinício; rearme ao voltar a `ACTIVE`; integration-status; convites (criar, estados, revogar, vários usos, revogado no meio do fluxo, e-mail ao criador e aos MANAGERs se ele estiver inativo); auditoria de cada ação | CON-01.*, 02.2–02.5, 03.*, 05.*, 06.2–06.5, 07.*, 08.*, 09.*, 10.*, 12.*, 13.1 |
| **Isolamento** | todas as rotas novas com `:locationId` na tabela da suíte (A lê e escreve grant, conta e convite de B → 404); grant iniciado por outro usuário da mesma sub-conta → 404; token de convite com ids trocados → `INVITE_INVALID` | CON-11.3, 11.4 |
| **RLS** | `rls-coverage` cobre as tabelas novas; `social_account_claims` visível na agência e invisível sem contexto | CON-03.1, 11.4 |
| **Rate limit** | `oauth` e `connect_invite` estouram no valor certo; Redis fora → 503 | CON-NF3 |
| Segurança | busca de token, `code` e `state` nos logs capturados, em `audit_logs` e nas respostas JSON → nada; colunas de token cifradas no banco; rotas públicas = lista fechada | CON-11.5, 13.2, NF1 |
| Desempenho | callback com adapter falso sem latência: p95 ≤ 3 s em 200 execuções | CON-NF4 |
| Componente (web) | lista com os três status (ícone + texto), "renovação automática" e dias, destaque ≤ 7 dias, ações só para MANAGER, seleção com itens desabilitados e motivo, confirmação de desconexão com a contagem, link do convite mostrado uma vez, banner aparece e some, `/conexao/retorno` com cada código, página pública sem dados extras e com link inválido | CON-04.*, 01.4, 06.1, 06.5, 08.1, 09.2, 10.1, 10.3, 10.4, 10.6 |
| Acessibilidade | `axe` em contas, seleção, convites e página pública | CON-NF7 |
| Manual documentado (sandbox) | conectar a conta de teste de cada rede pelos apps de teste; Instagram pelos dois caminhos; remover o app na rede e ver `NEEDS_REAUTH` na verificação diária. O Unified Login não aceita usuários de teste: usa uma conta profissional real do portfólio da agência, com quem tem papel no app | CON-01.1, 02.*, 05.3, NF2 |

Cada teste cita o ID: `it('[CON-03.2] conta em outra sub-conta é recusada sem revelar o nome')`.

## Decisões e alternativas

- **Redirecionamento de página inteira** em vez do popup com `postMessage` da referência: popups são bloqueados, falham no celular e na página pública do convite, e `postMessage` exige conferir origem. O retorno passa por `/conexao/retorno` e pelo `sessionStorage` da aba. Custo: a pessoa sai do app por alguns segundos.
- **`state` = id do fluxo + HMAC, com o fluxo no Redis e `GETDEL`**: assinado, de uso único e com prazo nativo; o verificador PKCE fica no servidor. Um JWT com tudo dentro não daria uso único sem guardar estado de qualquer forma.
- **Unicidade por `social_account_claims` (classe Agência)** em vez de cliente de sistema ou função `SECURITY DEFINER`: a checagem entre sub-contas fica dentro do RLS de agência, e o índice único resolve corridas (ADR-017).
- **Token do convite com os ids da agência e da sub-conta**, para abrir o contexto do RLS antes da busca, sem tabela de sistema nova nem exceção no `rls-coverage` (ADR-017). Os ids não são segredo; o segredo é a terceira parte.
- **Revogação só quando o token é exclusivo da conta** (hoje, só o TikTok): revogar na Meta ou no Google derrubaria contas de outras sub-contas autorizadas pelo mesmo login (ADR-017).
- **Fotos dos candidatos copiadas no callback** em vez de linkar o CDN das redes na seleção (ADR-006); o download conta como tempo da plataforma no NF4.
- **Candidatos cifrados no próprio grant** (`pending_candidates_enc`) em vez de chamar a plataforma de novo na confirmação: a confirmação não depende da rede (sem estado parcial por falha externa) e os tokens de Página não ficam em claro.
- **Uma validade por grant (`reauth_at`)**: é o que a pessoa precisa saber ("quando terei de entrar de novo"); os prazos dos tokens de acesso curtos ficam internos.
- **Sem dependências novas**: `fetch` nativo do Node e `node:crypto` para PKCE e HMAC.

## Changelog

| Data | Mudança |
| --- | --- |
| 07/12/2026 | Versão inicial. Schema novo: `social_grants`, `social_accounts`, `social_account_claims`, `social_connect_invites`, `social_account_notices` e enums (registrados em `data-model.md`). Permissões `SOCIAL_ACCOUNTS_VIEW` e `SOCIAL_ACCOUNTS_MANAGE`; limites `oauth` e `connect_invite`; ADR-017. A pergunta em aberto do requirements fecha na tabela de escopos, validade e revogação (documentação conferida em 07/12/2026; o prazo do refresh do TikTok diverge na documentação e é lido da resposta). |
| 07/12/2026 | Aprovado pelo usuário; ADR-017 aceito. |
| 07/12/2026 | Lacuna achada ao escrever as tarefas: o front não tinha como saber quais provedores estão configurados. Rota `GET /locations/:locationId/social-providers` e campo `providers` em `PublicInvite`. Aprovado pelo usuário. |
| 07/12/2026 | Tarefa 1: os escopos do Google em `REQUIRED_SCOPES` são as URLs completas (`https://www.googleapis.com/auth/…`), forma em que o Google os recebe e devolve; a tabela de escopos mostra só o nome curto. |
| 08/12/2026 | Tarefa 2, aprovado pelo usuário: referências entre as tabelas de conexões compostas com `location_id` (ADR-018) e `crm_system` lendo também `social_grants.auth_provider`. Detalhes em `data-model.md`. |
| 08/12/2026 | Achado na tarefa 5: a Meta não libera mais o Login do Instagram para apps novos. `META_INSTAGRAM` passa a ser o Unified Login (ADR-019): mesmo app da Meta, consentimento com `config_id`, token de usuário de sistema sem expiração nem renovação, contas por `/me/assigned_instagram_accounts`, escopos `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`. Saem `INSTAGRAM_APP_ID`/`INSTAGRAM_APP_SECRET`; entram `META_FACEBOOK_CONFIG_ID` e `META_INSTAGRAM_CONFIG_ID`. O Facebook (tarefa 4) também passa a usar `config_id`, como pede o Login do Facebook para Empresas. Partes comuns da Meta em `meta-graph.ts`. Sem mudança de schema. Aprovado pelo usuário. |
| 08/12/2026 | Tarefa 6, detalhes do callback que o design não fixava: erro inesperado sai como `?erro=INTERNAL_ERROR` (fora de `OAUTH_RETURN_ERRORS`, o front mostra a mensagem genérica); código recusado pela rede na troca (`ProviderAuthError`) vira `PLATFORM_UNAVAILABLE`; parâmetro fora de `OAuthCallbackQuerySchema` ou rede desconhecida na rota vira `OAUTH_STATE_INVALID` sem consumir o fluxo. |
| 08/12/2026 | Tarefa 3, aprovado pelo usuário: lacuna na Regra 13. O log HTTP gravaria `code` e `state` na URL do callback; nas rotas `/api/v1/oauth/*` a query string sai do log. |
| 08/12/2026 | Tarefa 4, detalhes que o design não fixava: a verificação de saúde do Facebook usa o token da Página (`debug_token` e o próprio nó), porque o token do usuário vence em ~60 dias; `code 100` com subcódigo 33 → `ACCOUNT_UNAVAILABLE`; só os códigos mapeados e 401/403 viram `NEEDS_REAUTH`, e outro 400 (ou recusa do token do app) é falha temporária; sem `META_GRAPH_VERSION`, usa `v27.0`; Instagram vinculado a Página sem token fica `NOT_SUPPORTED`. |
| 09/12/2026 | Tarefa 7, detalhes que o design não fixava: o job `avatar` leva `fromKey` opcional (a foto temporária que a confirmação não conseguiu copiar; o consumidor só aceita chaves de `locations/{locationId}/oauth/`); o 410 de grant vencido apaga o grant fora da transação (a exceção desfaria a exclusão); a lista de seleção também responde 410 e descarta o grant vencido; ações de auditoria `social_account.connected` e `social_account.reconnected` entram em `AUDIT_ACTIONS`. |
| 09/12/2026 | Tarefa 9, aprovado pelo usuário: lacuna no callback da reconexão. Conta `DISCONNECTED` reivindicada por outra sub-conta no meio-tempo sai com o código novo `ACCOUNT_ALREADY_CONNECTED` em `OAUTH_RETURN_ERRORS` ("Esta conta já está conectada em outra sub-conta."). Detalhes que o design não fixava: na reconexão só o candidato da conta vai para o grant (e só a foto dele é baixada); se ele não for elegível, sai `NO_ELIGIBLE_ACCOUNTS`; o grant pendente e a Regra 3 rodam na mesma transação, então nada fica gravado numa falha; `{ provider }` na reconexão só é aceito em conta do Instagram (senão 400 `VALIDATION_ERROR`) e, ausente, vale o `auth_provider` da conta; conta sem grant ao desconectar leva `platformRevoke: 'NOT_SUPPORTED'`; `social_account.disconnected` entra em `AUDIT_ACTIONS`, gravada depois da revogação. |
| 09/12/2026 | Tarefa 10, detalhes que o design não fixava: `getCredentials` com falha temporária na renovação segue com o acesso atual se ele ainda vale; senão lança `ProviderTemporaryError` (quem chama tenta de novo). O erro de autorização na renovação lança `AccountNotUsableError` depois da Regra 6. A Regra 7 grava o marco e enfileira o e-mail na mesma transação (falha ao enfileirar desfaz o marco), com `jobId = connection-notice-<accountId>-<kind>-<cycle>`; a Regra 6 avisa toda conta da lista que está `NEEDS_REAUTH`, para um job repetido ainda avisar. O worker não envia o e-mail se a conta já saiu do estado do aviso. `social_account.needs_reauth` entra em `AUDIT_ACTIONS` (`data.reason`); `PLATFORM_LABELS` entra em `shared/social.ts`. O `SocialAuthQueue` (quem enfileira `token-refresh`) entra no scheduler na tarefa 11. |
| 09/12/2026 | Tarefa 11, detalhes que o design não fixava: a varredura de 10 min só enfileira `token-refresh` para o TikTok (renovação proativa, na tabela de provedores); o Google renova no uso, inclusive na verificação diária, que renova antes de chamar a rede quando o grant está na janela. Renovação e `mark-expired` só para grants com conta `ACTIVE`. A verificação diária grava a foto nova direto na chave da conta (falha mantém a anterior), sem passar pelo job `avatar`: a rede não diz se a foto mudou. O `expiry-notice` leva o marco calculado pela varredura e o worker só avisa se a conta segue `ACTIVE` e o marco ainda vale. `jobId` de todas as varreduras com a marca (`<job>-<id>-<bucket>`; `account-health-<accountId>-<dia>`), para um job que falhou de vez não bloquear a varredura seguinte. |
| 09/12/2026 | Tarefa 13, detalhes que o design não fixava: pelo convite, o fluxo no Redis leva as redes liberadas (`platforms`) e o callback só passa adiante os candidatos dessas redes (CON-09.1, CON-10.3): pelo Login do Facebook num convite só de Instagram, a Página não aparece, não pode ser confirmada (400 `VALIDATION_ERROR`) e, sem candidato elegível nas redes do convite, sai `NO_ELIGIBLE_ACCOUNTS`. Ordem no início pelo convite: token (`INVITE_INVALID`) → rede do convite (`PLATFORM_NOT_IN_INVITE`) → credenciais (`PROVIDER_NOT_CONFIGURED`). A auditoria `connect_invite.used` (`data.accounts` com rede, id externo e nome) é gravada na transação da Regra 3, não depois do commit; entra em `AUDIT_ACTIONS`. Os destinatários da Regra 10 ficam em `RecipientsService.inviteAccountsConnected`; o worker não envia se o convite ou as contas sumiram. Falha ao enfileirar o e-mail não desfaz a conexão (só log). |
| 09/12/2026 | Tarefa 19, desvio do design pela documentação do TikTok (conferida em 09/12/2026): o Login Kit para **Web** não usa PKCE (a documentação só exige `code_verifier` em apps móveis e de desktop); o app é confidencial e o `state` assinado e de uso único continua (CON-11.1). O acesso dura `expires_in` (hoje 2 h, não 24 h), sempre lido da resposta; a janela de 1 h segue valendo. O perfil é lido com `fields=open_id,display_name,avatar_url`: `username` exigiria o escopo `user.info.profile`, que não pedimos, então o `@usuário` do TikTok fica vazio. Mapa de erro: refresh `invalid_grant`/`access_denied` → `TOKEN_EXPIRED` se o prazo do refresh passou, senão `TOKEN_REVOKED`; `invalid_scope` → `PERMISSION_REMOVED`; erro do nosso app (`invalid_client` e afins) é temporário; API `access_token_invalid` → `TOKEN_REVOKED` (com o acesso já vencido, falha temporária: o TikTok usa o mesmo código e a renovação resolve), `scope_not_authorized`/`scope_permission_missed` → `PERMISSION_REMOVED`, `rate_limit_exceeded` → limite; outro `open_id` na verificação → `ACCOUNT_UNAVAILABLE`. Erros do OAuth do TikTok podem vir com HTTP 200: o adapter olha o corpo. A revogação com o acesso vencido renova antes (senão o refresh ficaria valendo); refresh já recusado conta como nada a revogar. Decisão do PKCE no adendo do ADR-017. A validação em sandbox confere PKCE e formatos. |
| 09/12/2026 | Tarefa 20, detalhes que o design não fixava: o consentimento do Google pede também `openid` (escopo não sensível, fora de `REQUIRED_SCOPES`) para o `sub` vir no `id_token` da troca; o `sub` é lido do payload sem conferir a assinatura, porque o token chega direto do endpoint do Google por HTTPS. A troca sem `refresh_token` ou sem `id_token` é falha do retorno. Na renovação, sem refresh novo na resposta vale o atual. A verificação diária lê os escopos no `tokeninfo` (POST, token no corpo) e procura o canal em `channels?mine=true` (canal ausente → `ACCOUNT_UNAVAILABLE`). Mapa de erro: `invalid_grant` → `TOKEN_REVOKED`; `invalid_scope` → `PERMISSION_REMOVED`; `invalid_client` e afins são temporários; `tokeninfo` recusado e YouTube 401 são temporários (podem ser só acesso vencido ou invalidado antes da hora; a renovação seguinte decide o motivo pelo `invalid_grant`); 403 `insufficientPermissions` → `PERMISSION_REMOVED`, `forbidden` → `AUTH_ERROR`, 403 de cota (`quotaExceeded`, `rateLimitExceeded` e afins) → limite, outro 403 (API desativada no nosso projeto, chave inválida) → temporário; `youtubeSignupRequired` = sem canal (lista vazia na seleção, `ACCOUNT_UNAVAILABLE` na verificação). Até 50 canais por conta Google. |
