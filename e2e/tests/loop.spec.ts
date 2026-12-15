/**
 * Loop inteligente no navegador (spec 06, tarefa 8): sugestões de melhor horário, série semanal no
 * calendário e importação CSV do Excel, numa sub-conta própria ("E2E Loop", só o Facebook falso).
 * Um só login e uma só aba, em série. Screenshots em `E2E_SCREENSHOTS` (padrão: test-results).
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { addDays } from '@crmsociais/shared';
import { E2E } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { brDate, calendarPath, dayCell, dayOf, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.loopLocationId;
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'loop-screenshots');
const CAPTION = `Série E2E ${Date.now()}`;
let page: Page;
let data: E2EData;
/** Dia (`AAAA-MM-DD`) e hora da sugestão escolhida no cenário 1, primeiro horário da série. */
let picked: { date: string; time: string };

/**
 * Só a área visível: o `fullPage` do Chromium mexe no tamanho da janela, o composer troca de layout
 * (`PreviewLayout`, 1280 px) e o modal de agendar aberto remonta, perdendo o que foi escolhido.
 */
const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

test.beforeAll(async ({ browser }) => {
  data = readData();
  page = await newClient(browser);
  await login(page, E2E.loopEmail, `/l/${LOCATION}/posts/novo`);
});

test.afterAll(async () => {
  await page.context().close();
});

test('[LOP-01.3] [LOP-01.5] o modal de agendar sugere horários e o chip só preenche dia e hora', async () => {
  await page.getByRole('button', { name: 'Escolher contas' }).click();
  await page.getByRole('option', { name: /Página E2E/ }).click();
  await page.keyboard.press('Escape');
  await page.getByLabel('Legenda', { exact: true }).fill(CAPTION);
  await page.getByRole('button', { name: 'Agendar', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Agendar' });
  await expect(dialog).toBeVisible();
  const chips = dialog.getByRole('group', { name: 'Sugestões de horário' }).getByRole('button');
  await expect(chips.first()).toBeVisible();
  const count = await chips.count();
  expect(count).toBeGreaterThanOrEqual(1);
  expect(count).toBeLessThanOrEqual(3);
  // Conta sem histórico: a base é o padrão da rede (LOP-01.2, LOP-01.4).
  await expect(dialog).toContainText('Baseado no padrão da rede.');
  await shot('01-sugestoes');

  // Rótulo "ter, 17/12 · 18:00", em hora cheia (LOP-01.3).
  const label = (await chips.first().innerText()).trim();
  const match = /(\d{2})\/(\d{2}) · (\d{2}:00)$/.exec(label);
  expect(match, `rótulo do chip: ${label}`).not.toBeNull();
  const [, day, month, time] = match!;
  await chips.first().click();

  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByLabel('Hora (24 h)')).toHaveValue(time!);
  await expect(dialog).toContainText(new RegExp(`${day}/${month}/\\d{4} às ${time}`));
  // Nada foi agendado: o modal continua aberto e o post segue rascunho (LOP-01.5).
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/acao=agendar/);
  await expect(page.getByText('Post agendado', { exact: false })).toHaveCount(0);
  const year = /(\d{4}) às/.exec((await dialog.innerText()).replace(/\n/g, ' '))![1]!;
  picked = { date: `${year}-${month}-${day}`, time: time! };
  await shot('02-sugestao-escolhida');
});

test('[LOP-02.1] [LOP-02.2] [LOP-02.6] agenda com "Repetir" e as semanas seguintes aparecem no calendário', async () => {
  const dialog = page.getByRole('dialog', { name: 'Agendar' });
  await dialog.getByRole('checkbox', { name: 'Repetir' }).check();
  const days = dialog.getByRole('group', { name: 'Dias da semana' });
  // O dia do primeiro horário vem marcado e travado; marca mais um.
  await expect(days.getByRole('button', { disabled: true })).toHaveCount(1);
  await days.getByRole('button', { pressed: false }).first().click();
  await expect(days.getByRole('button', { pressed: true })).toHaveCount(2);
  await shot('03-repetir');
  await dialog.getByRole('button', { name: 'Agendar' }).click();

  await expect(page.getByText('Post agendado com repetição.')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/calendario\\?.*data=${picked.date}`));

  // O mês seguinte ao do primeiro horário fica dentro das 8 semanas materializadas (LOP-02.2).
  const nextMonth = dayOf(addDays(dayOf(picked.date, 1), 32), 1);
  await spaGoto(page, calendarPath(LOCATION, 'lista', nextMonth));
  const rows = page.getByRole('table', { name: 'Posts' }).getByRole('row', { name: new RegExp(CAPTION) });
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThanOrEqual(4);
  for (const row of await rows.all()) {
    await expect(row.getByRole('img', { name: 'Post recorrente' })).toBeVisible();
    await expect(row).toContainText(picked.time);
  }
  await shot('04-serie-lista');

  await spaGoto(page, calendarPath(LOCATION, 'mes', nextMonth));
  const cards = page
    .getByRole('grid', { name: 'Posts do mês' })
    .getByRole('link', { name: new RegExp(CAPTION) });
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBeGreaterThanOrEqual(4);
  await expect(cards.first().getByRole('img', { name: 'Post recorrente' })).toBeVisible();
  await shot('05-serie-mes');
});

test('[LOP-04.1] [LOP-04.2] [LOP-04.4] importa um CSV do Excel (";", Windows-1252) como rascunhos e desfaz', async () => {
  const importDay = dayOf(data.monthB, 25);
  const importCaption = `Prevenção é saúde: atenção ao coração ${Date.now()}`;
  const fileName = `pauta-excel-${Date.now()}.csv`;
  const csv = [
    'Data;Hora;Contas;Legenda;Primeiro_comentario;Formato',
    `${brDate(importDay)};15:00;Página E2E;${importCaption};Comentário é bem-vindo;`,
    `${brDate(importDay)};16:00;Conta Inexistente;Legenda da conta que não existe;;`,
  ].join('\r\n');
  // Windows-1252: para os acentos do português, os mesmos bytes do latin1.
  const buffer = Buffer.from(`${csv}\r\n`, 'latin1');
  expect(buffer.includes(Buffer.from('Página', 'utf8'))).toBe(false);

  await spaGoto(page, calendarPath(LOCATION, 'mes', data.monthB));
  await page.getByRole('link', { name: 'Importar CSV' }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/importar`));
  await expect(page.getByRole('heading', { name: 'Importar CSV', level: 1 })).toBeVisible();

  await page.getByLabel('Arquivo CSV').setInputFiles({ name: fileName, mimeType: 'text/csv', buffer });
  const review = page.getByRole('region', { name: 'Revisão da importação' });
  await expect(review.getByRole('status')).toHaveText('1 válida, 1 com erro');
  const table = review.getByRole('table');
  await expect(table.getByRole('row', { name: /Página E2E/ })).toContainText('Válida');
  await expect(table.getByRole('row', { name: /Página E2E/ })).toContainText('Prevenção é saúde');
  await expect(table.getByRole('row', { name: /Conta Inexistente/ })).toContainText(
    'contas: Conta "Conta Inexistente" não encontrada entre as conectadas',
  );
  await expect(review.getByRole('radio', { name: /Rascunhos/ })).toBeChecked();
  await shot('06-csv-revisao');

  await review.getByRole('button', { name: 'Importar 1 post' }).click();
  await expect(page.getByText('1 post importado.')).toBeVisible();
  const recent = page.getByRole('region', { name: 'Importações recentes' });
  const importRow = recent.getByRole('row', { name: new RegExp(fileName) });
  await expect(importRow).toContainText('Rascunhos');
  await shot('07-csv-importado');

  await page.getByRole('button', { name: 'Ver no calendário' }).click();
  await expect(page).toHaveURL(new RegExp(`/calendario\\?visao=mes&data=${importDay}`));
  const card = dayCell(page, importDay).getByRole('link', { name: new RegExp(importCaption) });
  await expect(card).toBeVisible();
  await expect(card).toContainText('15:00');
  await expect(card).toContainText('Rascunho');
  await shot('08-csv-calendario');

  // Os toasts ficam embaixo, à direita: "Importar CSV" na barra do calendário segue clicável.
  await page.getByRole('link', { name: 'Importar CSV' }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/importar`));
  await recent.getByRole('button', { name: `Desfazer a importação ${fileName}` }).click();
  await page.getByRole('button', { name: 'Desfazer importação' }).click();
  await expect(page.getByText('1 post apagado.')).toBeVisible();
  await expect(importRow).toContainText('Desfeita');
  await shot('09-csv-desfeito');

  // Com o toast do desfazer ainda na tela, ele não cobre "Importar CSV" e o botão responde.
  await spaGoto(page, calendarPath(LOCATION, 'mes', data.monthB));
  await expect(page.getByRole('grid', { name: 'Posts do mês' })).toBeVisible();
  await expect(dayCell(page, importDay).getByRole('link', { name: new RegExp(importCaption) })).toHaveCount(
    0,
  );
  const toastBox = await page.getByText('1 post apagado.').boundingBox();
  const importLink = page.getByRole('link', { name: 'Importar CSV' });
  const linkBox = await importLink.boundingBox();
  expect(toastBox && linkBox).toBeTruthy();
  expect(toastBox!.y).toBeGreaterThan(linkBox!.y + linkBox!.height);
  await importLink.click();
  await expect(page.getByRole('heading', { name: 'Importar CSV', level: 1 })).toBeVisible();
});
