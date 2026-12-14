import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetSessionForTests } from '@/lib/auth';
import { renderApp } from '@/test/render';
import { CONTATO_PRIVACIDADE } from '../legal-config';

const PAGES = [
  { path: '/privacidade', title: 'Política de Privacidade' },
  { path: '/termos', title: 'Termos de Uso' },
  { path: '/exclusao-de-dados', title: 'Exclusão de dados' },
] as const;

describe('páginas legais públicas', () => {
  it.each(PAGES)('$path abre sem login, com título e data', ({ path, title }) => {
    resetSessionForTests({ status: 'anonymous' });
    const { router } = renderApp(path);

    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText('Última atualização: 14/12/2026')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    expect(document.title).toContain(title);
  });

  it('privacidade e exclusão mostram o contato configurado', () => {
    resetSessionForTests({ status: 'anonymous' });
    renderApp('/exclusao-de-dados');
    expect(screen.getAllByText(CONTATO_PRIVACIDADE).length).toBeGreaterThan(0);
    expect(screen.getByText(/até 30 dias/)).toBeInTheDocument();
  });

  it('o login tem links para as três páginas', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { router } = renderApp('/login');
    const nav = screen.getByRole('navigation', { name: 'Informações legais' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacidade' })).toHaveAttribute('href', '/privacidade');
    expect(screen.getByRole('link', { name: 'Termos de uso' })).toHaveAttribute('href', '/termos');
    expect(screen.getByRole('link', { name: 'Exclusão de dados' })).toHaveAttribute(
      'href',
      '/exclusao-de-dados',
    );

    await userEvent.setup().click(screen.getByRole('link', { name: 'Privacidade' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/privacidade'));
  });
});
