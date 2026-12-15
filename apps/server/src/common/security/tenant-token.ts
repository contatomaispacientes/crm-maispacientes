import { createHash, randomBytes } from 'node:crypto';

/**
 * Token público com o tenant dentro (ADR-017): `b64url(agencyId).b64url(locationId).segredo`. Usado
 * pelo convite de conexão (spec 01) e pelo link de aprovação (spec 08). Os ids não são segredo:
 * servem para abrir o contexto do RLS antes de procurar o hash. O segredo tem 32 bytes (256 bits)
 * e só aparece na resposta da criação; no banco fica só o SHA-256 dele.
 */
export interface TenantTokenParts {
  agencyId: string;
  locationId: string;
  secret: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

const uuidToB64 = (uuid: string) => Buffer.from(uuid.replace(/-/g, ''), 'hex').toString('base64url');

/** Só a forma canônica: outra grafia do mesmo id (bits finais diferentes) não vale. */
function b64ToUuid(part: string): string | null {
  const hex = Buffer.from(part, 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return uuidToB64(uuid) === part ? uuid : null;
}

/** SHA-256 do segredo, em hex. 256 bits de entropia dispensam sal e HMAC (como o convite de usuário). */
export const hashTokenSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

export function buildTenantToken(agencyId: string, locationId: string) {
  if (!UUID.test(agencyId) || !UUID.test(locationId)) throw new Error('tenant_token_invalid_ids');
  const secret = randomBytes(32).toString('base64url');
  return {
    token: `${uuidToB64(agencyId)}.${uuidToB64(locationId)}.${secret}`,
    secretHash: hashTokenSecret(secret),
  };
}

/** `null` para qualquer token fora do formato; quem chama responde com o seu erro de token inválido. */
export function parseTenantToken(token: string): TenantTokenParts | null {
  const match = TOKEN.exec(token);
  if (!match) return null;
  const agencyId = b64ToUuid(match[1]!);
  const locationId = b64ToUuid(match[2]!);
  if (!agencyId || !locationId) return null;
  return { agencyId, locationId, secret: match[3]! };
}
