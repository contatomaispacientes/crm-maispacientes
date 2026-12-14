import { execSync } from 'node:child_process';
import { ROOT, serverEnv } from './env';

/**
 * Aplica as migrations pendentes e grava os dados do E2E (fixtures/db-setup.ts), que escreve
 * `e2e/.e2e-data.json` (caminho relativo ao apps/server: sem espaços na linha de comando).
 */
export default function globalSetup() {
  const env = { ...process.env, ...serverEnv() };
  const run = (command: string) =>
    execSync(`pnpm --filter @crmsociais/server exec ${command}`, { cwd: ROOT, env, stdio: 'inherit' });
  run('prisma migrate deploy');
  run('tsx ../../e2e/fixtures/db-setup.ts ../../e2e/.e2e-data.json');
}
