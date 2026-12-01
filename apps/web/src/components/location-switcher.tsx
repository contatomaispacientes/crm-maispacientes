import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronsUpDown, RotateCw } from 'lucide-react';
import type { LocationDto, Paginated } from '@crmsociais/shared';
import { get } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { cn } from '@/lib/utils';
import { switchLocationPath } from '@/layouts/navigation';
import type { LocationStatusInUrl } from '@/features/location/location-context';
import { LocationChip } from '@/components/location-chip';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

const SWITCHER_PAGE_SIZE = 50;

/**
 * Seletor de sub-conta com busca (FND-11.2, FND-11.3). A busca vai para a API: a agência pode ter
 * mais sub-contas do que cabe numa página. Trocar mantém a seção atual.
 */
export function LocationSwitcher({
  current,
  status = 'none',
  onNavigate,
}: {
  current: { id: string; name: string } | null;
  /** Sem `current`: há uma sub-conta na URL carregando ou com erro, ou nenhuma. */
  status?: LocationStatusInUrl;
  onNavigate?: () => void;
}) {
  const placeholder =
    status === 'loading' ? 'Carregando…' : status === 'error' ? 'Sub-conta indisponível' : 'Escolher…';
  const emptyLabel =
    status === 'loading'
      ? 'Carregando a sub-conta. Trocar de sub-conta'
      : status === 'error'
        ? 'Sub-conta indisponível. Trocar de sub-conta'
        : 'Escolher uma sub-conta';
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 250);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const query = useQuery({
    queryKey: ['locations', 'switcher', term],
    queryFn: ({ signal }) =>
      get<Paginated<LocationDto>>(
        '/locations',
        { status: 'ACTIVE', search: term || undefined, pageSize: SWITCHER_PAGE_SIZE },
        signal,
      ),
    enabled: open,
    placeholderData: (previous) => previous,
  });

  function select(id: string) {
    setOpen(false);
    setSearch('');
    onNavigate?.();
    if (id !== current?.id) navigate(switchLocationPath(pathname, id));
  }

  const items = query.data?.items ?? [];
  // Enquanto a resposta não é a da busca digitada, nada antigo fica selecionável: um Enter rápido
  // abriria o cliente errado.
  const searching = query.isPending || search.trim() !== term || query.isPlaceholderData;

  return (
    <Popover
      // Modal: dentro da gaveta (também modal), sem isso a lista não rola por toque nem pela roda.
      modal
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger
        className="group flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-sidebar-hover data-[state=open]:bg-sidebar-hover focus-visible:outline-sidebar-highlight"
        aria-label={current ? `Sub-conta atual: ${current.name}. Trocar de sub-conta` : emptyLabel}
      >
        {current ? (
          <LocationChip id={current.id} name={current.name} />
        ) : (
          <span
            aria-hidden
            className={cn(
              'size-8 shrink-0 rounded-md',
              status === 'loading'
                ? 'animate-pulse bg-sidebar-hover'
                : 'border border-dashed border-sidebar-muted/60',
            )}
          />
        )}
        <span className="min-w-0 flex-1">
          <span className="block text-[0.6875rem] leading-4 text-sidebar-muted">Sub-conta</span>
          <span
            className={cn(
              'block truncate text-[0.9375rem] leading-5 font-semibold',
              !current && 'font-medium text-sidebar-muted',
            )}
          >
            {current?.name ?? placeholder}
          </span>
        </span>
        <ChevronsUpDown
          aria-hidden
          className="size-4 shrink-0 text-sidebar-muted group-hover:text-sidebar-foreground"
        />
      </PopoverTrigger>

      <PopoverContent className="w-[min(20rem,calc(100vw-1.5rem))] p-0">
        <Command shouldFilter={false} label="Buscar sub-conta">
          <CommandInput value={search} onValueChange={setSearch} placeholder="Buscar sub-conta…" />
          <CommandList>
            {query.isError ? (
              <div role="alert" className="flex flex-col items-center gap-2 px-3 py-6 text-center text-sm">
                <span className="text-muted-foreground">Não deu para carregar as sub-contas.</span>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                  onClick={() => void query.refetch()}
                >
                  <RotateCw aria-hidden className="size-3.5" />
                  Tentar de novo
                </button>
              </div>
            ) : searching ? (
              <div role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
                {search.trim() ? 'Buscando…' : 'Carregando…'}
              </div>
            ) : (
              <>
                <CommandEmpty>
                  {term ? `Nenhuma sub-conta com “${term}”.` : 'Nenhuma sub-conta disponível.'}
                </CommandEmpty>
                {items.map((location) => (
                  <CommandItem key={location.id} value={location.id} onSelect={() => select(location.id)}>
                    <LocationChip id={location.id} name={location.name} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{location.name}</span>
                    {location.id === current?.id && (
                      <Check aria-label="Atual" className="size-4 text-primary" />
                    )}
                  </CommandItem>
                ))}
                {query.data && query.data.total > items.length && (
                  <p className="px-2 py-2 text-xs text-muted-foreground">
                    Mostrando {items.length} de {query.data.total}. Refine a busca.
                  </p>
                )}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
