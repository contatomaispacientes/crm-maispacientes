/**
 * Sai do app para outra origem (tela de consentimento da rede). Isolado num módulo para os
 * testes substituírem: o jsdom não navega de verdade.
 */
export function goToExternal(url: string): void {
  window.location.assign(url);
}
