import { defineConfig } from 'vitest/config';
import { typescriptDecorators } from './vitest.plugins';

/** Testes unitários: sem Docker, ao lado do código (src/**\/*.spec.ts). */
export default defineConfig({
  plugins: [typescriptDecorators()],
  oxc: false,
  test: {
    include: ['src/**/*.spec.ts'],
    setupFiles: ['test/block-social-network.ts'],
  },
});
