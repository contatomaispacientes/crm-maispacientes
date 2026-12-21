import { MCP_GRANT_TYPES, MCP_SCOPES, MCP_TOKEN_AUTH_METHODS, mcpConnectorUrl } from '@crmsociais/shared';

/** Caminho do servidor de autorização (o `issuer` é `APP_URL` + este caminho, RFC 8414). */
export const MCP_OAUTH_BASE = 'api/mcp-oauth';

/**
 * Rotas fora do prefixo `/api/v1` (seção 3.3): os metadados em `/.well-known` e o servidor de
 * autorização. Caminhos exatos, sem curinga, para nenhuma outra rota escapar do prefixo.
 */
export const MCP_AUTH_UNPREFIXED_ROUTES = [
  '.well-known/oauth-protected-resource/api/mcp',
  '.well-known/oauth-protected-resource',
  '.well-known/oauth-authorization-server/api/mcp-oauth',
  '.well-known/oauth-authorization-server',
  `${MCP_OAUTH_BASE}/register`,
  `${MCP_OAUTH_BASE}/authorize`,
  `${MCP_OAUTH_BASE}/token`,
  `${MCP_OAUTH_BASE}/revoke`,
] as const;

/** Endereços absolutos a partir de `APP_URL` (o mesmo domínio serve web e api pelo Caddy de borda). */
export function mcpOAuthUrls(appUrl: string) {
  const base = appUrl.replace(/\/+$/, '');
  const issuer = `${base}/${MCP_OAUTH_BASE}`;
  return {
    resource: mcpConnectorUrl(base),
    issuer,
    authorize: `${issuer}/authorize`,
    token: `${issuer}/token`,
    register: `${issuer}/register`,
    revoke: `${issuer}/revoke`,
    resourceMetadata: `${base}/.well-known/oauth-protected-resource/api/mcp`,
    /** Tela de consentimento do web (seção 3.6). */
    consent: (requestId: string) => `${base}/mcp/autorizar?pedido=${encodeURIComponent(requestId)}`,
  };
}

/** RFC 9728 (MCP-01.1). */
export function protectedResourceMetadata(appUrl: string) {
  const urls = mcpOAuthUrls(appUrl);
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'CRM Sociais',
  };
}

/** RFC 8414 (MCP-01.1). Sem CIMD nesta entrega (ADR-030): o Claude usa o registro dinâmico. */
export function authorizationServerMetadata(appUrl: string) {
  const urls = mcpOAuthUrls(appUrl);
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: [...MCP_GRANT_TYPES],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [...MCP_TOKEN_AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...MCP_TOKEN_AUTH_METHODS],
    scopes_supported: [...MCP_SCOPES],
  };
}
