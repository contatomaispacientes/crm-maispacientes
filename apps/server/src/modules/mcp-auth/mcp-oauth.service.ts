import { randomUUID } from 'node:crypto';
import {
  MCP_GRANT_TYPES,
  MCP_OAUTH_ERROR_MESSAGES,
  MCP_SCOPE,
  MCP_TTL,
  McpAuthorizeQuery,
  type McpAuthDecisionResponse,
  type McpAuthRequestView,
  type McpClientRegistrationResponse,
  type McpOAuthError,
  McpRevokeBody,
  McpTokenBody,
  type McpTokenResponse,
  mcpRedirectSummary,
  mcpRedirectUriMatches,
  parseMcpClientRegistration,
} from '@crmsociais/shared';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { unauthorized } from '../../common/auth/auth.errors';
import { runInTenant } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { McpClient } from '../../generated/prisma/client';
import { REDIS } from '../../infra/redis/redis.module';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { authRequestNotFound, oauthError, ownerOrAdminRequired } from './mcp-auth.errors';
import { mcpOAuthUrls } from './mcp-oauth-urls';
import { canHoldMcpConnection, revokeMcpAuthorizations } from './mcp-revocation';
import {
  mcpClientSecretHash,
  mcpCodeHash,
  mcpTokenHash,
  mcpTokenKindOf,
  isMcpClientId,
  newMcpClientId,
  newMcpClientSecret,
  newMcpCode,
  newMcpRequestId,
  newMcpToken,
  pkceMatches,
  safeEqual,
} from './mcp-secrets';

/** Pedido do `authorize` guardado no Redis até a decisão na tela (seção 3.3). */
interface StoredAuthRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  resource: string;
}

const requestKey = (id: string) => `mcp:auth-request:${id}`;

/** Resultado do `authorize`: página de erro (antes de confiar no retorno) ou redirecionamento. */
export type AuthorizeOutcome = { kind: 'page'; error: McpOAuthError } | { kind: 'redirect'; url: string };

/** Recusa dentro da transação: o que já foi gravado (código usado, revogação) precisa ficar. */
type Grant = { ok: true; response: McpTokenResponse } | { ok: false; error: McpOAuthError };
const refuse = (error: McpOAuthError = 'invalid_grant'): Grant => ({ ok: false, error });

const sameResource = (given: string | undefined, expected: string) =>
  given === undefined || given.replace(/\/+$/, '') === expected.replace(/\/+$/, '');

/**
 * Servidor de autorização do conector (seção 3.3, ADR-030): registro dinâmico, `authorize`,
 * decisão na tela de consentimento, `token` e revogação. Nada aqui loga tokens, códigos,
 * verificadores nem e-mails (MCP-05.5): só ids.
 */
@Injectable()
export class McpOAuthService {
  private readonly logger = new Logger(McpOAuthService.name);
  private readonly urls: ReturnType<typeof mcpOAuthUrls>;

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.urls = mcpOAuthUrls(env.APP_URL);
  }

  // ------------------------------------------------------------------------------------------
  // Registro (RFC 7591, MCP-01.2)
  // ------------------------------------------------------------------------------------------

  async register(body: unknown): Promise<McpClientRegistrationResponse> {
    const parsed = parseMcpClientRegistration(body);
    if (!parsed.ok) throw oauthError(parsed.error);
    const { redirectUris, clientName, tokenEndpointAuthMethod, grantTypes } = parsed.data;
    const clientId = newMcpClientId();
    const secret = tokenEndpointAuthMethod === 'client_secret_post' ? newMcpClientSecret() : undefined;
    const client = await this.prisma.db.mcpClient.create({
      data: {
        clientId,
        clientName,
        redirectUris,
        tokenEndpointAuthMethod,
        clientSecretHash: secret ? mcpClientSecretHash(secret, this.env.HASH_SECRET) : null,
      },
    });
    this.logger.log({ msg: 'mcp.client_registered', clientId: client.id });
    return {
      client_id: clientId,
      ...(secret && { client_secret: secret, client_secret_expires_at: 0 as const }),
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: tokenEndpointAuthMethod,
      grant_types: grantTypes,
      response_types: ['code'],
      scope: MCP_SCOPE,
    };
  }

  // ------------------------------------------------------------------------------------------
  // authorize (MCP-01.3, MCP-01.4)
  // ------------------------------------------------------------------------------------------

  /**
   * Confere o cliente e o retorno primeiro (erro vira página: não se redireciona para um endereço
   * não confirmado); depois, o resto (erro volta ao cliente com `error`). Guarda o pedido no Redis
   * e manda a pessoa para a tela do web, sem os parâmetros crus na URL.
   */
  async authorize(query: Record<string, unknown>): Promise<AuthorizeOutcome> {
    const clientId = typeof query['client_id'] === 'string' ? query['client_id'] : undefined;
    const redirectUri = typeof query['redirect_uri'] === 'string' ? query['redirect_uri'] : undefined;
    const client = clientId && clientId.length <= 200 ? await this.findClient(clientId) : null;
    if (!client) return { kind: 'page', error: 'invalid_client' };
    if (!redirectUri || !client.redirectUris.some((uri) => mcpRedirectUriMatches(redirectUri, uri))) {
      return { kind: 'page', error: 'invalid_redirect_uri' };
    }

    const rawState = query['state'];
    const state = typeof rawState === 'string' && rawState.length <= 1_024 ? rawState : undefined;
    const back = (error: McpOAuthError): AuthorizeOutcome => ({
      kind: 'redirect',
      url: this.redirectBack(redirectUri, {
        error,
        error_description: MCP_OAUTH_ERROR_MESSAGES[error],
        state,
      }),
    });

    const parsed = McpAuthorizeQuery.safeParse(query);
    if (!parsed.success) {
      const fields = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
      if (fields.has('response_type')) return back('unsupported_response_type');
      if (fields.has('scope')) return back('invalid_scope');
      return back('invalid_request');
    }
    const data = parsed.data;
    if (!sameResource(data.resource, this.urls.resource)) return back('invalid_target');

    const id = newMcpRequestId();
    const stored: StoredAuthRequest = {
      clientId: client.id,
      clientName: client.clientName,
      redirectUri,
      ...(data.state !== undefined && { state: data.state }),
      codeChallenge: data.code_challenge,
      resource: this.urls.resource,
    };
    await this.redis.set(requestKey(id), JSON.stringify(stored), 'PX', MCP_TTL.authRequestMs);
    return { kind: 'redirect', url: this.urls.consent(id) };
  }

  /** `GET /api/v1/mcp/requests/:id`: dados da tela. MEMBER vê, mas não autoriza (MCP-01.3). */
  async view(auth: AccessTokenPayload, id: string): Promise<McpAuthRequestView> {
    const user = await this.sessionUser(auth);
    const stored = await this.readRequest(id);
    if (!stored) throw authRequestNotFound();
    const summary = mcpRedirectSummary([stored.redirectUri]);
    return {
      id,
      clientName: stored.clientName,
      redirectHost: summary.hosts[0] ?? '',
      loopbackOnly: summary.loopbackOnly,
      user: { name: user.name, agencyRole: user.agencyRole },
      canAuthorize: canHoldMcpConnection(user),
    };
  }

  /** "Autorizar": grava a autorização e o código (uso único, 10 min) e devolve o retorno. */
  async approve(auth: AccessTokenPayload, id: string): Promise<McpAuthDecisionResponse> {
    const user = await this.sessionUser(auth);
    if (!canHoldMcpConnection(user)) throw ownerOrAdminRequired();
    const stored = await this.takeRequest(id);
    const client = await this.prisma.db.mcpClient.findUnique({ where: { id: stored.clientId } });
    if (!client) throw authRequestNotFound();

    const code = newMcpCode();
    const now = new Date();
    // A agência já está no contexto (AuthIdentityGuard): é ela que o RLS confere.
    const authorizationId = await this.prisma.tenantTransaction(async (tx) => {
      const authorization = await tx.mcpAuthorization.create({
        data: { agencyId: user.agencyId, userId: user.id, clientId: client.id, scopes: [MCP_SCOPE] },
      });
      await tx.mcpAuthCode.create({
        data: {
          codeHash: mcpCodeHash(code, this.env.HASH_SECRET),
          authorizationId: authorization.id,
          agencyId: user.agencyId,
          codeChallenge: stored.codeChallenge,
          redirectUri: stored.redirectUri,
          resource: stored.resource,
          expiresAt: new Date(now.getTime() + MCP_TTL.authCodeMs),
        },
      });
      await tx.mcpClient.update({ where: { id: client.id }, data: { lastUsedAt: now } });
      await this.audit.record(
        {
          action: 'mcp.authorized',
          entity: 'mcp_authorization',
          entityId: authorization.id,
          data: { clientName: client.clientName },
        },
        tx,
      );
      return authorization.id;
    });
    this.logger.log({ msg: 'mcp.authorized', authorizationId, userId: user.id });
    return { redirectUrl: this.redirectBack(stored.redirectUri, { code, state: stored.state }) };
  }

  /** "Cancelar": nada é gravado; o cliente recebe `access_denied`. */
  async deny(auth: AccessTokenPayload, id: string): Promise<McpAuthDecisionResponse> {
    const user = await this.sessionUser(auth);
    if (!canHoldMcpConnection(user)) throw ownerOrAdminRequired();
    const stored = await this.takeRequest(id);
    return {
      redirectUrl: this.redirectBack(stored.redirectUri, {
        error: 'access_denied',
        error_description: MCP_OAUTH_ERROR_MESSAGES.access_denied,
        state: stored.state,
      }),
    };
  }

  // ------------------------------------------------------------------------------------------
  // token (MCP-01.4, MCP-01.5)
  // ------------------------------------------------------------------------------------------

  async token(body: unknown): Promise<McpTokenResponse> {
    const parsed = McpTokenBody.safeParse(body);
    if (!parsed.success) {
      const grantType = (body as Record<string, unknown> | undefined)?.['grant_type'];
      if (typeof grantType === 'string' && !(MCP_GRANT_TYPES as readonly string[]).includes(grantType)) {
        throw oauthError('unsupported_grant_type');
      }
      throw oauthError('invalid_request');
    }
    const input = parsed.data;
    const client = await this.authenticateClient(input.client_id, input.client_secret);
    const grant =
      input.grant_type === 'authorization_code'
        ? await this.exchangeCode(client, input.code, input.redirect_uri, input.code_verifier, input.resource)
        : await this.rotateRefresh(client, input.refresh_token, input.resource);
    if (!grant.ok) throw oauthError(grant.error);
    return grant.response;
  }

  private async exchangeCode(
    client: McpClient,
    code: string,
    redirectUri: string,
    verifier: string,
    resource: string | undefined,
  ): Promise<Grant> {
    const codeHash = mcpCodeHash(code, this.env.HASH_SECRET);
    const found = await this.prisma.db.mcpAuthCode.findUnique({
      where: { codeHash },
      select: { agencyId: true },
    });
    if (!found) return refuse();
    return runInTenant({ agencyId: found.agencyId }, () =>
      this.prisma.tenantTransaction(async (tx) => {
        // Trava o código: duas trocas juntas rodam em fila, e a segunda vê o código já usado.
        await tx.$queryRaw`SELECT code_hash FROM mcp_auth_codes WHERE code_hash = ${codeHash} FOR UPDATE`;
        const row = await tx.mcpAuthCode.findUnique({
          where: { codeHash },
          include: { authorization: true },
        });
        if (!row) return refuse();
        const { authorization } = row;
        if (row.usedAt) {
          // RFC 6749, seção 4.1.2: código reapresentado derruba o que saiu dele.
          await this.reuseDetected(tx, authorization.id, 'AUTH_CODE');
          return refuse();
        }
        // Uso único em qualquer caso: tentativa errada também gasta o código.
        await tx.mcpAuthCode.update({ where: { codeHash }, data: { usedAt: new Date() } });
        const valid =
          row.expiresAt > new Date() &&
          authorization.clientId === client.id &&
          authorization.revokedAt === null &&
          redirectUri === row.redirectUri &&
          sameResource(resource, row.resource) &&
          pkceMatches(verifier, row.codeChallenge);
        if (!valid || !(await this.holderStillEligible(tx, authorization))) return refuse();
        return { ok: true, response: await this.issue(tx, authorization, randomUUID(), client.id) };
      }),
    );
  }

  private async rotateRefresh(
    client: McpClient,
    token: string,
    resource: string | undefined,
  ): Promise<Grant> {
    if (mcpTokenKindOf(token) !== 'REFRESH') return refuse();
    const tokenHash = mcpTokenHash(token, this.env.HASH_SECRET);
    const found = await this.prisma.db.mcpToken.findUnique({
      where: { tokenHash },
      select: { agencyId: true, kind: true },
    });
    if (!found || found.kind !== 'REFRESH') return refuse();
    return runInTenant({ agencyId: found.agencyId }, () =>
      this.prisma.tenantTransaction(async (tx) => {
        await tx.$queryRaw`SELECT token_hash FROM mcp_tokens WHERE token_hash = ${tokenHash} FOR UPDATE`;
        const row = await tx.mcpToken.findUnique({ where: { tokenHash }, include: { authorization: true } });
        if (!row) return refuse();
        const { authorization } = row;
        // Token de outro cliente: recusa sem derrubar a conexão de quem é o dono.
        if (authorization.clientId !== client.id) return refuse();
        if (row.usedAt) {
          await this.reuseDetected(tx, authorization.id, 'REFRESH_TOKEN');
          return refuse();
        }
        if (row.expiresAt <= new Date() || authorization.revokedAt !== null) return refuse();
        if (!sameResource(resource, this.urls.resource)) return refuse('invalid_target');
        if (!(await this.holderStillEligible(tx, authorization))) return refuse();
        await tx.mcpToken.update({ where: { tokenHash }, data: { usedAt: new Date() } });
        return { ok: true, response: await this.issue(tx, authorization, row.familyId, client.id) };
      }),
    );
  }

  /** MCP-01.5: reuso revoga a autorização inteira (e com ela a família). */
  private async reuseDetected(tx: TenantTx, authorizationId: string, kind: 'AUTH_CODE' | 'REFRESH_TOKEN') {
    const active = await tx.mcpAuthorization.findFirst({
      where: { id: authorizationId, revokedAt: null },
      select: { id: true },
    });
    await this.audit.record(
      {
        action: 'mcp.token_reuse_detected',
        entity: 'mcp_authorization',
        entityId: authorizationId,
        data: { kind },
      },
      tx,
    );
    if (active) await revokeMcpAuthorizations(tx, this.audit, [active.id], 'token_reuse');
    this.logger.warn({ msg: 'mcp.token_reuse_detected', authorizationId, kind });
  }

  /** Quem autorizou continua ativo e OWNER ou ADMIN (MCP-01.6); senão a conexão cai. */
  private async holderStillEligible(
    tx: TenantTx,
    authorization: { id: string; userId: string; agencyId: string },
  ): Promise<boolean> {
    const user = await tx.user.findFirst({
      where: { id: authorization.userId, agencyId: authorization.agencyId },
      select: { active: true, agencyRole: true },
    });
    if (user && canHoldMcpConnection(user)) return true;
    await revokeMcpAuthorizations(tx, this.audit, [authorization.id], 'user_ineligible', { system: true });
    return false;
  }

  private async issue(
    tx: TenantTx,
    authorization: { id: string; agencyId: string },
    familyId: string,
    clientId: string,
  ): Promise<McpTokenResponse> {
    const now = Date.now();
    const accessToken = newMcpToken('ACCESS');
    const refreshToken = newMcpToken('REFRESH');
    const base = { authorizationId: authorization.id, agencyId: authorization.agencyId, familyId };
    await tx.mcpToken.createMany({
      data: [
        {
          ...base,
          tokenHash: mcpTokenHash(accessToken, this.env.HASH_SECRET),
          kind: 'ACCESS',
          expiresAt: new Date(now + MCP_TTL.accessTokenMs),
        },
        {
          ...base,
          tokenHash: mcpTokenHash(refreshToken, this.env.HASH_SECRET),
          kind: 'REFRESH',
          expiresAt: new Date(now + MCP_TTL.refreshTokenMs),
        },
      ],
    });
    await tx.mcpClient.update({ where: { id: clientId }, data: { lastUsedAt: new Date(now) } });
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(MCP_TTL.accessTokenMs / 1000),
      refresh_token: refreshToken,
      scope: MCP_SCOPE,
    };
  }

  // ------------------------------------------------------------------------------------------
  // revoke (RFC 7009)
  // ------------------------------------------------------------------------------------------

  /**
   * Token desconhecido, vencido ou de outro cliente responde 200 do mesmo jeito (RFC 7009,
   * seção 2.2). Renovação revoga a conexão; acesso apaga só aquele token.
   */
  async revoke(body: unknown): Promise<void> {
    const parsed = McpRevokeBody.safeParse(body);
    if (!parsed.success) throw oauthError('invalid_request');
    const { token, client_id: clientId, client_secret: clientSecret } = parsed.data;
    const client = clientId ? await this.authenticateClient(clientId, clientSecret) : null;
    const kind = mcpTokenKindOf(token);
    if (!kind) return;
    const tokenHash = mcpTokenHash(token, this.env.HASH_SECRET);
    const row = await this.prisma.db.mcpToken.findUnique({
      where: { tokenHash },
      select: { agencyId: true, kind: true, authorizationId: true },
    });
    if (!row || row.kind !== kind) return;
    await runInTenant({ agencyId: row.agencyId }, () =>
      this.prisma.tenantTransaction(async (tx) => {
        const authorization = await tx.mcpAuthorization.findFirst({
          where: { id: row.authorizationId, revokedAt: null },
          select: { id: true, clientId: true },
        });
        if (!authorization || (client && authorization.clientId !== client.id)) return;
        if (kind === 'REFRESH') {
          await revokeMcpAuthorizations(tx, this.audit, [authorization.id], 'revoke_endpoint');
        } else {
          await tx.mcpToken.deleteMany({ where: { tokenHash } });
        }
      }),
    );
  }

  // ------------------------------------------------------------------------------------------
  // apoio
  // ------------------------------------------------------------------------------------------

  /** Só o formato que `newMcpClientId` gera chega ao banco (texto com `\0` nem é consultável). */
  private async findClient(clientId: string): Promise<McpClient | null> {
    if (!isMcpClientId(clientId)) return null;
    return this.prisma.db.mcpClient.findUnique({ where: { clientId } });
  }

  /** `none` só identifica; `client_secret_post` exige o segredo (comparado pelo HMAC). */
  private async authenticateClient(clientId: string, secret: string | undefined): Promise<McpClient> {
    const client = await this.findClient(clientId);
    if (!client) throw oauthError('invalid_client', HttpStatus.UNAUTHORIZED);
    if (client.tokenEndpointAuthMethod === 'client_secret_post') {
      const expected = client.clientSecretHash ?? '';
      const given = secret ? mcpClientSecretHash(secret, this.env.HASH_SECRET) : '';
      if (!secret || !safeEqual(given, expected)) throw oauthError('invalid_client', HttpStatus.UNAUTHORIZED);
    }
    return client;
  }

  /** O papel do access token pode ter até 15 min: relido do banco a cada decisão. */
  private async sessionUser(auth: AccessTokenPayload) {
    const user = await this.prisma.db.user.findFirst({
      where: { id: auth.sub, agencyId: auth.agencyId, active: true },
      select: { id: true, agencyId: true, name: true, agencyRole: true, active: true },
    });
    if (!user) throw unauthorized();
    return user;
  }

  private async readRequest(id: string): Promise<StoredAuthRequest | null> {
    const raw = await this.redis.get(requestKey(id));
    return raw ? (JSON.parse(raw) as StoredAuthRequest) : null;
  }

  /** Uso único: a primeira decisão apaga o pedido (`GETDEL` é atômico). */
  private async takeRequest(id: string): Promise<StoredAuthRequest> {
    const raw = await this.redis.getdel(requestKey(id));
    if (!raw) throw authRequestNotFound();
    return JSON.parse(raw) as StoredAuthRequest;
  }

  private redirectBack(redirectUri: string, params: Record<string, string | undefined>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    return url.toString();
  }
}
