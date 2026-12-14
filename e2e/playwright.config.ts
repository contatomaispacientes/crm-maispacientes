import { defineConfig, devices } from '@playwright/test';
import { API_PORT, WEB_PORT, WEB_URL } from './fixtures/constants';
import { ROOT, serverEnv } from './fixtures/env';

/**
 * E2E do composer e do calendário (spec 03, tarefa 18; CMP-NF5). Pré-requisito: o Compose de dev
 * de pé (`docker compose -f infra/docker-compose.dev.yml up -d`). Sobe a api com `NODE_ENV=test`
 * (redes falsas) e o web pelo `vite preview` do build, cada um numa porta própria, sem disputar
 * com o `pnpm dev`. Ver docs/testes/e2e.md.
 */
const env = serverEnv();
const shell = (command: string) => ({ command, cwd: ROOT, timeout: 180_000 });

export default defineConfig({
  testDir: './tests',
  // Os fluxos dividem o banco de dev e a sessão: um de cada vez.
  workers: 1,
  fullyParallel: false,
  retries: process.env['CI'] ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  globalSetup: './fixtures/global-setup.ts',
  globalTeardown: './fixtures/global-teardown.ts',
  use: {
    baseURL: WEB_URL,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: [
    {
      ...shell(
        'pnpm --filter @crmsociais/server build && node --enable-source-maps apps/server/dist/main.api.js',
      ),
      url: `http://localhost:${API_PORT}/api/v1/health`,
      env,
      reuseExistingServer: !process.env['CI'],
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      ...shell(
        `pnpm --filter @crmsociais/web build && pnpm --filter @crmsociais/web exec vite preview --port ${WEB_PORT} --strictPort`,
      ),
      url: WEB_URL,
      env: { VITE_API_PROXY: `http://localhost:${API_PORT}` },
      reuseExistingServer: !process.env['CI'],
    },
  ],
});
