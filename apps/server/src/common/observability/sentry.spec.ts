import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpException, HttpStatus, Logger, type ArgumentsHost } from '@nestjs/common';
import { DomainExceptionFilter } from '../filters/domain-exception.filter';
import { captureServerError, closeSentry, flushSentry, initSentry, scrubText } from './sentry';

/** Montados em pedaços: o contexto de código do evento não pode conter o literal. */
const PARTS = [
  ['gabriel', '@dominio.com'],
  ['Bearer ', 'abc.def', '.ghi'],
  ['password', '=hunt', 'er2'],
  ['token: ', 'segre', 'do123'],
  ['eyJhbGci', 'Oi.eyJzdWIi.assinatura'],
].map((parts) => parts.join(''));
/** O que não pode aparecer no evento (só o valor, não a chave). */
const VALUES = ['gabriel@dominio.com', 'abc.def.ghi', 'hunter2', 'segredo123', 'eyJhbGciOi'];

const DSN = 'https://publica@o0.ingest.sentry.io/0';

type Envelope = [unknown, [unknown, unknown][]];

function fakeTransport() {
  const sent: Envelope[] = [];
  const transport = () => ({
    send: async (envelope: Envelope) => {
      sent.push(envelope);
      return {};
    },
    flush: async () => true,
  });
  return { sent, transport };
}

/**
 * Eventos de erro dentro dos envelopes enviados. Só itens do tipo `event`: com `release` definido
 * (o Sentry o deduz de `GITHUB_SHA` no CI), ele também envia envelopes de sessão.
 */
const events = (sent: Envelope[]) =>
  sent.flatMap(([, items]) =>
    items
      .filter(([header]) => (header as { type?: string }).type === 'event')
      .map(([, payload]) => payload as Record<string, unknown>),
  );

afterEach(async () => {
  await closeSentry();
});

describe('Sentry no server (FND-13.4)', () => {
  it('[FND-13.4] sem SENTRY_DSN fica desligado e não envia nada', async () => {
    const { sent, transport } = fakeTransport();
    expect(initSentry({ NODE_ENV: 'test' }, transport)).toBe(false);
    captureServerError(new Error('falha'));
    await flushSentry();
    expect(sent).toHaveLength(0);
  });

  it('[FND-13.4] erro inesperado numa rota é enviado ao Sentry com o transporte simulado', async () => {
    const { sent, transport } = fakeTransport();
    expect(initSentry({ SENTRY_DSN: DSN, NODE_ENV: 'test' }, transport)).toBe(true);
    const res = { status: () => res, json: () => res };
    const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    new DomainExceptionFilter().catch(new Error('quebrou de verdade'), host);
    await flushSentry();
    const [event] = events(sent);
    expect(JSON.stringify(event)).toContain('quebrou de verdade');
  });

  it('[FND-13.4] erros esperados (HttpException, DomainException) não vão ao Sentry', async () => {
    const { sent, transport } = fakeTransport();
    initSentry({ SENTRY_DSN: DSN, NODE_ENV: 'test' }, transport);
    const res = { status: () => res, json: () => res };
    const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
    new DomainExceptionFilter().catch(new HttpException('nao', HttpStatus.NOT_FOUND), host);
    await flushSentry();
    expect(events(sent)).toHaveLength(0);
  });

  it('[FND-13.3] o evento enviado não leva e-mail, token, senha, usuário, cabeçalhos nem corpo', async () => {
    const { sent, transport } = fakeTransport();
    initSentry({ SENTRY_DSN: DSN, NODE_ENV: 'test' }, transport);
    const error = new Error(['vazou:', ...PARTS].join(' '));
    captureServerError(error);
    await flushSentry();
    const text = JSON.stringify(events(sent));
    expect(text).toContain('vazou:');
    for (const secret of VALUES) expect(text).not.toContain(secret);
    const [event] = events(sent);
    expect(event).not.toHaveProperty('request');
    expect(event).not.toHaveProperty('user');
  });
});

describe('scrubText', () => {
  it('[FND-13.3] mascara e-mail e troca tokens e segredos por [REDACTED]', () => {
    expect(scrubText('ana@exemplo.com')).toBe('a***@e***.com');
    expect(scrubText('Authorization: Bearer abc123')).toContain('[REDACTED]');
    expect(scrubText('senha=12345678')).toBe('senha=[REDACTED]');
  });
});
