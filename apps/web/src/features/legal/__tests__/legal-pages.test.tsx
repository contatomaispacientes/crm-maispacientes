import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetSessionForTests } from '@/lib/auth';
import { renderApp } from '@/test/render';
import { LEGAL_INFO, PENDING_FIELDS, isPending } from '../legal-info';

const PAGES = [
  { path: '/privacidade', title: 'Política de Privacidade' },
  { path: '/termos', title: 'Termos de Uso' },
  { path: '/exclusao-de-dados', title: 'Exclusão de dados' },
] as const;

describe('páginas legais públicas', () => {
  it.each(PAGES)('$path abre sem login, com título, vigência e sumário', ({ path, title }) => {
    resetSessionForTests({ status: 'anonymous' });
    const { router } = renderApp(path);

    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText(`Vigente desde ${LEGAL_INFO.effectiveDate}`)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    expect(document.title).toContain(title);

    const toc = screen.getByRole('navigation', { name: 'Sumário' });
    const tocLinks = within(toc).getAllByRole('link');
    expect(tocLinks.length).toBeGreaterThan(2);
    for (const link of tocLinks) {
      const id = link.getAttribute('href')!.slice(1);
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  it.each(PAGES)('$path liga para as três páginas no rodapé', ({ path }) => {
    resetSessionForTests({ status: 'anonymous' });
    renderApp(path);
    const nav = screen.getByRole('navigation', { name: 'Informações legais' });
    expect(within(nav).getByRole('link', { name: 'Privacidade' })).toHaveAttribute('href', '/privacidade');
    expect(within(nav).getByRole('link', { name: 'Termos de uso' })).toHaveAttribute('href', '/termos');
    expect(within(nav).getByRole('link', { name: 'Exclusão de dados' })).toHaveAttribute(
      'href',
      '/exclusao-de-dados',
    );
  });

  it('marcadores [[PREENCHER]] aparecem na tela enquanto não forem preenchidos', () => {
    resetSessionForTests({ status: 'anonymous' });
    renderApp('/privacidade');
    if (PENDING_FIELDS.length === 0) {
      expect(screen.queryByText(/\[\[PREENCHER:/)).toBeNull();
      return;
    }
    expect(screen.getByRole('note')).toHaveTextContent(`${PENDING_FIELDS.length} dado(s)`);
    expect(screen.getAllByText(LEGAL_INFO.privacyEmail).length).toBeGreaterThan(0);
  });

  it('exclusão de dados traz prazo, pedido por e-mail e passos na rede', () => {
    resetSessionForTests({ status: 'anonymous' });
    renderApp('/exclusao-de-dados');
    expect(screen.getByText(/em até 15 dias/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Pedir a exclusão completa por e-mail/ })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /Remover o app nas configurações da rede/ }),
    ).toBeInTheDocument();
    if (!isPending(LEGAL_INFO.privacyEmail)) {
      expect(screen.getAllByRole('link', { name: LEGAL_INFO.privacyEmail })[0]).toHaveAttribute(
        'href',
        `mailto:${LEGAL_INFO.privacyEmail}`,
      );
    }
  });

  it('privacidade cita a política de Uso Limitado do Google e a LGPD', () => {
    resetSessionForTests({ status: 'anonymous' });
    renderApp('/privacidade');
    expect(screen.getByText(/Uso Limitado \(Limited Use\)/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Seus direitos/ })).toBeInTheDocument();
  });

  it('o login tem links para as três páginas', async () => {
    resetSessionForTests({ status: 'anonymous' });
    const { router } = renderApp('/login');
    const nav = screen.getByRole('navigation', { name: 'Informações legais' });
    expect(within(nav).getByRole('link', { name: 'Privacidade' })).toHaveAttribute('href', '/privacidade');
    expect(within(nav).getByRole('link', { name: 'Termos de uso' })).toHaveAttribute('href', '/termos');
    expect(within(nav).getByRole('link', { name: 'Exclusão de dados' })).toHaveAttribute(
      'href',
      '/exclusao-de-dados',
    );

    await userEvent.setup().click(within(nav).getByRole('link', { name: 'Privacidade' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/privacidade'));
  });
});
