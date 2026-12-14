// ESLint do monorepo inteiro. As três regras de segurança abaixo são exigidas pelo
// ADR-004 (SQL injection) e pelo ADR-002 (cliente sem RLS só no scheduler) e têm
// teste próprio em tooling/lint-rules.test.mjs.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const UNSAFE_SQL = 'Proibido (ADR-004): monta SQL como texto. Use $queryRaw/$executeRaw com template tag.';
const PRISMA_RAW = 'Proibido (ADR-004): Prisma.raw injeta texto sem parâmetro. Use Prisma.sql com valores.';
const SYSTEM_CLIENT =
  'Proibido (ADR-002): o cliente Prisma sem RLS só pode ser usado em modules/scheduling e modules/health.';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/generated/**',
      'graphify-out/**',
      'e2e/playwright-report/**',
      'e2e/test-results/**',
      '.claude/worktrees/**',
      // Testadas à parte, com ignore desligado, por tooling/lint-rules.test.mjs.
      'tooling/eslint-fixtures/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },
  {
    files: ['**/*.{ts,tsx,mts,cts,js,mjs,cjs}'],
    rules: {
      // FND-08.3: cobre obj.x, obj['x'] e desestruturação.
      'no-restricted-properties': [
        'error',
        { property: '$queryRawUnsafe', message: UNSAFE_SQL },
        { property: '$executeRawUnsafe', message: UNSAFE_SQL },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "MemberExpression[object.name='Prisma'][property.name='raw']", message: PRISMA_RAW },
        { selector: "MemberExpression[object.name='Prisma'][property.value='raw']", message: PRISMA_RAW },
      ],
      // FND-06.6: liberado só nas pastas do override abaixo.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)system-prisma\\.service(\\.(js|ts))?$',
              message: SYSTEM_CLIENT,
            },
          ],
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['**/src/modules/scheduling/**', '**/src/modules/health/**', '**/src/prisma/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  // Web: navegador e regras de hooks do React.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
);
