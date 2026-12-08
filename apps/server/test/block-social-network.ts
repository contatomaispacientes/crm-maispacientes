/**
 * Nenhum teste fala com as redes (CON-NF2): `fetch` real para os domínios delas falha na hora.
 * Teste de contrato de adapter troca o `fetch` com `vi.stubGlobal`, que passa por cima desta trava.
 */
const SOCIAL_DOMAINS = [
  'facebook.com',
  'facebook.net',
  'fbcdn.net',
  'instagram.com',
  'cdninstagram.com',
  'tiktok.com',
  'tiktokapis.com',
  'tiktokcdn.com',
  'google.com',
  'googleapis.com',
  'googleusercontent.com',
  'youtube.com',
  'ggpht.com',
];

const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (SOCIAL_DOMAINS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) {
    return Promise.reject(new Error(`fetch para ${hostname} bloqueado nos testes (CON-NF2)`));
  }
  return realFetch(input, init);
};
