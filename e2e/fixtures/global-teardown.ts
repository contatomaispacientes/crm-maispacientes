import { execSync } from 'node:child_process';
import { ROOT, serverEnv } from './env';

/** Apaga os posts do E2E do banco de dev (fixtures/db-setup.ts --clean). */
export default function globalTeardown() {
  execSync('pnpm --filter @crmsociais/server exec tsx ../../e2e/fixtures/db-setup.ts --clean', {
    cwd: ROOT,
    env: { ...process.env, ...serverEnv() },
    stdio: 'inherit',
  });
}
