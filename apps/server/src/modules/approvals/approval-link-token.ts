import { buildTenantToken, hashTokenSecret, parseTenantToken } from '../../common/security/tenant-token';

/**
 * Token do link de aprovação (spec 08, seção 3.5): o mesmo formato do convite de conexão (ADR-017),
 * `b64url(agencyId).b64url(locationId).segredo`, com o SHA-256 do segredo no banco.
 */
export const buildApprovalLinkToken = buildTenantToken;
export const parseApprovalLinkToken = parseTenantToken;
export const hashApprovalLinkSecret = hashTokenSecret;

/** APR-03.2: só o fim do token fica visível depois da criação (`approval_links.token_hint`). */
export const approvalLinkTokenHint = (token: string) => token.slice(-4);
