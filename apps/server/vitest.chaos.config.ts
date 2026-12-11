import { defineConfig } from 'vitest/config';
import { typescriptDecorators } from './vitest.plugins';

/**
 * Teste de caos (spec 02, tarefa 17): processos de verdade a partir do build, Postgres e Redis em
 * contêiner. Fora do `pnpm test`: `pnpm test:chaos` (build + este arquivo).
 */
export default defineConfig({
  plugins: [typescriptDecorators()],
  oxc: false,
  test: {
    include: ['test/chaos/**/*.chaos-spec.ts'],
    globalSetup: ['test/setup-containers.ts'],
    testTimeout: 40 * 60_000,
    hookTimeout: 10 * 60_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
