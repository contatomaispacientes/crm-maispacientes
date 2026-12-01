import { createHash, randomBytes } from 'node:crypto';

export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;

/** 32 bytes em base64url (43 caracteres). Só existe no e-mail e no job que o envia. */
export const newInviteToken = () => randomBytes(32).toString('base64url');

/** No banco só o SHA-256 (data-model). O token tem 256 bits: não precisa de sal nem de HMAC. */
export const hashInviteToken = (token: string) => createHash('sha256').update(token).digest('hex');
