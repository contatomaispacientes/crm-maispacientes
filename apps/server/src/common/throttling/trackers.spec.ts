import { describe, expect, it } from 'vitest';
import { trackerFor } from './trackers';

const SECRET = 'segredo-de-teste-com-32-caracteres!!';
const IP = '203.0.113.7';

describe('[FND-07.1] rastreadores do rate limit', () => {
  it('[FND-07.1] anonymous = IP; IPv6 é agrupado por /64', () => {
    expect(trackerFor('anonymous', { ip: IP }, SECRET)).toBe(IP);
    const a = trackerFor('anonymous', { ip: '2001:db8:1:2::1' }, SECRET);
    const b = trackerFor('anonymous', { ip: '2001:db8:1:2:ffff::9' }, SECRET);
    const c = trackerFor('anonymous', { ip: '2001:db8:1:3::1' }, SECRET);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('[FND-07.1] authenticated = usuário; upload = usuário + sub-conta', () => {
    expect(trackerFor('authenticated', { ip: IP, userId: 'u1' }, SECRET)).toBe('u1');
    expect(trackerFor('upload', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
  });

  it('[MET-08.3] metrics_read = usuário + sub-conta', () => {
    expect(trackerFor('metrics_read', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
  });

  it('[LOP-05.3] imports = usuário + sub-conta', () => {
    expect(trackerFor('imports', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
  });

  it('[NOT-05.3] notifications_read e notifications_write = usuário', () => {
    expect(trackerFor('notifications_read', { ip: IP, userId: 'u1' }, SECRET)).toBe('u1');
    expect(trackerFor('notifications_write', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1');
  });

  it('[REL-05.3] agency_overview = usuário; exports e reports = usuário + sub-conta', () => {
    expect(trackerFor('agency_overview', { ip: IP, userId: 'u1' }, SECRET)).toBe('u1');
    expect(trackerFor('exports', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
    expect(trackerFor('reports', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
  });

  it('[CMP-NF4] posts_bulk = usuário + sub-conta', () => {
    expect(trackerFor('posts_bulk', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
    expect(trackerFor('posts_bulk', { ip: IP, userId: 'u1', locationId: 'l2' }, SECRET)).toBe('u1:l2');
  });

  it('[AGE-NF7] posts_write = usuário + sub-conta', () => {
    expect(trackerFor('posts_write', { ip: IP, userId: 'u1', locationId: 'l1' }, SECRET)).toBe('u1:l1');
    expect(trackerFor('posts_write', { ip: IP, userId: 'u1', locationId: 'l2' }, SECRET)).toBe('u1:l2');
  });

  it('[FND-07.2] auth = IP + HMAC do e-mail normalizado, sem o e-mail em claro', () => {
    const one = trackerFor('auth', { ip: IP, body: { email: '  Dono@Clinica.com ' } }, SECRET);
    const two = trackerFor('auth', { ip: IP, body: { email: 'dono@clinica.com' } }, SECRET);
    expect(one).toBe(two);
    expect(one.startsWith(`${IP}:`)).toBe(true);
    expect(one.slice(IP.length + 1)).toMatch(/^[0-9a-f]{64}$/);
    expect(trackerFor('auth', { ip: IP, body: { email: 'dono@clinica.com' } }, `${SECRET}x`)).not.toBe(one);
  });

  it('[FND-07.1] auth sem e-mail: IP + usuário com sessão, só IP sem sessão', () => {
    expect(trackerFor('auth', { ip: IP, userId: 'u1', body: { code: '123456' } }, SECRET)).toBe(`${IP}:u1`);
    expect(trackerFor('auth', { ip: IP }, SECRET)).toBe(IP);
    // O corpo ainda não passou pelo zod: tipos inesperados não derrubam o guard.
    for (const body of [null, 'texto', { email: ['a@b.com'] }, { email: '   ' }]) {
      expect(trackerFor('auth', { ip: IP, body }, SECRET)).toBe(IP);
    }
  });

  it('[FND-07.2] invite = IP + HMAC do token; sem token, só IP', () => {
    const tracker = trackerFor('invite', { ip: IP, body: { token: 'token-super-secreto' } }, SECRET);
    expect(tracker.slice(IP.length + 1)).toMatch(/^[0-9a-f]{64}$/);
    expect(tracker).not.toContain('token-super-secreto');
    expect(trackerFor('invite', { ip: IP, body: {} }, SECRET)).toBe(IP);
  });

  it('[APR-06.3] approval_public = IP + HMAC do token do link; sem token, só IP', () => {
    const tracker = trackerFor('approval_public', { ip: IP, body: { token: 'link-secreto' } }, SECRET);
    expect(tracker.startsWith(`${IP}:`)).toBe(true);
    expect(tracker.slice(IP.length + 1)).toMatch(/^[0-9a-f]{64}$/);
    expect(tracker).not.toContain('link-secreto');
    expect(trackerFor('approval_public', { ip: IP, body: { token: 'outro' } }, SECRET)).not.toBe(tracker);
    expect(trackerFor('approval_public', { ip: IP, body: {} }, SECRET)).toBe(IP);
  });

  it('[CON-NF3] oauth = IP + usuário; sem sessão, só IP', () => {
    expect(trackerFor('oauth', { ip: IP, userId: 'u1' }, SECRET)).toBe(`${IP}:u1`);
    expect(trackerFor('oauth', { ip: IP }, SECRET)).toBe(IP);
  });

  it('[CON-NF3] connect_invite = só IP, mesmo variando o token ou com sessão', () => {
    expect(trackerFor('connect_invite', { ip: IP, userId: 'u1', body: { token: 'a' } }, SECRET)).toBe(IP);
  });

  it('[MCP-05.3] mcp_tools e mcp_media por autorização; token, registro e authorize por IP', () => {
    expect(trackerFor('mcp_tools', { ip: IP, userId: 'u1', authorizationId: 'a1' }, SECRET)).toBe('mcp:a1');
    expect(trackerFor('mcp_media', { ip: IP, authorizationId: 'a1' }, SECRET)).toBe('mcp:a1');
    expect(trackerFor('mcp_tools', { ip: IP }, SECRET)).toBe(IP);
    for (const name of ['mcp_token', 'mcp_register', 'mcp_authorize'] as const) {
      expect(trackerFor(name, { ip: IP, userId: 'u1', authorizationId: 'a1' }, SECRET)).toBe(IP);
    }
  });
});
