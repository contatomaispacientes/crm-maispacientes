import { createHmac } from 'node:crypto';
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

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Código TOTP atual (RFC 6238: HMAC-SHA1, 6 dígitos, 30 s), como o app autenticador. */
export function totpCode(secretBase32: string, now = Date.now()): string {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of secretBase32) {
    value = ((value << 5) | BASE32.indexOf(char)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const mac = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Último passo TOTP (30 s) usado pelo OWNER neste processo (os arquivos rodam em série, num worker). */
let lastOwnerStep = -1;

/**
 * Código do OWNER num passo ainda não usado: a api recusa repetir o passo (`totp_last_step`), e dois
 * arquivos que entram como OWNER com menos de 30 s de distância caíam em "Código inválido ou já usado".
 */
export async function freshOwnerCode(): Promise<string> {
  const stepOf = (now: number) => Math.floor(now / 30_000);
  if (stepOf(Date.now()) <= lastOwnerStep) {
    await new Promise((resolve) => setTimeout(resolve, (lastOwnerStep + 1) * 30_000 - Date.now() + 250));
  }
  const now = Date.now();
  lastOwnerStep = stepOf(now);
  return totpCode(E2E.ownerTotpSecret, now);
}

/** Entra como o OWNER do E2E: senha e depois o código de 6 números (2 etapas obrigatórias). */
export async function loginOwner(page: Page, redirect: string): Promise<void> {
  await page.goto(`/login?redirect=${encodeURIComponent(redirect)}`);
  await page.getByLabel('E-mail').fill(E2E.ownerEmail);
  await page.getByLabel('Senha', { exact: true }).fill(E2E.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByLabel('Código de 6 números').fill(await freshOwnerCode());
  await page.getByRole('button', { name: 'Confirmar' }).click();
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
