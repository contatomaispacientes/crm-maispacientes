import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { json, mockApi } from '@/test/fetch-mock';
import { LOCATION_A, LOCATION_B, location, renderApp, signIn } from '@/test/render';

/** FND-11.8 e FND-NF6: seletor de sub-conta e upload funcionam só com o teclado. */
function twoLocations() {
  const items: LocationDto[] = [location(LOCATION_A, 'Clínica Alfa'), location(LOCATION_B, 'Clínica Beta')];
  return mockApi({
    [`GET /locations/${LOCATION_A}`]: () => json(location(LOCATION_A, 'Clínica Alfa')),
    [`GET /locations/${LOCATION_B}`]: () => json(location(LOCATION_B, 'Clínica Beta')),
    'GET /locations': () =>
      json({ items, page: 1, pageSize: 50, total: items.length } satisfies Paginated<LocationDto>),
    [`GET /locations/${LOCATION_A}/assets`]: () => json({ items: [], page: 1, pageSize: 24, total: 0 }),
    [`GET /locations/${LOCATION_B}/assets`]: () => json({ items: [], page: 1, pageSize: 24, total: 0 }),
  });
}

const menu = async () => within(await screen.findByRole('complementary', { name: 'Menu principal' }));

describe('navegação por teclado', () => {
  it('[FND-11.8] seletor: Enter abre, setas escolhem, Enter troca e Esc devolve o foco ao botão', async () => {
    const actor = userEvent.setup();
    signIn('OWNER');
    twoLocations();
    const { router } = renderApp(`/l/${LOCATION_A}/midia`);
    const nav = await menu();
    const trigger = await nav.findByRole('button', { name: /Sub-conta atual: Clínica Alfa/ });

    trigger.focus();
    await actor.keyboard('{Enter}');
    const search = await screen.findByRole('combobox', { name: 'Buscar sub-conta' });
    await waitFor(() => expect(search).toHaveFocus());

    // Esc fecha e o foco volta ao botão que abriu.
    await actor.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Buscar sub-conta' })).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());

    await actor.keyboard('{Enter}');
    await screen.findByRole('option', { name: /Clínica Beta/ });
    await actor.keyboard('{ArrowDown}{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/l/${LOCATION_B}/midia`));
  });

  it('[FND-11.8] upload: o botão é alcançável por Tab e Enter abre o seletor de arquivos', async () => {
    const actor = userEvent.setup();
    signIn('OWNER');
    twoLocations();
    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined);
    renderApp(`/l/${LOCATION_A}/midia`);

    const upload = (await screen.findAllByRole('button', { name: 'Enviar arquivos' }))[0]!;
    // Tab a partir do início da página chega ao botão sem passar por nada escondido ou inerte.
    document.body.focus();
    for (let i = 0; i < 40 && document.activeElement !== upload; i++) await actor.tab();
    expect(upload).toHaveFocus();

    await actor.keyboard('{Enter}');
    expect(click).toHaveBeenCalledTimes(1);
    await actor.keyboard(' ');
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('[FND-11.8] o campo de arquivo tem nome acessível e não entra na ordem de Tab', async () => {
    signIn('OWNER');
    twoLocations();
    renderApp(`/l/${LOCATION_A}/midia`);
    await screen.findAllByRole('button', { name: 'Enviar arquivos' });
    const input = screen.getByLabelText('Escolher arquivos', { selector: 'input' });
    expect(input).toHaveAttribute('hidden');
  });
});
