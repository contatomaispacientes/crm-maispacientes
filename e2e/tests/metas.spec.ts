/**
 * Metas e alertas no navegador (spec 13, tarefa 6): o MANAGER define metas e ajusta alertas em
 * Configurações e vê o cartão "Metas do mês" nas Estatísticas (MTA-02.2); o VIEWER vê a seção só
 * leitura e o cartão sem "Editar metas" (MTA-04.1). Sub-conta própria ("E2E Metas", só o Facebook
 * falso) com 3 posts publicados neste mês, alcance 100 e engajamento 5 cada (taxa do mês: 5%).
 * Uma aba por login, em série. Screenshots em `E2E_SCREENSHOTS` (padrão: test-results).
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../fixtures/constants';
import { login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.goalsLocationId;
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'metas-screenshots');
let page: Page;

const shot = (target: Page, name: string) => target.screenshot({ path: join(SHOTS, `${name}.png`) });

test.beforeAll(async ({ browser }) => {
  page = await newClient(browser);
  await login(page, E2E.goalsEmail, `/l/${LOCATION}/estatisticas`);
});

test.afterAll(async () => {
  await page.context().close();
});

test('[MTA-02.2] sem metas, o cartão convida o MANAGER a defini-las', async () => {
  const card = page.getByTestId('goals-card');
  await expect(card).toBeVisible();
  await expect(card.getByText('Nenhuma meta definida')).toBeVisible();
  await card.getByRole('link', { name: 'Definir metas' }).click();
  await expect(page).toHaveURL(new RegExp(`/l/${LOCATION}/configuracoes#metas`));
});

test('[MTA-01.1] [MTA-03.5] o MANAGER define metas e ajusta um alerta em Configurações', async () => {
  const section = page.getByRole('region', { name: 'Metas e alertas' });
  await expect(section).toBeVisible();
  await section.getByLabel('Posts publicados', { exact: true }).fill('3');
  await section.getByLabel('Taxa de engajamento (%)', { exact: true }).fill('10');

  // Alertas: desliga a queda de engajamento e pede 7 dias à frente no "Sem posts agendados".
  const engagement = section.getByRole('switch', { name: 'Queda de engajamento' });
  await expect(engagement).toBeChecked();
  await engagement.uncheck();
  await section.getByLabel('Dias à frente').fill('7');

  await section.getByRole('button', { name: 'Salvar metas e alertas' }).click();
  await expect(page.getByText('Metas e alertas salvos.')).toBeVisible();
  await expect(section.getByText(/Alterado em .* por E2E metas\./)).toBeVisible();
  await shot(page, '01-configuracoes-metas');
});

test('[MTA-02.2] as Estatísticas mostram as metas com o atual e a situação', async () => {
  await spaGoto(page, `/l/${LOCATION}/estatisticas`);
  const card = page.getByTestId('goals-card');
  await expect(card.getByRole('heading', { name: 'Metas do mês' })).toBeVisible();
  await expect(card.getByLabel('Mês das metas')).toHaveValue(/^\d{4}-\d{2}$/);
  await expect(card.getByRole('link', { name: 'Editar metas' })).toBeVisible();

  // Posts publicados: 3 de 3, atingida.
  await expect(card.getByTestId('goal-POSTS-value')).toHaveText('3 de 3');
  await expect(card.getByTestId('goal-POSTS-status')).toHaveText('Atingida');
  await expect(card.getByRole('progressbar', { name: 'Posts publicados' })).toHaveAttribute(
    'aria-valuetext',
    '3 de 3',
  );
  // Taxa de engajamento: 15 ÷ 300 = 5% contra a meta de 10%; a taxa não acumula, então fica abaixo.
  await expect(card.getByTestId('goal-ENGAGEMENT_RATE-value')).toHaveText('5% de 10%');
  await expect(card.getByTestId('goal-ENGAGEMENT_RATE-status')).toHaveText('Abaixo do ritmo');
  // Sem meta de alcance nem de seguidores: não aparecem.
  await expect(card.getByTestId('goal-REACH')).toHaveCount(0);
  await expect(card.getByTestId('goal-FOLLOWER_GROWTH')).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await shot(page, '02-estatisticas-metas');
});

test('[MTA-04.1] o VIEWER vê metas e alertas só leitura e o cartão sem "Editar metas"', async ({
  browser,
}) => {
  const viewer = await newClient(browser);
  try {
    await login(viewer, E2E.goalsViewerEmail, `/l/${LOCATION}/configuracoes`);
    const section = viewer.getByRole('region', { name: 'Metas e alertas' });
    await expect(section).toBeVisible();
    const posts = section.getByLabel('Posts publicados', { exact: true });
    await expect(posts).toHaveValue('3');
    await expect(posts).toBeDisabled();
    await expect(section.getByLabel('Taxa de engajamento (%)', { exact: true })).toHaveValue('10');
    // O ajuste do MANAGER ficou gravado.
    await expect(section.getByRole('switch', { name: 'Queda de engajamento' })).not.toBeChecked();
    await expect(section.getByLabel('Dias à frente')).toHaveValue('7');
    await expect(section.getByRole('button', { name: 'Salvar metas e alertas' })).toHaveCount(0);
    await expect(section.getByRole('button', { name: /Remover/ })).toHaveCount(0);
    await expect(section.getByText('Só quem gerencia os relatórios altera metas e alertas.')).toBeVisible();

    await spaGoto(viewer, `/l/${LOCATION}/estatisticas`);
    const card = viewer.getByTestId('goals-card');
    await expect(card.getByTestId('goal-POSTS-status')).toHaveText('Atingida');
    await expect(card.getByRole('link', { name: 'Editar metas' })).toHaveCount(0);
    await shot(viewer, '03-viewer-estatisticas');
  } finally {
    await viewer.context().close();
  }
});
