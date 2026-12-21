/**
 * Conector MCP no navegador (spec 14, tarefa 6): um cliente de teste se registra, pede autorização
 * com PKCE `S256`, o OWNER do E2E entra (com 2 etapas) e autoriza na tela `/mcp/autorizar`, o
 * navegador volta ao callback local do próprio teste com o `code`, e o teste troca o código por
 * token (MCP-01.3). Com o token, o cliente MCP do SDK oficial chama `criar_post` em rascunho e o post
 * aparece no calendário da sub-conta (MCP-03.1, MCP-NF2). Agência → Integrações mostra a conexão e
 * "Revogar" a derruba na hora (MCP-01.7). O MEMBER vê o aviso, sem botões (MCP-01.3).
 * Sub-conta própria ("E2E Claude", só o Facebook falso). Chamadas HTTP do teste passam pelo proxy
 * do `vite preview`, como o Claude chamaria o domínio do app, com um `X-Forwarded-For` próprio por
 * execução (os limites `mcp_register` e `mcp_authorize` contam por IP).
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_MEMBER_FORBIDDEN_MESSAGE } from '@crmsociais/shared';
import { E2E, WEB_URL } from '../fixtures/constants';
import { readData, type E2EData } from '../fixtures/data';
import { calendarPath, dayCell, dayOf, login, newClient, spaGoto, totpCode } from './helpers';

test.describe.configure({ mode: 'serial' });

const LOCATION = E2E.mcpLocationId;
const CLIENT_NAME = 'Claude E2E';
const CAPTION = 'E2E post criado pelo Claude';
const RESOURCE = `${WEB_URL}/api/mcp`;
const SHOTS = process.env['E2E_SCREENSHOTS'] ?? join('test-results', 'mcp-screenshots');
/** IP de cliente desta execução (TEST-NET-2), repassado pelo proxy como `X-Forwarded-For`. */
const CLIENT_IP = `198.51.100.${1 + Math.floor(Math.random() * 250)}`;

const base64url = (buffer: Buffer) => buffer.toString('base64url');
const verifier = base64url(randomBytes(32));
const challenge = base64url(createHash('sha256').update(verifier).digest());
const state = base64url(randomBytes(12));

let data: E2EData;
let callback: Server;
let redirectUri: string;
let clientId: string;
let accessToken: string;
let page: Page;

const shot = (target: Page, name: string) => target.screenshot({ path: join(SHOTS, `${name}.png`) });

const api = (path: string, init: RequestInit = {}) =>
  fetch(`${WEB_URL}${path}`, {
    ...init,
    headers: { 'X-Forwarded-For': CLIENT_IP, ...(init.headers as Record<string, string> | undefined) },
  });

/** URL do `authorize` com PKCE `S256`, `state` e `resource` (RFC 8707), como o Claude monta. */
const authorizeUrl = () =>
  `${WEB_URL}/api/mcp-oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    scope: 'crm',
    resource: RESOURCE,
  }).toString()}`;

/** Cliente MCP do SDK oficial com o token do conector. */
async function mcpClient(token: string): Promise<Client> {
  const client = new Client({ name: 'crmsociais-e2e', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': CLIENT_IP } },
  });
  await client.connect(transport);
  return client;
}

test.beforeAll(async ({ browser }) => {
  data = readData();
  // Callback local do cliente de teste (o Claude Code e o Desktop usam `http://127.0.0.1:<porta>`).
  callback = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Callback E2E</title><p>Pode fechar esta aba.</p>');
  });
  await new Promise<void>((resolve) => callback.listen(0, '127.0.0.1', resolve));
  redirectUri = `http://127.0.0.1:${(callback.address() as AddressInfo).port}/callback`;

  // Registro dinâmico (RFC 7591), cliente público com PKCE.
  const registered = await api('/api/mcp-oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  expect(registered.status).toBe(201);
  clientId = ((await registered.json()) as { client_id: string }).client_id;

  page = await newClient(browser);
});

test.afterAll(async () => {
  await page.context().close();
  await new Promise<void>((resolve) => callback.close(() => resolve()));
});

test('[MCP-01.3] o OWNER entra com 2 etapas, autoriza o Claude e o código vira token', async () => {
  // Sem sessão, o `authorize` leva à tela de consentimento, que manda ao login e volta.
  await page.goto(authorizeUrl());
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('E-mail').fill(E2E.ownerEmail);
  await page.getByLabel('Senha', { exact: true }).fill(E2E.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByLabel('Código de 6 números').fill(totpCode(E2E.ownerTotpSecret));
  await page.getByRole('button', { name: 'Confirmar' }).click();

  await expect(page).toHaveURL(/\/mcp\/autorizar\?pedido=/);
  await expect(page.getByText(`${CLIENT_NAME} quer acessar o CRM Sociais da agência`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'O Claude vai poder', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'O Claude não vai poder' })).toBeVisible();
  await expect(page.getByText(new URL(redirectUri).host, { exact: true })).toBeVisible();
  await shot(page, '01-consentimento');

  await page.getByRole('button', { name: 'Autorizar' }).click();
  await page.waitForURL((url) => url.origin === new URL(redirectUri).origin);
  const back = new URL(page.url());
  expect(back.pathname).toBe('/callback');
  expect(back.searchParams.get('state')).toBe(state);
  const code = back.searchParams.get('code');
  expect(code).toBeTruthy();

  const exchanged = await api('/api/mcp-oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      client_id: clientId,
      resource: RESOURCE,
    }).toString(),
  });
  expect(exchanged.status).toBe(200);
  const tokens = (await exchanged.json()) as {
    access_token: string;
    token_type: string;
    refresh_token: string;
  };
  expect(tokens.token_type).toMatch(/^bearer$/i);
  expect(tokens.access_token).toMatch(/^crm_mcp_/);
  expect(tokens.refresh_token).toBeTruthy();
  accessToken = tokens.access_token;
});

test('[MCP-03.1] [MCP-NF2] o cliente MCP do SDK cria um rascunho que aparece no calendário', async () => {
  const day = dayOf(data.monthA, 12);
  const client = await mcpClient(accessToken);
  try {
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toContain('criar_post');

    const accounts = await client.callTool({ name: 'listar_contas', arguments: { subconta_id: LOCATION } });
    expect(accounts.isError).toBeFalsy();
    const facebook = (
      accounts.structuredContent as { contas: { id: string; rede: string; pode_receber_posts: boolean }[] }
    ).contas.find((conta) => conta.rede === 'FACEBOOK');
    expect(facebook?.pode_receber_posts).toBe(true);

    const created = await client.callTool({
      name: 'criar_post',
      arguments: {
        subconta_id: LOCATION,
        contas: [{ conta_id: facebook!.id, formato: 'TEXT' }],
        legenda: CAPTION,
        data: day,
        hora: '11:00',
      },
    });
    expect(created.isError).toBeFalsy();
    const post = created.structuredContent as {
      post_id: string;
      status: string;
      data: string;
      hora: string;
      link: string;
    };
    expect(post.status).toBe('DRAFT');
    expect(post.data).toBe(day);
    expect(post.hora).toBe('11:00');
    expect(post.link).toContain(`/l/${LOCATION}/posts/${post.post_id}`);
  } finally {
    await client.close();
  }

  // De volta ao app (o callback saiu dele): o rascunho está no Mês, no dia e na hora planejados.
  await page.goto(calendarPath(LOCATION, 'mes', data.monthA));
  const card = dayCell(page, day).getByRole('link', { name: new RegExp(CAPTION) });
  await expect(card).toBeVisible();
  await expect(card).toContainText('11:00');
  await expect(card).toContainText('Rascunho');
  await shot(page, '02-calendario');
});

test('[MCP-01.7] Agência → Integrações mostra a conexão e "Revogar" derruba o token na hora', async () => {
  await spaGoto(page, '/agencia/integracoes');
  const row = page.getByRole('row', { name: new RegExp(CLIENT_NAME) });
  await expect(row).toBeVisible();
  await expect(row).toContainText('E2E owner');
  await shot(page, '03-integracoes');

  await row.getByRole('button', { name: `Revogar ${CLIENT_NAME}` }).click();
  const dialog = page.getByRole('alertdialog', { name: `Revogar a conexão ${CLIENT_NAME}?` });
  await dialog.getByRole('button', { name: 'Revogar', exact: true }).click();
  await expect(page.getByText('Conexão revogada.')).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(CLIENT_NAME) })).toHaveCount(0);

  // A chamada seguinte com o mesmo token recebe 401 com o endereço dos metadados.
  const refused = await api('/api/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  expect(refused.status).toBe(401);
  expect(refused.headers.get('www-authenticate')).toContain('resource_metadata=');
});

test('[MCP-01.3] o MEMBER vê o aviso na tela de consentimento, sem botões', async ({ browser }) => {
  // Novo pedido do mesmo cliente; o teste segue o redirecionamento até a tela do web.
  const authorized = await api(authorizeUrl().slice(WEB_URL.length), { redirect: 'manual' });
  expect(authorized.status).toBe(302);
  const consent = new URL(authorized.headers.get('location')!);
  expect(consent.pathname).toBe('/mcp/autorizar');

  const member = await newClient(browser);
  try {
    await login(member, E2E.mcpMemberEmail, `${consent.pathname}${consent.search}`);
    await expect(member.getByText(MCP_MEMBER_FORBIDDEN_MESSAGE)).toBeVisible();
    await expect(member.getByRole('button', { name: 'Autorizar' })).toHaveCount(0);
    await expect(member.getByRole('button', { name: 'Cancelar' })).toHaveCount(0);
    await shot(member, '04-member');
  } finally {
    await member.context().close();
  }
});
