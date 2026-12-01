import argon2 from 'argon2';

/**
 * Hash de senha (FND-NF2): argon2id com os parâmetros padrão da lib (64 MiB, acima do mínimo de
 * 19 MiB do design). O hash guarda os próprios parâmetros, então mudar o padrão não invalida nada.
 */
export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}
