/**
 * Relatórios e visão da agência no navegador (spec 07, tarefa 7): o OWNER da Agência E2E (com 2
 * etapas) abre a Visão geral, exporta o CSV das Estatísticas, baixa o PDF do relatório mensal e liga
 * o envio automático. Um só login e uma só aba, em série. O envio é desligado no fim (e o db-setup
 * apaga a configuração a cada execução): um scheduler de dev não manda e-mail do E2E.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { E2E } from '../fixtures/constants';
import { loginOwner, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.locationId;
const STATS = `/l/${LOCATION}/estatisticas`;
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await newClient(browser);
  // OWNER cai na Visão geral depois do login (spec 07, decisão 4).
  await loginOwner(page, '/');
});

test.afterAll(async () => {
  await page.context().close();
});

test('[REL-01.1] o OWNER abre a Visão geral da agência e vê as sub-contas', async () => {
  await expect(page).toHaveURL(/\/agencia\/visao-geral/);
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible();
  const table = page.getByRole('table');
  for (const name of ['E2E Calendário', 'E2E Volume', 'E2E Loop']) {
    await expect(table.getByRole('row', { name: new RegExp(name) })).toBeVisible();
  }
  await expect(table.getByRole('columnheader', { name: /Publicados/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: /Taxa de engajamento/ })).toBeVisible();
});

test('[REL-02.1] "Exportar CSV" nas Estatísticas baixa um .csv com o cabeçalho das colunas', async () => {
  await spaGoto(page, STATS);
  const button = page.getByRole('button', { name: 'Exportar CSV' });
  await expect(button).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);

  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const text = await readFile(await download.path(), 'utf8');
  // UTF-8 com BOM, `;` e CRLF (REL-02.2).
  expect(text.startsWith('﻿')).toBe(true);
  const [header] = text.slice(1).split('\r\n');
  expect(header).toBe(
    [
      'Data e hora',
      'Rede',
      'Conta',
      'Formato',
      'Legenda',
      'Link',
      'Visualizações',
      'Alcance',
      'Curtidas',
      'Comentários',
      'Compartilhamentos',
      'Salvamentos',
      'Engajamento',
      'Taxa de engajamento (%)',
      'Coleta',
      // Spec 12 (CAT-05.4): as três colunas novas no fim.
      'Categoria',
      'Tags',
      'Origem',
      // Spec 16 (COL-04.2): a coluna dos colaboradores no fim.
      'Colaboradores',
    ].join(';'),
  );
});

test('[REL-03.1] "Baixar PDF" do relatório mensal baixa um PDF', async () => {
  const section = page.getByRole('region', { name: /Relatório mensal/ });
  await expect(section).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    section.getByRole('button', { name: 'Baixar PDF' }).click(),
  ]);

  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(bytes.length).toBeGreaterThan(1000);
});

test('[REL-04.1] [REL-04.2] liga o envio automático com um e-mail e salva', async () => {
  const section = page.getByRole('region', { name: /Relatório mensal/ });
  const toggle = section.getByRole('switch', { name: 'Enviar o relatório por e-mail todo mês' });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  const email = section.getByLabel('E-mail 1', { exact: true });
  if (!(await email.isVisible())) await section.getByRole('button', { name: 'Adicionar e-mail' }).click();
  await email.fill('cliente-e2e@e2e.local');
  await section.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Envio automático salvo.')).toBeVisible();

  // Volta do servidor ligado: recarregar a página mantém a escolha.
  await page.reload();
  const reloaded = page.getByRole('region', { name: /Relatório mensal/ });
  await expect(
    reloaded.getByRole('switch', { name: 'Enviar o relatório por e-mail todo mês' }),
  ).toBeChecked();
  await expect(reloaded.getByLabel('E-mail 1', { exact: true })).toHaveValue('cliente-e2e@e2e.local');

  // Desliga de novo: nada do E2E fica para o scheduler de dev enviar.
  await reloaded.getByRole('switch', { name: 'Enviar o relatório por e-mail todo mês' }).uncheck();
  await reloaded.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Envio automático salvo.').first()).toBeVisible();
});
