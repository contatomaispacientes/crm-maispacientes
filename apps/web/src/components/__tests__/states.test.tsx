import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useQuery } from '@tanstack/react-query';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { get } from '@/lib/api';
import { apiError, json, mockApi } from '@/test/fetch-mock';
import { renderWithClient, signIn } from '@/test/render';
import { EmptyState, QueryStates } from '@/components/states';

function List() {
  const query = useQuery({
    queryKey: ['list'],
    queryFn: () => get<Paginated<LocationDto>>('/locations'),
  });
  return (
    <QueryStates
      query={query}
      isEmpty={(data) => data.items.length === 0}
      empty={<EmptyState title="Nenhuma sub-conta ainda" description="Crie a primeira." />}
    >
      {(data) => (
        <ul>
          {data.items.map((item) => (
            <li key={item.id}>{item.name}</li>
          ))}
        </ul>
      )}
    </QueryStates>
  );
}

const page = (names: string[]) =>
  json({
    items: names.map((name) => ({ id: name, name })),
    page: 1,
    pageSize: 20,
    total: names.length,
  });

describe('estados de lista', () => {
  it('[FND-11.6] carregando e depois vazio, com a explicação do que fazer', async () => {
    signIn();
    mockApi({ 'GET /locations': () => page([]) });

    renderWithClient(<List />);

    expect(screen.getByRole('status')).toHaveTextContent('Carregando…');
    expect(await screen.findByRole('heading', { name: 'Nenhuma sub-conta ainda' })).toBeInTheDocument();
    expect(screen.getByText('Crie a primeira.')).toBeInTheDocument();
  });

  it('[FND-11.6] erro mostra a mensagem da API e "Tentar de novo" refaz a consulta', async () => {
    const user = userEvent.setup();
    signIn();
    let attempts = 0;
    mockApi({
      'GET /locations': () => {
        attempts += 1;
        return attempts === 1
          ? apiError(500, 'INTERNAL_ERROR', 'Erro inesperado no servidor')
          : page(['Alfa']);
      },
    });

    renderWithClient(<List />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Erro inesperado no servidor');
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));

    expect(await screen.findByText('Alfa')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it('[FND-11.6] falha de rede tem mensagem em português', async () => {
    signIn();
    mockApi({
      'GET /locations': () => {
        throw new TypeError('Failed to fetch');
      },
    });

    renderWithClient(<List />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Verifique a conexão');
  });
});
