import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Desde o Vitest 4 o dist não é excluído por padrão: testes só em src.
    include: ['src/**/*.test.ts'],
  },
});
