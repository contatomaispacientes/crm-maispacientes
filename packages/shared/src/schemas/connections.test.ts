import { describe, expect, it } from 'vitest';
import {
  ConnectInviteCreateSchema,
  ConnectInviteListQuerySchema,
  ConnectInviteTokenSchema,
  GrantConfirmSchema,
  OAuthCallbackQuerySchema,
  OAuthStartSchema,
  PublicGrantConfirmSchema,
  PublicOAuthStartSchema,
  ReconnectSchema,
} from './connections.js';

const TOKEN = `${'a'.repeat(22)}.${'B'.repeat(22)}.${'-_9'.padEnd(43, 'c')}`;

describe('[CON-01.1] schemas das conexões', () => {
  it.each([
    ['OAuthStart', OAuthStartSchema, { provider: 'TIKTOK' }],
    ['Reconnect', ReconnectSchema, {}],
    ['GrantConfirm', GrantConfirmSchema, { externalIds: ['1'] }],
    ['ConnectInviteCreate', ConnectInviteCreateSchema, { platforms: ['INSTAGRAM'] }],
    ['ConnectInviteToken', ConnectInviteTokenSchema, { token: TOKEN }],
    ['PublicOAuthStart', PublicOAuthStartSchema, { token: TOKEN, provider: 'GOOGLE' }],
    ['PublicGrantConfirm', PublicGrantConfirmSchema, { token: TOKEN, externalIds: ['1'] }],
    ['ConnectInviteListQuery', ConnectInviteListQuerySchema, {}],
    ['OAuthCallbackQuery', OAuthCallbackQuerySchema, { code: 'c', state: 's' }],
  ])('[CON-01.1] %s aceita o válido e rejeita chave desconhecida', (_name, schema, valid) => {
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, locationId: 'x' }).success).toBe(false);
  });

  it('[CON-01.1] reconexão só escolhe caminho entre os dois do Instagram', () => {
    expect(ReconnectSchema.safeParse({ provider: 'META_INSTAGRAM' }).success).toBe(true);
    expect(ReconnectSchema.safeParse({ provider: 'TIKTOK' }).success).toBe(false);
  });

  it.each([
    ['vazio', []],
    ['repetidos', ['17841', '17841']],
    ['com caractere fora da lista', ["1' OR 1=1"]],
    ['longo demais', ['a'.repeat(129)]],
    ['mais de 50', Array.from({ length: 51 }, (_, i) => `id${i}`)],
  ])('[CON-01.1] externalIds %s são recusados', (_name, externalIds) => {
    expect(GrantConfirmSchema.safeParse({ externalIds }).success).toBe(false);
    expect(PublicGrantConfirmSchema.safeParse({ token: TOKEN, externalIds }).success).toBe(false);
  });

  it.each([
    '',
    'abc',
    `${'a'.repeat(22)}.${'b'.repeat(22)}`,
    TOKEN.slice(0, -1),
    `${TOKEN}x`,
    TOKEN.replace('-_9', '+/='),
    `${TOKEN}.${'d'.repeat(22)}`,
  ])('[CON-09.6] token de convite fora do formato é recusado: "%s"', (token) => {
    expect(ConnectInviteTokenSchema.safeParse({ token }).success).toBe(false);
  });
});

describe('[CON-09.6] validade do convite no schema', () => {
  const parse = (extra: object) => ConnectInviteCreateSchema.safeParse({ platforms: ['TIKTOK'], ...extra });

  it('[CON-09.6] padrão 7; aceita 1 e 30', () => {
    expect(parse({}).data?.validityDays).toBe(7);
    expect(parse({ validityDays: 1 }).success).toBe(true);
    expect(parse({ validityDays: 30 }).success).toBe(true);
  });

  it.each([0, 31, 1.5, -1, '7', null])('[CON-09.7] validade %s é recusada', (validityDays) => {
    expect(parse({ validityDays }).success).toBe(false);
  });

  it.each([[[]], [['TIKTOK', 'TIKTOK']], [['LINKEDIN']]])(
    '[CON-09.6] redes %j são recusadas',
    (platforms) => {
      expect(ConnectInviteCreateSchema.safeParse({ platforms }).success).toBe(false);
    },
  );
});
