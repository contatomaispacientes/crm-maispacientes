import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { MCP_TOKEN_PREFIX, type McpTokenKind } from '@crmsociais/shared';
import { hmacHex } from '../../common/security/hmac';

/**
 * Segredos do conector (MCP-01.4 a MCP-01.6, ADR-030): 32 bytes aleatórios em base64url. O banco
 * guarda só o HMAC, com um prefixo por uso para o mesmo texto nunca bater entre usos.
 */
const random = () => randomBytes(32).toString('base64url');

/** Token opaco: `crm_mcp_` (acesso) ou `crm_mcpr_` (renovação) + 43 caracteres. */
export const newMcpToken = (kind: McpTokenKind) => `${MCP_TOKEN_PREFIX[kind]}${random()}`;
export const newMcpCode = () => random();
export const newMcpRequestId = () => random();
export const newMcpClientId = () => `mcpc_${randomBytes(18).toString('base64url')}`;
/** `client_id` no formato emitido (`mcpc_` + 18 bytes em base64url). */
export const isMcpClientId = (value: string) => /^mcpc_[A-Za-z0-9_-]{24}$/.test(value);
export const newMcpClientSecret = () => `mcps_${random()}`;

/** Tamanho exato de um token emitido (prefixo + 43): o resto nem chega a ser consultado. */
export function mcpTokenKindOf(token: string): McpTokenKind | null {
  // `crm_mcpr_` começa com `crm_mcp`: o de renovação é conferido primeiro.
  if (token.startsWith(MCP_TOKEN_PREFIX.REFRESH) && token.length === MCP_TOKEN_PREFIX.REFRESH.length + 43) {
    return 'REFRESH';
  }
  if (token.startsWith(MCP_TOKEN_PREFIX.ACCESS) && token.length === MCP_TOKEN_PREFIX.ACCESS.length + 43) {
    return 'ACCESS';
  }
  return null;
}

/** `mcp_tokens.token_hash`. Os testes das ferramentas gravam tokens direto no banco com este HMAC. */
export const mcpTokenHash = (token: string, secret: string) => hmacHex(`mcp-token:${token}`, secret);
export const mcpCodeHash = (code: string, secret: string) => hmacHex(`mcp-code:${code}`, secret);
export const mcpClientSecretHash = (value: string, secret: string) => hmacHex(`mcp-client:${value}`, secret);

/** Comparação em tempo constante de dois textos (hashes em hex ou desafios PKCE). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** PKCE `S256` (RFC 7636, seção 4.6): base64url(SHA-256(verificador)) igual ao desafio. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return safeEqual(computed, challenge);
}
