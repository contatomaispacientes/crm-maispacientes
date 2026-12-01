import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const serverRoot = path.resolve(__dirname, '..');

/** Roda um entrypoint de verdade (via tsx) com o ambiente dado, sem herdar o .env de quem testa. */
function runEntrypoint(file: string, env: Record<string, string>) {
  const base: Record<string, string> = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    const value = process.env[key];
    if (value !== undefined) base[key] = value;
  }
  return spawnSync(process.execPath, ['--import', 'tsx', path.join('src', file)], {
    cwd: serverRoot,
    env: { ...base, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

// Cada caso sobe um processo Node com tsx: sob a carga da suíte passa dos 5 s padrão.
describe('[FND-01.4] processo não sobe com ambiente inválido', { timeout: 60_000 }, () => {
  for (const file of ['main.api.ts', 'main.worker.ts', 'main.scheduler.ts']) {
    it(`[FND-01.4] ${file}: sai com código 1 listando só os nomes das variáveis`, () => {
      const result = runEntrypoint(file, {
        DATABASE_URL: 'senha-secreta-no-lugar-errado',
        NODE_ENV: 'staging',
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Variáveis de ambiente inválidas');
      expect(result.stderr).toContain('DATABASE_URL');
      expect(result.stderr).toContain('REDIS_URL');
      expect(result.stderr).toContain('NODE_ENV');
      expect(result.stderr + result.stdout).not.toContain('senha-secreta-no-lugar-errado');
    });
  }
});
