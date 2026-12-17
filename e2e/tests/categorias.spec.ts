/**
 * Categorias e tags no navegador (spec 12, tarefa 7): criar categoria e tag na tela "Categorias e
 * tags", marcar um post salvo no composer, filtrar o calendário pela categoria e ver o "Desempenho
 * por" das Estatísticas. Sub-conta própria ("E2E Categorias", só o Facebook falso), um só login e
 * uma só aba, em série. Screenshots em `E2E_SCREENSHOTS` (padrão: test-results).
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { calendarPath, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.labelsLocationId;
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'categorias-screenshots');
const STAMP = Date.now();
const CATEGORY = `Dica E2E ${STAMP}`;
const TAG = `cardio-${STAMP}`;
let page: Page;
let data: E2EData;

const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

test.beforeAll(async ({ browser }) => {
  data = readData();
  page = await newClient(browser);
  await login(page, E2E.labelsEmail, `/l/${LOCATION}/calendario`);
});

test.afterAll(async () => {
  await page.context().close();
});

test('[CAT-01.1] [CAT-02.1] cria a categoria e a tag na tela "Categorias e tags"', async () => {
  await page.getByRole('link', { name: 'Categorias e tags', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/categorias$`));
  await expect(page.getByRole('heading', { name: 'Categorias e tags', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Nova categoria' }).first().click();
  const categoryDialog = page.getByRole('dialog', { name: 'Nova categoria' });
  await categoryDialog.getByLabel('Nome').fill(CATEGORY);
  await categoryDialog.getByText('Verde', { exact: true }).click();
  await categoryDialog.getByRole('button', { name: 'Criar categoria' }).click();
  await expect(categoryDialog).toBeHidden();
  const categories = page.getByRole('region', { name: 'Categorias' });
  await expect(categories.getByRole('row', { name: new RegExp(CATEGORY) })).toBeVisible();

  await page.getByRole('button', { name: 'Nova tag' }).first().click();
  const tagDialog = page.getByRole('dialog', { name: 'Nova tag' });
  await tagDialog.getByLabel('Nome').fill(`#${TAG}`);
  await tagDialog.getByRole('button', { name: 'Criar tag' }).click();
  await expect(tagDialog).toBeHidden();
  // O "#" do começo sai do nome (CAT-02.1).
  const tags = page.getByRole('region', { name: 'Tags' });
  await expect(tags.getByRole('row', { name: new RegExp(TAG) })).toBeVisible();
  await expect(tags.getByText(`#${TAG}`)).toHaveCount(0);
  await shot('01-categorias-e-tags');
});

test('[CAT-03.1] marca o post salvo no composer com a categoria e a tag', async () => {
  await spaGoto(page, `/l/${LOCATION}/posts/${data.labels.marked.id}`);
  const section = page.getByRole('region', { name: 'Categoria e tags' });
  await expect(section).toBeVisible();
  const select = section.getByLabel('Categoria', { exact: true });
  await expect(select.locator('option', { hasText: CATEGORY })).toHaveCount(1);
  await select.selectOption({ label: CATEGORY });
  await expect(section.getByRole('status')).toHaveText('Categoria e tags salvas.');

  const tagsInput = section.getByLabel('Tags', { exact: true });
  await tagsInput.fill(TAG);
  await tagsInput.press('Enter');
  await expect(section.getByRole('list', { name: 'Tags escolhidas' })).toContainText(TAG);
  await expect(section.getByRole('status')).toHaveText('Categoria e tags salvas.');
  await shot('02-composer-marcacao');
});

test('[CAT-04.2] filtrar o calendário pela categoria mostra só o post marcado', async () => {
  const day = `${data.monthA.slice(0, 8)}06`;
  await spaGoto(page, calendarPath(LOCATION, 'lista', day));
  const table = page.getByRole('table', { name: 'Posts' });
  await expect(table.getByRole('row', { name: new RegExp(data.labels.other.caption) })).toBeVisible();

  await page.getByRole('button', { name: 'Categoria', exact: true }).click();
  const popover = page.getByRole('dialog', { name: 'Filtrar por categoria' });
  await popover.getByRole('checkbox', { name: new RegExp(CATEGORY) }).click();
  await page.keyboard.press('Escape');

  await expect(page).toHaveURL(/categorias=[0-9a-f-]{36}/);
  const row = table.getByRole('row', { name: new RegExp(data.labels.marked.caption) });
  await expect(row).toBeVisible();
  await expect(row).toContainText(CATEGORY);
  await expect(row).toContainText(TAG);
  await expect(table.getByRole('row', { name: new RegExp(data.labels.other.caption) })).toHaveCount(0);
  await shot('03-calendario-filtrado');
});

test('[CAT-05.2] as Estatísticas mostram o "Desempenho por" categoria', async () => {
  await spaGoto(page, `/l/${LOCATION}/estatisticas`);
  const section = page.getByRole('region', { name: 'Desempenho por' });
  await expect(section).toBeVisible();
  await expect(section.getByRole('tab', { name: 'Categoria' })).toHaveAttribute('aria-selected', 'true');
  const table = section.getByRole('table', { name: /Desempenho por categoria/ });
  const row = table.getByRole('row', { name: new RegExp(data.labels.publishedCategory) });
  await expect(row).toBeVisible();
  // Engajamento do post publicado no seed: 12 curtidas + 3 comentários + 1 compartilhamento.
  await expect(row).toContainText('16');
  await section.getByRole('tab', { name: 'Origem' }).click();
  await expect(section.getByRole('table', { name: /Desempenho por origem/ })).toContainText('Composer');
  await section.scrollIntoViewIfNeeded();
  await shot('04-desempenho-por');
});
