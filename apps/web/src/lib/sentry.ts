import type { RootOptions } from 'react-dom/client';

/**
 * Sentry opcional (FND-13.4): sem `VITE_SENTRY_DSN`, nada é carregado nem enviado. O pacote só é
 * baixado quando há DSN. Sem dados pessoais (FND-13.3): o Sentry 11 coleta usuário, cookies,
 * cabeçalhos, corpos e query por padrão, então cada categoria é desligada.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  // A busca na query pode ter nome de cliente ou e-mail.
  urlQueryParams: false,
} as const;

export async function initSentry(
  dsn: string | undefined = import.meta.env.VITE_SENTRY_DSN,
): Promise<RootOptions> {
  if (!dsn) return {};
  const Sentry = await import('@sentry/react');
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    dataCollection: { ...SENTRY_DATA_COLLECTION, httpBodies: [] },
    // Erros não tratados (window.onerror e unhandledrejection) já entram pelas integrações padrão.
  });
  // Erros de renderização do React chegam por aqui.
  return {
    onUncaughtError: Sentry.reactErrorHandler(),
    onCaughtError: Sentry.reactErrorHandler(),
    onRecoverableError: Sentry.reactErrorHandler(),
  };
}
