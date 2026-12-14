import type { Browser, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { E2E } from '../fixtures/constants';

let ipCounter = Math.floor(Math.random() * 200);

/**
 * Contexto com um IP de cliente próprio (TEST-NET-3), repassado pelo proxy do `vite preview`
 * como `X-Forwarded-For` (a api confia no proxy local). Cada abertura do app chama
 * `/auth/refresh`, que sem e-mail conta por IP (5/min, ADR-003): um IP por contexto simula
 * clientes distintos sem afrouxar o limite.
 */
export async function newClient(browser: Browser): Promise<Page> {
  ipCounter = (ipCounter % 250) + 1;
  const context = await browser.newContext({
    extraHTTPHeaders: { 'X-Forwarded-For': `203.0.113.${ipCounter}` },
  });
  return context.newPage();
}

/** Entra como MEMBER (sem 2 etapas) e cai em `redirect` sem recarregar a página. */
export async function login(page: Page, email: string, redirect: string): Promise<void> {
  await page.goto(`/login?redirect=${encodeURIComponent(redirect)}`);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill(E2E.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/**
 * Navega dentro do SPA (sem recarregar, sem novo refresh): o roteador do React Router escuta o
 * `popstate` e lê a URL nova.
 */
export async function spaGoto(page: Page, path: string): Promise<void> {
  await page.evaluate((target) => {
    window.history.pushState({}, '', target);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, path);
  await expect(page).toHaveURL(new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `AAAA-MM-DD` a partir do primeiro dia do mês (`AAAA-MM-01`) e do dia. */
export const dayOf = (month: string, day: number) => `${month.slice(0, 8)}${pad(day)}`;

/** `AAAA-MM-DD` → `dd/mm/aaaa`, como no rótulo das células. */
export const brDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

/** Célula do dia na visão Mês (rótulo "Sexta-feira, 10/01/2027[, N posts]"). */
export const dayCell = (page: Page, date: string) =>
  page.getByRole('gridcell', { name: new RegExp(`^[^,]+, ${brDate(date).replace(/\//g, '\\/')}(,|$)`) });

export const calendarPath = (locationId: string, view: 'mes' | 'lista', date: string) =>
  `/l/${locationId}/calendario?visao=${view}&data=${date}`;
