/**
 * Fluxos do MANAGER no calendário e no composer (spec 03, tarefa 18; CMP-NF5), com o publisher
 * falso. Um só login e uma só aba, em série: cada passo usa o que o anterior deixou.
 */
import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { brDate, calendarPath, dayCell, dayOf, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const CAPTION = `Post E2E ${Date.now()}`;
let page: Page;
let data: E2EData;
let createDay: string;
let dropDay: string;

test.beforeAll(async ({ browser }) => {
  data = readData();
  createDay = dayOf(data.monthA, 10);
  dropDay = dayOf(data.monthA, 12);
  page = await newClient(browser);
  await login(page, E2E.managerEmail, calendarPath(E2E.locationId, 'mes', data.monthA));
});

test.afterAll(async () => {
  await page.context().close();
});

const card = (date: string) => dayCell(page, date).getByRole('link', { name: new RegExp(CAPTION) });

test('[CMP-08.1] [CMP-06.1] cria o post clicando no dia do Mês e agenda com horário', async () => {
  await expect(page.getByRole('grid', { name: 'Posts do mês' })).toBeVisible();
  await dayCell(page, createDay).click({ position: { x: 60, y: 90 } });

  // O composer abre com o dia clicado e 09:00 (CMP-08.2).
  await expect(page).toHaveURL(new RegExp(`/posts/novo\\?data=${createDay}&hora=09%3A00`));
  await expect(page.getByLabel('Dia', { exact: true })).toHaveValue(createDay);

  await page.getByRole('button', { name: 'Escolher contas' }).click();
  await page.getByRole('option', { name: /Página E2E/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('list', { name: 'Contas escolhidas' })).toContainText('Página E2E');
  await page.getByLabel('Legenda', { exact: true }).fill(CAPTION);

  await page.getByRole('button', { name: 'Agendar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Agendar' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Hora (24 h)').fill('14:30');
  await expect(dialog).toContainText(`${brDate(createDay)} às 14:30`);
  await dialog.getByRole('button', { name: 'Agendar' }).click();

  // Volta ao calendário no dia do post, com o card às 14:30 (CMP-06.6).
  await expect(page.getByText('Post agendado.')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/calendario\\?.*data=${createDay}`));
  await expect(card(createDay)).toBeVisible();
  await expect(card(createDay)).toContainText('14:30');
});

test('[CMP-09.1] [CMP-09.5] arrasta o card com o mouse para outro dia, mantém a hora e desfaz', async () => {
  const source = card(createDay);
  const target = dayCell(page, dropDay);
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // Passa da distância mínima do sensor (6 px) antes de andar até o alvo.
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 12, { steps: 15 });
  await page.mouse.up();

  await expect(page.getByText(`Post movido para ${brDate(dropDay).slice(0, 5)} às 14:30`)).toBeVisible();
  await expect(card(dropDay)).toContainText('14:30');
  await expect(card(createDay)).toHaveCount(0);

  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByText(`Post voltou para ${brDate(createDay).slice(0, 5)} às 14:30`)).toBeVisible();
  await expect(card(createDay)).toContainText('14:30');
  await expect(card(dropDay)).toHaveCount(0);
});

test('[CMP-NF2] navega no Mês só com o teclado e abre o composer com Enter', async () => {
  const start = dayCell(page, dayOf(data.monthA, 20));
  await start.focus();
  await page.keyboard.press('ArrowRight');
  await expect(dayCell(page, dayOf(data.monthA, 21))).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/posts/novo\\?data=${dayOf(data.monthA, 21)}`));
  await page.goBack();
  await expect(page.getByRole('grid', { name: 'Posts do mês' })).toBeVisible();
});

test('[CMP-07.1] abre o post e mostra o painel dos destinos', async () => {
  await card(createDay).click();
  await expect(page).toHaveURL(new RegExp(`/l/${E2E.locationId}/posts/[0-9a-f-]{36}`));
  const panel = page.getByRole('region', { name: 'Destinos do post' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('list', { name: 'Destinos' })).toContainText('Página E2E');
  await expect(page.getByLabel('Legenda', { exact: true })).toHaveValue(CAPTION);
});

test('[CMP-10.2] seleciona 5 posts na Lista e adia em massa', async () => {
  await spaGoto(page, calendarPath(E2E.locationId, 'lista', data.monthB));
  const table = page.getByRole('table', { name: 'Posts' });
  for (let i = 1; i <= 5; i += 1) {
    await table.getByRole('checkbox', { name: `Selecionar o post “E2E lote ${i}”` }).check();
  }
  const bar = page.getByRole('region', { name: 'Seleção e ações em massa' });
  await bar.getByRole('button', { name: 'Adiar' }).click();

  const dialog = page.getByRole('dialog', { name: 'Adiar 5 posts' });
  await dialog.getByLabel('Quantidade').fill('2');
  await dialog.getByLabel('Unidade').selectOption({ label: 'Dias' });
  await dialog.getByRole('button', { name: 'Adiar 5 posts' }).click();

  await expect(page.getByRole('dialog', { name: '5 de 5 atualizados' })).toBeVisible();
  await page.getByRole('button', { name: 'Entendi' }).click();
  // O primeiro do lote saiu do dia 5 para o dia 7, na mesma hora local.
  await expect(table.getByRole('row', { name: /E2E lote 1/ })).toContainText(
    `${brDate(dayOf(data.monthB, 7))} 10:00`,
  );
});

test('[CMP-NF5] a página Estatísticas abre sem erro', async () => {
  await spaGoto(page, `/l/${E2E.locationId}/estatisticas`);
  await expect(page.getByRole('heading', { name: 'Estatísticas', level: 1 })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Tentar de novo' })).toHaveCount(0);
});
