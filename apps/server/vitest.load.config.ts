import { defineConfig } from 'vitest/config';
import { typescriptDecorators } from './vitest.plugins';

/**
 * Teste de carga (spec 02, tarefa 18): o harness do caos sem quedas. Fora do `pnpm test`:
 * `pnpm test:load:publish` (build + este arquivo).
 */
export default defineConfig({
  plugins: [typescriptDecorators()],
  oxc: false,
  test: {
    include: ['test/load/**/*.load-spec.ts'],
    globalSetup: ['test/setup-containers.ts'],
    testTimeout: 60 * 60_000,
    hookTimeout: 10 * 60_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
