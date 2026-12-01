import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';

const ALGORITHM = 'aes-256-gcm';
/** Versão da chave atual. Uma rotação futura acrescenta `v2` e continua abrindo o que é `v1`. */
const KEY_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Cifra dos segredos que precisam voltar em claro (TOTP e, depois, tokens OAuth): AES-256-GCM,
 * IV aleatório por valor, chave só no ambiente (FND-NF3). Formato: `v1.iv.tag.texto`.
 */
@Injectable()
export class SecretCipher {
  private readonly key: Buffer;

  constructor(@Inject(ENV) env: Pick<Env, 'TOKEN_ENCRYPTION_KEY'>) {
    this.key = Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'hex');
  }

  encrypt(plain: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const parts = [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url'));
    return [KEY_VERSION, ...parts].join('.');
  }

  /** Lança se o valor foi adulterado, veio de outra chave ou tem formato desconhecido. */
  decrypt(sealed: string): string {
    const [version, ...parts] = sealed.split('.');
    const [iv, tag, data] = parts.map((part) => Buffer.from(part, 'base64url'));
    if (version !== KEY_VERSION || parts.length !== 3 || !iv || !tag || !data) {
      throw new Error('Segredo cifrado em formato desconhecido');
    }
    // `authTagLength`: sem isto o Node aceita uma etiqueta truncada, bem mais fácil de forjar.
    const decipher = createDecipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }
}
