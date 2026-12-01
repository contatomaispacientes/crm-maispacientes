import { describe, expect, it } from 'vitest';
import { loginPath, safeRedirect } from '@/lib/redirect';

describe('lib/redirect', () => {
  it('[FND-11.4] aceita caminho interno com query', () => {
    expect(safeRedirect('/l/abc/midia?busca=logo')).toBe('/l/abc/midia?busca=logo');
  });

  it.each([
    ['URL absoluta', 'https://malicioso.com/login'],
    ['protocolo relativo', '//malicioso.com'],
    ['barra invertida', '/\\malicioso.com'],
    ['javascript:', 'javascript:alert(1)'],
    ['sem barra inicial', 'malicioso.com'],
    ['caractere de controle', '/l/abc\n//malicioso.com'],
    ['tabulação no meio do esquema', '/\t/malicioso.com'],
    ['vazio', ''],
  ])('[FND-11.4] redirect externo é ignorado: %s', (_case, value) => {
    expect(safeRedirect(value)).toBe('/');
  });

  it('[FND-11.4] o login guarda a rota de destino só quando ela é interna', () => {
    expect(loginPath('/agencia/usuarios?pagina=2')).toBe(
      '/login?redirect=%2Fagencia%2Fusuarios%3Fpagina%3D2',
    );
    expect(loginPath('/')).toBe('/login');
    expect(loginPath('//malicioso.com')).toBe('/login');
  });
});
