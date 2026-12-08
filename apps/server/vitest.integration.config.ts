import { defineConfig } from 'vitest/config';
import { typescriptDecorators } from './vitest.plugins';

/** Integração: Postgres e Redis reais via Testcontainers (precisa de Docker). */
export default defineConfig({
  plugins: [typescriptDecorators()],
  oxc: false,
  test: {
    include: ['test/**/*.int-spec.ts'],
    globalSetup: ['test/setup-containers.ts'],
    setupFiles: ['test/block-social-network.ts'],
    testTimeout: 30_000,
    hookTimeout: 180_000,
    pool: 'forks',
    // Os arquivos compartilham o mesmo banco e Redis: um por vez.
    fileParallelism: false,
  },
});
