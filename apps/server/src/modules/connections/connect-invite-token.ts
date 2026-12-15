/**
 * Token do convite ao cliente (design, Regra 9; ADR-017). O formato é comum ao link de aprovação
 * (spec 08) e vive em `common/security/tenant-token.ts`; aqui ficam os nomes do convite.
 */
export {
  buildTenantToken as buildInviteToken,
  hashTokenSecret as hashInviteSecret,
  parseTenantToken as parseInviteToken,
  type TenantTokenParts as InviteTokenParts,
} from '../../common/security/tenant-token';
