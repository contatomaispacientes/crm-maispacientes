import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link } from 'react-router';
import { Archive, Building2, Pencil, Plus, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_TIMEZONE,
  LocationCreateSchema,
  type LocationCreateInput,
  type LocationDto,
  type LocationStatus,
  z,
} from '@crmsociais/shared';
import { Field, FormError, SubmitButton } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { SearchBox } from '@/components/search-box';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { agencyApi } from '@/lib/agency-api';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { hasCode } from '@/lib/auth-errors';
import { formatDate, timezoneOptions } from '@/lib/format';
import { pick, useListParams } from '@/lib/list-params';
import { locationPath } from '@/layouts/navigation';

const PAGE_SIZE = 20;
const FILTERS = ['ativas', 'arquivadas', 'todas'] as const;
const FILTER_STATUS: Record<(typeof FILTERS)[number], LocationStatus | undefined> = {
  ativas: 'ACTIVE',
  arquivadas: 'ARCHIVED',
  todas: undefined,
};

/** Sub-contas da agência (FND-04.1, FND-11.7): criar, renomear, fuso, arquivar e reativar. */
export function LocationsPage() {
  const { params, update, page } = useListParams();
  const search = params.get('busca') ?? '';
  const filter = pick(params.get('situacao'), FILTERS, 'ativas');
  const [editing, setEditing] = useState<LocationDto | 'new' | null>(null);
  const [toggling, setToggling] = useState<LocationDto | null>(null);

  const query = useQuery({
    queryKey: ['locations', 'agency', { page, search, filter }],
    queryFn: ({ signal }) =>
      agencyApi.listLocations({ page, pageSize: PAGE_SIZE, search, status: FILTER_STATUS[filter] }, signal),
    placeholderData: (previous) => previous,
  });

  return (
    <>
      <PageHeader
        title="Sub-contas"
        description="Cada cliente é uma sub-conta, com mídia, redes e posts separados dos demais."
        actions={
          <Button onClick={() => setEditing('new')}>
            <Plus aria-hidden />
            Nova sub-conta
          </Button>
        }
      />
      <div className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-center gap-3 border-b p-3">
          <SearchBox label="Buscar sub-conta" value={search} onChange={(value) => update({ busca: value })} />
          <div className="w-full sm:w-44">
            <Select
              aria-label="Situação"
              value={filter}
              onChange={(event) => update({ situacao: event.target.value }, { situacao: 'ativas' })}
            >
              <option value="ativas">Ativas</option>
              <option value="arquivadas">Arquivadas</option>
              <option value="todas">Todas</option>
            </Select>
          </div>
        </div>
        <QueryStates
          query={query}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<Building2 aria-hidden className="size-6" />}
              title={
                search || filter !== 'ativas' ? 'Nenhuma sub-conta encontrada' : 'Nenhuma sub-conta ainda'
              }
              description={
                search || filter !== 'ativas'
                  ? 'Tente outra busca ou mude a situação.'
                  : 'Crie a primeira sub-conta para começar a cadastrar um cliente.'
              }
              action={
                !search && filter === 'ativas' ? (
                  <Button onClick={() => setEditing('new')}>
                    <Plus aria-hidden />
                    Nova sub-conta
                  </Button>
                ) : undefined
              }
            />
          }
        >
          {(data) => (
            <>
              <Table>
                <caption className="sr-only">Sub-contas da agência</caption>
                <THead>
                  <tr>
                    <Th>Nome</Th>
                    <Th>Fuso horário</Th>
                    <Th>Situação</Th>
                    <Th>Criada em</Th>
                    <Th className="text-right">Ações</Th>
                  </tr>
                </THead>
                <TBody>
                  {data.items.map((item) => (
                    <tr key={item.id}>
                      <Td className="font-medium">
                        {item.status === 'ACTIVE' ? (
                          <Link className="hover:underline" to={locationPath(item.id)}>
                            {item.name}
                          </Link>
                        ) : (
                          item.name
                        )}
                      </Td>
                      <Td>{item.timezone}</Td>
                      <Td>
                        <Badge tone={item.status === 'ACTIVE' ? 'success' : 'neutral'}>
                          {item.status === 'ACTIVE' ? 'Ativa' : 'Arquivada'}
                        </Badge>
                      </Td>
                      <Td>{formatDate(item.createdAt)}</Td>
                      <Td>
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="sm" onClick={() => setEditing(item)}>
                            <Pencil aria-hidden />
                            Editar <span className="sr-only">{item.name}</span>
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setToggling(item)}>
                            {item.status === 'ACTIVE' ? <Archive aria-hidden /> : <RotateCcw aria-hidden />}
                            {item.status === 'ACTIVE' ? 'Arquivar' : 'Reativar'}{' '}
                            <span className="sr-only">{item.name}</span>
                          </Button>
                        </div>
                      </Td>
                    </tr>
                  ))}
                </TBody>
              </Table>
              <Pagination
                page={data.page}
                pageSize={data.pageSize}
                total={data.total}
                onChange={(next) => update({ pagina: String(next) })}
              />
            </>
          )}
        </QueryStates>
      </div>

      {editing && <LocationFormDialog target={editing} onClose={() => setEditing(null)} />}
      {toggling && <ToggleDialog location={toggling} onClose={() => setToggling(null)} />}
    </>
  );
}

function LocationFormDialog({ target, onClose }: { target: LocationDto | 'new'; onClose: () => void }) {
  const queryClient = useQueryClient();
  const creating = target === 'new';
  const form = useForm<z.input<typeof LocationCreateSchema>, unknown, LocationCreateInput>({
    resolver: zodResolver(LocationCreateSchema),
    defaultValues: creating
      ? { name: '', timezone: DEFAULT_TIMEZONE }
      : { name: target.name, timezone: target.timezone },
  });

  const save = useMutation({
    mutationFn: (input: LocationCreateInput) => {
      if (creating) return agencyApi.createLocation(input);
      // PATCH só com o que mudou: o schema recusa corpo vazio e preserva o resto.
      const changes = {
        ...(input.name !== target.name && { name: input.name }),
        ...(input.timezone !== target.timezone && { timezone: input.timezone }),
      };
      return Object.keys(changes).length > 0
        ? agencyApi.updateLocation(target.id, changes)
        : Promise.resolve(null);
    },
    onSuccess: async (saved) => {
      if (saved) await queryClient.invalidateQueries({ queryKey: ['locations'] });
      toast.success(creating ? 'Sub-conta criada.' : saved ? 'Sub-conta atualizada.' : 'Nada para alterar.');
      onClose();
    },
  });

  const nameTaken = hasCode(save.error, 'LOCATION_NAME_TAKEN');
  const formError = save.isError && !nameTaken ? agencyErrorMessage(save.error) : null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title={creating ? 'Nova sub-conta' : 'Editar sub-conta'}
          description={creating ? 'O nome do cliente e o fuso usado nos horários dos posts.' : undefined}
        />
        <form noValidate className="space-y-4" onSubmit={form.handleSubmit((input) => save.mutate(input))}>
          <FormError>{formError}</FormError>
          <Field
            label="Nome"
            autoFocus
            maxLength={120}
            autoComplete="off"
            error={
              nameTaken
                ? agencyErrorMessage(save.error)
                : form.formState.errors.name && 'O nome precisa ter de 2 a 120 caracteres.'
            }
            {...form.register('name')}
          />
          <TimezoneField
            register={form.register('timezone')}
            invalid={Boolean(form.formState.errors.timezone)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={onClose}>
              Cancelar
            </Button>
            <SubmitButton pending={save.isPending}>{creating ? 'Criar sub-conta' : 'Salvar'}</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TimezoneField({ register, invalid }: { register: UseFormRegisterReturn; invalid: boolean }) {
  const listId = 'fusos-horarios';
  return (
    <>
      <Field
        label="Fuso horário"
        list={listId}
        autoComplete="off"
        spellCheck={false}
        hint="Identificador IANA, como America/Sao_Paulo."
        error={invalid ? 'Use um fuso válido, como America/Sao_Paulo.' : undefined}
        {...register}
      />
      <datalist id={listId}>
        {timezoneOptions().map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
    </>
  );
}

function ToggleDialog({ location, onClose }: { location: LocationDto; onClose: () => void }) {
  const queryClient = useQueryClient();
  const archiving = location.status === 'ACTIVE';
  const toggle = useMutation({
    mutationFn: () =>
      archiving ? agencyApi.archiveLocation(location.id) : agencyApi.unarchiveLocation(location.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['locations'] });
      toast.success(archiving ? 'Sub-conta arquivada.' : 'Sub-conta reativada.');
      onClose();
    },
  });

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={archiving ? `Arquivar ${location.name}?` : `Reativar ${location.name}?`}
        description={
          archiving
            ? 'A sub-conta some do seletor e deixa de aceitar alterações. Os dados são mantidos e você pode reativar depois.'
            : 'A sub-conta volta ao seletor e a aceitar alterações.'
        }
      >
        <FormError>{toggle.isError && agencyErrorMessage(toggle.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button
            variant={archiving ? 'destructive' : 'default'}
            size="lg"
            disabled={toggle.isPending}
            onClick={() => toggle.mutate()}
          >
            {archiving ? 'Arquivar' : 'Reativar'}
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
