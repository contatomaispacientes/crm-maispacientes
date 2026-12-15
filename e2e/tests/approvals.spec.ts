/**
 * Aprovação no navegador (spec 08, tarefa 7; seção 3.8), na sub-conta "E2E Aprovação": o db-setup
 * a deixa no modo `NONE`, sem links, com 2 posts agendados no mês A. O MANAGER liga o modo pelas
 * Configurações; o EDITOR envia um rascunho para aprovação e o MANAGER aprova no composer; depois,
 * no modo Cliente, o MANAGER cria o link do mês, o cliente (sem login) aprova um post e pede ajuste
 * no outro, e a equipe vê o comentário no histórico do composer. Uma aba por pessoa, em série.
 */
import { expect, test, type Page } from '@playwright/test';
import type { ApprovalMode } from '@crmsociais/shared';
import { E2E } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { login, newClient, spaGoto } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.approvalLocationId;
const CAPTION = `Post E2E aprovação ${Date.now()}`;
const CLIENT_COMMENT = 'Trocar a foto por uma do consultório.';
let data: E2EData;
let manager: Page;
let editor: Page;
let postPath: string;
let linkUrl: string;

test.beforeAll(async ({ browser }) => {
  data = readData();
  manager = await newClient(browser);
  await login(manager, E2E.approverEmail, `/l/${LOCATION}/configuracoes`);
});

test.afterAll(async () => {
  await editor?.context().close();
  await manager.context().close();
});

/** Troca o modo de aprovação pelas Configurações (APR-01.1). */
async function setMode(mode: ApprovalMode) {
  await spaGoto(manager, `/l/${LOCATION}/configuracoes`);
  const section = manager.getByRole('region', { name: 'Aprovação' });
  await section.locator(`input[name="approval-mode"][value="${mode}"]`).check();
  await section.getByRole('button', { name: 'Salvar modo' }).click();
  await expect(manager.getByText('Modo de aprovação atualizado.').last()).toBeVisible();
}

const approvalSection = (page: Page) => page.getByRole('region', { name: 'Aprovação' });

test('[APR-02.2] no modo Interna, o EDITOR envia para aprovação e o MANAGER aprova no composer', async ({
  browser,
}) => {
  await setMode('INTERNAL');

  editor = await newClient(browser);
  await login(editor, E2E.editorEmail, `/l/${LOCATION}/posts/novo`);
  await editor.getByRole('button', { name: 'Escolher contas' }).click();
  await editor.getByRole('option', { name: /Página E2E/ }).click();
  await editor.keyboard.press('Escape');
  await editor.getByLabel('Legenda', { exact: true }).fill(CAPTION);
  await editor.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(editor.getByText('Rascunho salvo.')).toBeVisible();
  await expect(editor).toHaveURL(new RegExp(`/l/${LOCATION}/posts/[0-9a-f-]{36}$`));
  postPath = new URL(editor.url()).pathname;

  // O EDITOR não aprova: só envia (APR-02.4).
  const editorBar = approvalSection(editor);
  await expect(editorBar.getByRole('button', { name: 'Aprovar' })).toHaveCount(0);
  await editorBar.getByRole('button', { name: 'Enviar para aprovação' }).click();
  await expect(editor.getByText('Post enviado para aprovação.')).toBeVisible();
  await expect(editorBar.getByText('Aguardando aprovação', { exact: true })).toBeVisible();

  await spaGoto(manager, postPath);
  const bar = approvalSection(manager);
  await expect(bar.getByText('Aguardando aprovação', { exact: true })).toBeVisible();
  await bar.getByRole('button', { name: 'Aprovar' }).click();
  await expect(manager.getByText('Post aprovado.')).toBeVisible();
  await expect(bar.getByText('Aprovado', { exact: true })).toBeVisible();

  // O histórico registra o envio e a aprovação.
  await bar.getByRole('button', { name: /Histórico de aprovação/ }).click();
  const history = bar.getByRole('list', { name: 'Histórico de aprovação' });
  await expect(history).toContainText('Enviar para aprovação');
  await expect(history).toContainText('Aprovar');
});

test('[APR-03.1] [APR-03.2] no modo Cliente, o MANAGER cria o link do mês com os posts do período', async () => {
  await setMode('CLIENT');
  await spaGoto(manager, `/l/${LOCATION}/aprovacoes`);
  await manager.getByRole('button', { name: 'Novo link' }).first().click();
  const dialog = manager.getByRole('dialog', { name: 'Novo link de aprovação' });
  // Padrão: o próximo mês (o mês A do db-setup), com os posts do período.
  await expect(dialog.getByLabel('De', { exact: true })).toHaveValue(data.monthA);
  await expect(dialog.getByRole('checkbox', { name: /Enviar ao cliente os posts do período/ })).toBeChecked();
  await dialog.getByLabel('Nome de quem aprova (opcional)').fill('Dr. E2E');
  await dialog.getByRole('button', { name: 'Criar link' }).click();

  const created = manager.getByRole('dialog', { name: 'Link criado' });
  linkUrl = await created.getByLabel('Link de aprovação').inputValue();
  expect(linkUrl).toMatch(/\/aprovar#.+/);
});

test('[APR-03.5] o cliente aprova um post e pede ajuste noutro; a equipe vê o comentário no composer', async ({
  browser,
}) => {
  // Contexto sem login: o cliente só tem o link.
  const client = await newClient(browser);
  try {
    await client.goto(new URL(linkUrl).pathname + new URL(linkUrl).hash);
    await expect(client.getByText('Dr. E2E', { exact: false }).first()).toBeVisible();

    const approveCard = client.getByRole('article').filter({ hasText: data.approvalPosts.approve.caption });
    await expect(approveCard.getByText('Aguardando sua aprovação')).toBeVisible();
    await approveCard.getByRole('button', { name: 'Aprovar' }).click();
    await expect(approveCard.getByText('Post aprovado. Obrigado!')).toBeVisible();
    await expect(approveCard.getByText('Aprovado', { exact: true })).toBeVisible();

    const changesCard = client.getByRole('article').filter({ hasText: data.approvalPosts.changes.caption });
    await changesCard.getByRole('button', { name: 'Pedir ajuste' }).click();
    await changesCard.getByLabel('O que precisa mudar?').fill(CLIENT_COMMENT);
    await changesCard.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
    await expect(changesCard.getByText('Pedido de ajuste enviado à agência.')).toBeVisible();
    await expect(changesCard.getByText(CLIENT_COMMENT)).toBeVisible();
  } finally {
    await client.context().close();
  }

  // A equipe abre o composer do post com ajuste: selo, histórico com o comentário do cliente.
  await spaGoto(manager, `/l/${LOCATION}/posts/${data.approvalPosts.changes.id}`);
  const bar = approvalSection(manager);
  await expect(bar.getByText('Ajuste pedido', { exact: true })).toBeVisible();
  await bar.getByRole('button', { name: /Histórico de aprovação/ }).click();
  const history = bar.getByRole('list', { name: 'Histórico de aprovação' });
  await expect(history).toContainText('Ajuste pedido pelo cliente');
  await expect(history).toContainText(CLIENT_COMMENT);

  // O outro post ficou aprovado pelo cliente.
  await spaGoto(manager, `/l/${LOCATION}/posts/${data.approvalPosts.approve.id}`);
  await expect(approvalSection(manager).getByText('Aprovado', { exact: true })).toBeVisible();
});
