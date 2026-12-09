import { createHash, randomUUID } from 'node:crypto';
import { ConnectInviteTokenSchema } from '@crmsociais/shared';
import { describe, expect, it } from 'vitest';
import { buildInviteToken, hashInviteSecret, parseInviteToken } from './connect-invite-token';

const AGENCY = randomUUID();
const LOCATION = randomUUID();

describe('[CON-09.2] token do convite', () => {
  it('[CON-09.2] monta agência.sub-conta.segredo no formato do schema e lê os ids de volta', () => {
    const { token } = buildInviteToken(AGENCY, LOCATION);
    expect(ConnectInviteTokenSchema.safeParse({ token }).success).toBe(true);
    expect(parseInviteToken(token)).toEqual({
      agencyId: AGENCY,
      locationId: LOCATION,
      secret: token.split('.')[2],
    });
  });

  it('[CON-09.2] o hash guardado é o SHA-256 do segredo, nunca do token inteiro', () => {
    const { token, secretHash } = buildInviteToken(AGENCY, LOCATION);
    const secret = token.split('.')[2]!;
    expect(secretHash).toBe(createHash('sha256').update(secret).digest('hex'));
    expect(secretHash).toBe(hashInviteSecret(secret));
    expect(secretHash).not.toContain(secret);
  });

  it('[CON-09.2] segredo de 256 bits, diferente a cada convite', () => {
    const secrets = new Set(
      Array.from({ length: 50 }, () => buildInviteToken(AGENCY, LOCATION).token.split('.')[2]),
    );
    expect(secrets.size).toBe(50);
    for (const secret of secrets) expect(Buffer.from(secret!, 'base64url')).toHaveLength(32);
  });

  it.each([
    ['vazio', ''],
    ['duas partes', 'a'.repeat(22) + '.' + 'b'.repeat(43)],
    ['caractere fora do base64url', `${'a'.repeat(21)}+.${'a'.repeat(22)}.${'c'.repeat(43)}`],
    ['segredo curto', `${'a'.repeat(22)}.${'a'.repeat(22)}.${'c'.repeat(42)}`],
  ])('[CON-09.2] recusa token %s', (_case, token) => {
    expect(parseInviteToken(token)).toBeNull();
  });

  it('[CON-09.2] recusa grafia não canônica do id (mesmos bytes, bits finais trocados)', () => {
    const { token } = buildInviteToken(AGENCY, LOCATION);
    const [agency, location, secret] = token.split('.') as [string, string, string];
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(agency.at(-1)!);
    const twin = `${agency.slice(0, -1)}${alphabet[last ^ 1]}`;
    expect(Buffer.from(twin, 'base64url').equals(Buffer.from(agency, 'base64url'))).toBe(true);
    expect(parseInviteToken(`${twin}.${location}.${secret}`)).toBeNull();
  });

  it('recusa montar com id que não é uuid', () => {
    expect(() => buildInviteToken('x', LOCATION)).toThrow();
  });
});
