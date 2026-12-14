import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Arquivo de vida por contêiner, lido pelo healthcheck do Compose (`/tmp` é tmpfs na produção).
 * Mtime recente = o processo está de pé e o último ciclo falou com o Redis. Por contêiner, ao
 * contrário da chave no Redis, que o processo antigo ainda deixa fresca durante o deploy.
 */
export const livenessFile = (name: 'worker' | 'scheduler') => join(tmpdir(), `crm-${name}-alive`);

/** Nunca rejeita: falhar ao gravar só deixa o healthcheck acusar. */
export function touchLiveness(name: 'worker' | 'scheduler'): Promise<void> {
  return writeFile(livenessFile(name), new Date().toISOString()).catch(() => undefined);
}
