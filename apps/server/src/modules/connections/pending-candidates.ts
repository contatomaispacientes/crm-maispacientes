/**
 * Candidatos de um grant `PENDING`, cifrados em `social_grants.pending_candidates_enc` (design,
 * Regra 2): a confirmação não chama a rede de novo e os tokens de Página não ficam em claro.
 */
import {
  SOCIAL_ACCOUNT_TYPES,
  SOCIAL_PLATFORMS,
  type SocialAccountType,
  type SocialPlatform,
  z,
} from '@crmsociais/shared';
import type { SecretCipher } from '../../common/security/secret-cipher';

export interface PendingCandidate {
  platform: SocialPlatform;
  type: SocialAccountType;
  externalId: string;
  name: string;
  username: string | null;
  /** Cópia da foto no storage (`locations/{locationId}/oauth/{grantId}/{n}`), ou `null`. */
  pictureKey: string | null;
  /** Token próprio do ativo (Página do Facebook); `null` usa o do grant. */
  accessToken: string | null;
  /** `null` = elegível; senão o motivo e a instrução (CON-02.4). */
  ineligibleReason: string | null;
}

const PendingCandidateSchema = z.strictObject({
  platform: z.enum(SOCIAL_PLATFORMS),
  type: z.enum(SOCIAL_ACCOUNT_TYPES),
  externalId: z.string(),
  name: z.string(),
  username: z.string().nullable(),
  pictureKey: z.string().nullable(),
  accessToken: z.string().nullable(),
  ineligibleReason: z.string().nullable(),
});
const PendingCandidatesSchema = z.array(PendingCandidateSchema);

export const sealCandidates = (cipher: SecretCipher, candidates: PendingCandidate[]) =>
  cipher.encrypt(JSON.stringify(candidates));

export const openCandidates = (cipher: SecretCipher, sealed: string): PendingCandidate[] =>
  PendingCandidatesSchema.parse(JSON.parse(cipher.decrypt(sealed)));

/** Prefixo das fotos dos candidatos de um grant. */
export const pendingPicturePrefix = (locationId: string, grantId: string) =>
  `locations/${locationId}/oauth/${grantId}/`;
