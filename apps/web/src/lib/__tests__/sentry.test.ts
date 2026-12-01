import { beforeEach, describe, expect, it, vi } from 'vitest';

const init = vi.fn();
const reactErrorHandler = vi.fn(() => () => {});
vi.mock('@sentry/react', () => ({ init, reactErrorHandler }));

describe('Sentry no web', () => {
  beforeEach(() => {
    init.mockClear();
    reactErrorHandler.mockClear();
  });

  it('[FND-13.4] sem DSN, fica desligado', async () => {
    const { initSentry } = await import('@/lib/sentry');

    await expect(initSentry('')).resolves.toEqual({});

    expect(init).not.toHaveBeenCalled();
  });

  it('[FND-13.4] com DSN, captura os erros não tratados do React sem coletar dados pessoais', async () => {
    const { initSentry } = await import('@/lib/sentry');

    const options = await initSentry('https://chave@exemplo.invalid/1');

    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0]![0]).toMatchObject({
      dsn: 'https://chave@exemplo.invalid/1',
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
    });
    expect(Object.keys(options)).toEqual(['onUncaughtError', 'onCaughtError', 'onRecoverableError']);
  });
});
