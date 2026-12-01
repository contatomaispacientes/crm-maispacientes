import { describe, expect, it } from 'vitest';
import { SecretCipher } from './secret-cipher';

const cipher = new SecretCipher({ TOKEN_ENCRYPTION_KEY: 'a1'.repeat(32) });
const PLAIN = 'JBSWY3DPEHPK3PXP';

/** Troca um bit de uma das partes `v1.iv.tag.texto`. */
function tamper(sealed: string, part: 1 | 2 | 3): string {
  const parts = sealed.split('.');
  const bytes = Buffer.from(parts[part]!, 'base64url');
  bytes[0] = bytes[0]! ^ 1;
  parts[part] = bytes.toString('base64url');
  return parts.join('.');
}

describe('[FND-03.5][FND-NF3] cifra AES-256-GCM dos segredos', () => {
  it('[FND-03.5] cifra e decifra, com a versão da chave e sem o texto em claro', () => {
    const sealed = cipher.encrypt(PLAIN);
    expect(sealed).toMatch(/^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/);
    expect(sealed).not.toContain(PLAIN);
    expect(cipher.decrypt(sealed)).toBe(PLAIN);
  });

  it('[FND-NF3] IV aleatório: o mesmo texto gera cifrados diferentes', () => {
    expect(cipher.encrypt(PLAIN)).not.toBe(cipher.encrypt(PLAIN));
  });

  it.each([
    ['IV', 1],
    ['etiqueta de autenticação', 2],
    ['texto cifrado', 3],
  ] as const)('[FND-NF3] adulteração do %s é detectada', (_name, part) => {
    expect(() => cipher.decrypt(tamper(cipher.encrypt(PLAIN), part))).toThrow();
  });

  it('[FND-NF3] etiqueta truncada é recusada', () => {
    const [version, iv, tag, data] = cipher.encrypt(PLAIN).split('.');
    const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => cipher.decrypt([version, iv, short, data].join('.'))).toThrow();
  });

  it('[FND-NF3] outra chave não abre', () => {
    const other = new SecretCipher({ TOKEN_ENCRYPTION_KEY: 'b2'.repeat(32) });
    expect(() => other.decrypt(cipher.encrypt(PLAIN))).toThrow();
  });

  it.each(['', 'texto-solto', 'v2.aaaa.bbbb.cccc', 'v1.aaaa.bbbb'])(
    '[FND-NF3] formato ou versão desconhecida: "%s"',
    (sealed) => {
      expect(() => cipher.decrypt(sealed)).toThrow();
    },
  );
});
