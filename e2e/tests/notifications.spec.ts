/**
 * Sino e preferências de e-mail (spec 09, tarefa 6; seção 3.7), na sub-conta "E2E Aprovação": o
 * db-setup apaga as notificações e as preferências da Agência E2E e deixa um post agendado no mês B.
 * No modo Interna, o EDITOR envia um rascunho para aprovação e o MANAGER vê o sino, clica e cai no
 * composer; no modo Cliente, o cliente pede ajuste pelo link e o MANAGER (autor do post e criador do
 * link) vê a notificação; em "Minha conta", desligar e religar o e-mail de um grupo persiste. Os
 * e-mails (Mailpit em dev) ficam fora: dependem do worker, que o E2E não sobe.
 */
import { expect, test, type Page } from '@playwright/test';
import type { ApprovalMode } from '@crmsociais/shared';
import { E2E } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { dayOf, login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.approvalLocationId;
const CAPTION = `Post E2E notificação ${Date.now()}`;
const CLIENT_NAME = 'Dra. Notificação';
const CLIENT_COMMENT = 'Mudar o horário para a tarde.';
let data: E2EData;
let approver: Page;

test.beforeAll(async ({ browser }) => {
  data = readData();
  approver = await newClient(browser);
  await login(approver, E2E.approverEmail, `/l/${LOCATION}/configuracoes`);
});

test.afterAll(async () => {
  await approver.context().close();
});

const bell = (page: Page) => page.getByRole('button', { name: /^Notificações/ });

/** Contagem de não lidas lida do rótulo do sino. */
async function unreadCount(page: Page): Promise<number> {
  const label = (await bell(page).getAttribute('aria-label')) ?? '';
  if (/nenhuma/.test(label)) return 0;
  if (/mais de 99/.test(label)) return 100;
  return Number(/(\d+) não lida/.exec(label)?.[1] ?? Number.NaN);
}

/**
 * Espera a contagem do sino satisfazer `check`. O sino consulta a cada 60 s e ao voltar à aba: o
 * `visibilitychange` faz o TanStack Query buscar de novo sem recarregar a página.
 */
async function waitUnread(page: Page, check: (count: number) => boolean): Promise<number> {
  let count = Number.NaN;
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    count = await unreadCount(page);
    expect(check(count)).toBe(true);
  }).toPass({ timeout: 15_000, intervals: [250, 500, 1_000] });
  return count;
}

async function setMode(mode: ApprovalMode) {
  await spaGoto(approver, `/l/${LOCATION}/configuracoes`);
  const section = approver.getByRole('region', { name: 'Aprovação' });
  await section.locator(`input[name="approval-mode"][value="${mode}"]`).check();
  await section.getByRole('button', { name: 'Salvar modo' }).click();
  await expect(approver.getByText('Modo de aprovação atualizado.').last()).toBeVisible();
}

test('[NOT-02.1] [NOT-01.3] o EDITOR envia para aprovação; o MANAGER vê o sino, clica e cai no composer', async ({
  browser,
}) => {
  await setMode('INTERNAL');
  // Começa sem não lidas (as de outros arquivos E2E ficam lidas): a contagem do teste é exata.
  await bell(approver).click();
  const markAll = approver.getByRole('button', { name: 'Marcar todas como lidas' });
  if (await markAll.isEnabled()) await markAll.click();
  await approver.keyboard.press('Escape');
  await waitUnread(approver, (count) => count === 0);

  const editor = await newClient(browser);
  let postPath: string;
  try {
    await login(editor, E2E.editorEmail, `/l/${LOCATION}/posts/novo`);
    await editor.getByRole('button', { name: 'Escolher contas' }).click();
    await editor.getByRole('option', { name: /Página E2E/ }).click();
    await editor.keyboard.press('Escape');
    await editor.getByLabel('Legenda', { exact: true }).fill(CAPTION);
    await editor.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(editor.getByText('Rascunho salvo.')).toBeVisible();
    await expect(editor).toHaveURL(new RegExp(`/l/${LOCATION}/posts/[0-9a-f-]{36}$`));
    postPath = new URL(editor.url()).pathname;
    await editor
      .getByRole('region', { name: 'Aprovação' })
      .getByRole('button', { name: 'Enviar para aprovação' })
      .click();
    await expect(editor.getByText('Post enviado para aprovação.')).toBeVisible();
  } finally {
    await editor.context().close();
  }

  // O MANAGER, noutra tela, vê a contagem subir sem recarregar (NOT-01.1).
  await spaGoto(approver, `/l/${LOCATION}/calendario`);
  const before = await waitUnread(approver, (count) => count >= 1);
  await expect(approver.getByTestId('notification-badge')).toHaveText(String(before));

  await bell(approver).click();
  const recent = approver.getByRole('list', { name: 'Últimas notificações' });
  const item = recent.getByRole('button', { name: /E2E editor enviou um post para aprovação/ }).first();
  await expect(item).toContainText('E2E Aprovação');
  await expect(item).toContainText('(não lida)');
  await item.click();

  // Cai no composer do post enviado e a notificação fica lida (NOT-01.3).
  await expect(approver).toHaveURL(new RegExp(`${postPath}$`));
  await expect(approver.getByLabel('Legenda', { exact: true })).toHaveValue(CAPTION);
  await waitUnread(approver, (count) => count === before - 1);
});

test('[NOT-02.3] o cliente pede ajuste pelo link; o autor e criador do link vê a notificação', async ({
  browser,
}) => {
  await setMode('CLIENT');
  await spaGoto(approver, `/l/${LOCATION}/aprovacoes`);
  await approver.getByRole('button', { name: 'Novo link' }).first().click();
  const dialog = approver.getByRole('dialog', { name: 'Novo link de aprovação' });
  // Só o mês B: o post de base desta spec, sem os do mês A (já decididos no E2E da spec 08).
  await dialog.getByLabel('De', { exact: true }).fill(dayOf(data.monthB, 1));
  await dialog.getByLabel('Até', { exact: true }).fill(dayOf(data.monthB, 28));
  await expect(dialog.getByRole('checkbox', { name: /Enviar ao cliente os posts do período/ })).toBeChecked();
  await dialog.getByLabel('Nome de quem aprova (opcional)').fill(CLIENT_NAME);
  await dialog.getByRole('button', { name: 'Criar link' }).click();
  const linkUrl = await approver
    .getByRole('dialog', { name: 'Link criado' })
    .getByLabel('Link de aprovação')
    .inputValue();
  expect(linkUrl).toMatch(/\/aprovar#.+/);
  await approver.keyboard.press('Escape');

  const client = await newClient(browser);
  try {
    await client.goto(new URL(linkUrl).pathname + new URL(linkUrl).hash);
    const card = client.getByRole('article').filter({ hasText: data.notifyPost.caption });
    await card.getByRole('button', { name: 'Pedir ajuste' }).click();
    await card.getByLabel('O que precisa mudar?').fill(CLIENT_COMMENT);
    await card.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
    await expect(card.getByText('Pedido de ajuste enviado à agência.')).toBeVisible();
  } finally {
    await client.context().close();
  }

  // Na página de notificações (só não lidas), com o trecho do comentário (NOT-01.5, NOT-02.3).
  await spaGoto(approver, '/notificacoes?nao-lidas=1');
  const list = approver.getByRole('region', { name: 'Lista de notificações' });
  const item = list.getByRole('button', { name: new RegExp(`${CLIENT_NAME} pediu ajuste num post`) });
  await expect(async () => {
    await approver.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(item).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(item).toContainText(CLIENT_COMMENT);
  await item.click();
  await expect(approver).toHaveURL(new RegExp(`/l/${LOCATION}/posts/${data.notifyPost.id}$`));
  await expect(
    approver.getByRole('region', { name: 'Aprovação' }).getByText('Ajuste pedido', { exact: true }),
  ).toBeVisible();
});

test('[NOT-04.1] em Minha conta, desligar e religar o e-mail de um grupo persiste depois de recarregar', async () => {
  await spaGoto(approver, '/conta');
  const prefs = () => approver.getByRole('region', { name: 'Notificações por e-mail' });
  const approval = () => prefs().getByRole('switch', { name: 'Aprovação' });
  await expect(approval()).toBeChecked();

  // `click` e não `uncheck`: o interruptor é controlado e só muda depois do `onMutate` (otimista,
  // assíncrono); o `uncheck` confere o estado logo depois do clique.
  await approval().click();
  await expect(approval()).not.toBeChecked();
  await expect(approver.getByText('Preferências de e-mail salvas.').last()).toBeVisible();
  await approver.reload();
  await expect(approval()).not.toBeChecked();
  // Só o grupo mexido muda.
  await expect(prefs().getByRole('switch', { name: 'Publicação' })).toBeChecked();

  await approval().click();
  await expect(approval()).toBeChecked();
  await expect(approver.getByText('Preferências de e-mail salvas.').last()).toBeVisible();
  await approver.reload();
  await expect(approval()).toBeChecked();
});
