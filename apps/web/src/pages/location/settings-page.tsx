import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Trash2, UserPlus, Users } from 'lucide-react';
import { toast } from 'sonner';
import {
  APPROVAL_MODE_DESCRIPTIONS,
  APPROVAL_MODE_LABELS,
  APPROVAL_MODES,
  LocationCreateSchema,
  LOCATION_ROLES,
  type ApprovalMode,
  type LocationCreateInput,
  type LocationDetailDto,
  type LocationRole,
  type MemberDto,
  z,
} from '@crmsociais/shared';
import { Field, FormError, Notice, SubmitButton } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { TimezoneField } from '@/components/timezone-field';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { approvalsApi } from '@/features/approvals/approvals-api';
import { locationApprovalMode } from '@/features/approvals/location-mode';
import { GoalsSettingsSection } from '@/features/goals/goals-settings';
import { ClaudeSettingsSection } from '@/features/mcp/claude-settings-section';
import { useCurrentLocation } from '@/features/location/location-context';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { hasCode } from '@/lib/auth-errors';
import { LOCATION_ROLE_LABEL } from '@/lib/labels';
import { locationApi } from '@/lib/location-api';
import { postErrorMessage } from '@/features/posts/post-errors';
import { useCan } from '@/lib/permissions';

/**
 * Configurações da sub-conta (FND-11.7): nome, fuso, modo de aprovação (APR-01.1), metas e alertas
 * (MTA-01.1, MTA-03.5), membros e as instruções do Claude (MCP-04.1).
 */
export function SettingsPage() {
  const location = useCurrentLocation();
  const can = useCan();
  if (!location) return null;
  const archived = location.status === 'ARCHIVED';
  return (
    <>
      <PageHeader title="Configurações" description="Dados da sub-conta e quem tem acesso a ela." />
      {archived && (
        <div className="mb-4">
          <Notice>Esta sub-conta está arquivada. Reative-a em Sub-contas para alterar qualquer coisa.</Notice>
        </div>
      )}
      <div className="space-y-6">
        <DetailsSection location={location} editable={can('LOCATIONS_MANAGE') && !archived} />
        <ApprovalSection location={location} editable={can('POSTS_PUBLISH') && !archived} />
        <GoalsSettingsSection locationId={location.id} editable={can('REPORTS_MANAGE') && !archived} />
        <MembersSection location={location} editable={can('USERS_MANAGE') && !archived} />
        {can('SOCIAL_ACCOUNTS_VIEW') && (
          <ClaudeSettingsSection location={location} canManageIntegrations={can('USERS_MANAGE')} />
        )}
      </div>
    </>
  );
}

function DetailsSection({ location, editable }: { location: LocationDetailDto; editable: boolean }) {
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof LocationCreateSchema>, unknown, LocationCreateInput>({
    resolver: zodResolver(LocationCreateSchema),
    defaultValues: { name: location.name, timezone: location.timezone },
  });
  const save = useMutation({
    mutationFn: (input: LocationCreateInput) => {
      const changes = {
        ...(input.name !== location.name && { name: input.name }),
        ...(input.timezone !== location.timezone && { timezone: input.timezone }),
      };
      return Object.keys(changes).length > 0
        ? locationApi.updateLocation(location.id, changes)
        : Promise.resolve(null);
    },
    onSuccess: async (saved) => {
      if (saved) await queryClient.invalidateQueries({ queryKey: ['locations'] });
      toast.success(saved ? 'Sub-conta atualizada.' : 'Nada para alterar.');
    },
  });
  const nameTaken = hasCode(save.error, 'LOCATION_NAME_TAKEN');
  const formError = save.isError && !nameTaken ? agencyErrorMessage(save.error) : null;

  return (
    <section aria-labelledby="dados-titulo" className="rounded-lg border bg-card p-4">
      <h2 id="dados-titulo" className="text-base font-semibold">
        Dados
      </h2>
      <form
        noValidate
        className="mt-3 max-w-md space-y-4"
        onSubmit={form.handleSubmit((input) => save.mutate(input))}
      >
        <FormError>{formError}</FormError>
        <Field
          label="Nome"
          maxLength={120}
          autoComplete="off"
          disabled={!editable}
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
        {editable ? (
          <SubmitButton pending={save.isPending}>Salvar</SubmitButton>
        ) : (
          <p className="text-muted-foreground">Só donos e administradores alteram estes dados.</p>
        )}
      </form>
    </section>
  );
}

/**
 * Modo de aprovação da sub-conta (APR-01.1): só quem tem `POSTS_PUBLISH` altera. A regra nova vale
 * para o que ainda não saiu; o status dos posts fica como está (APR-01.3).
 */
function ApprovalSection({ location, editable }: { location: LocationDetailDto; editable: boolean }) {
  const queryClient = useQueryClient();
  const current = locationApprovalMode(location);
  const [mode, setMode] = useState<ApprovalMode>(current);
  const save = useMutation({
    mutationFn: () => approvalsApi.setMode(location.id, mode),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['locations'] });
      toast.success('Modo de aprovação atualizado.');
    },
  });

  return (
    <section aria-labelledby="aprovacao-titulo" className="rounded-lg border bg-card p-4">
      <h2 id="aprovacao-titulo" className="text-base font-semibold">
        Aprovação
      </h2>
      <p className="text-muted-foreground">
        Com aprovação, o post só é publicado depois de aprovado. Mudar o modo vale para o que ainda não saiu.
      </p>
      <form
        noValidate
        className="mt-3 max-w-xl space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (mode !== current) save.mutate();
        }}
      >
        <FormError>{save.isError && postErrorMessage(save.error)}</FormError>
        <fieldset disabled={!editable} className="space-y-2">
          <legend className="sr-only">Modo de aprovação</legend>
          {APPROVAL_MODES.map((option) => (
            <label
              key={option}
              className="flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 has-[:checked]:border-primary has-[:checked]:bg-accent has-[:disabled]:cursor-not-allowed has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40"
            >
              <input
                type="radio"
                name="approval-mode"
                value={option}
                checked={mode === option}
                onChange={() => setMode(option)}
                aria-describedby={`aprovacao-${option}`}
                className="mt-1 size-4 shrink-0 accent-primary"
              />
              <span>
                <span className="block font-medium">{APPROVAL_MODE_LABELS[option]}</span>
                <span id={`aprovacao-${option}`} className="block text-sm text-muted-foreground">
                  {APPROVAL_MODE_DESCRIPTIONS[option]}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {editable ? (
          <SubmitButton pending={save.isPending} disabled={mode === current}>
            Salvar modo
          </SubmitButton>
        ) : (
          <p className="text-muted-foreground">Só quem publica posts altera o modo de aprovação.</p>
        )}
      </form>
    </section>
  );
}

function MembersSection({ location, editable }: { location: LocationDetailDto; editable: boolean }) {
  const [removing, setRemoving] = useState<MemberDto | null>(null);
  const queryClient = useQueryClient();
  const membersKey = ['members', location.id] as const;
  const query = useQuery({
    queryKey: membersKey,
    queryFn: ({ signal }) => locationApi.listMembers(location.id, signal),
  });

  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: LocationRole }) =>
      locationApi.setMember(location.id, userId, { role }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: membersKey });
      toast.success('Papel atualizado.');
    },
  });

  return (
    <section aria-labelledby="membros-titulo" className="rounded-lg border bg-card">
      <div className="p-4 pb-3">
        <h2 id="membros-titulo" className="text-base font-semibold">
          Membros
        </h2>
        <p className="text-muted-foreground">
          Donos e administradores acessam todas as sub-contas. Aqui ficam os membros com acesso só a esta.
        </p>
      </div>
      {editable && (
        <AddMember
          locationId={location.id}
          current={query.data ?? []}
          onAdded={() => queryClient.invalidateQueries({ queryKey: membersKey })}
        />
      )}
      <div className="px-4">
        <FormError>{changeRole.isError && agencyErrorMessage(changeRole.error)}</FormError>
      </div>
      <QueryStates
        query={query}
        isEmpty={(data) => data.length === 0}
        empty={
          <EmptyState
            icon={<Users aria-hidden className="size-6" />}
            title="Nenhum membro vinculado"
            description="Só donos e administradores acessam esta sub-conta por enquanto."
          />
        }
      >
        {(members) => (
          <Table>
            <caption className="sr-only">Membros da sub-conta</caption>
            <THead>
              <tr>
                <Th>Nome</Th>
                <Th>E-mail</Th>
                <Th>Papel</Th>
                {editable && <Th className="text-right">Ações</Th>}
              </tr>
            </THead>
            <TBody>
              {members.map((member) => (
                <tr key={member.userId}>
                  <Td className="font-medium">
                    {member.name}
                    {member.status !== 'ACTIVE' && (
                      <Badge tone="neutral" className="ml-2">
                        {member.status === 'PENDING' ? 'Convite pendente' : 'Inativo'}
                      </Badge>
                    )}
                  </Td>
                  <Td>{member.email}</Td>
                  <Td>
                    {editable ? (
                      <div className="w-36">
                        <Select
                          aria-label={`Papel de ${member.name}`}
                          value={member.role}
                          disabled={changeRole.isPending}
                          onChange={(event) =>
                            changeRole.mutate({
                              userId: member.userId,
                              role: event.target.value as LocationRole,
                            })
                          }
                        >
                          {LOCATION_ROLES.map((role) => (
                            <option key={role} value={role}>
                              {LOCATION_ROLE_LABEL[role]}
                            </option>
                          ))}
                        </Select>
                      </div>
                    ) : (
                      LOCATION_ROLE_LABEL[member.role]
                    )}
                  </Td>
                  {editable && (
                    <Td>
                      <div className="flex justify-end">
                        <Button variant="ghost" size="sm" onClick={() => setRemoving(member)}>
                          <Trash2 aria-hidden />
                          Remover <span className="sr-only">{member.name}</span>
                        </Button>
                      </div>
                    </Td>
                  )}
                </tr>
              ))}
            </TBody>
          </Table>
        )}
      </QueryStates>
      {removing && (
        <RemoveDialog
          locationId={location.id}
          member={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => queryClient.invalidateQueries({ queryKey: membersKey })}
        />
      )}
    </section>
  );
}

function AddMember({
  locationId,
  current,
  onAdded,
}: {
  locationId: string;
  current: MemberDto[];
  onAdded: () => Promise<unknown>;
}) {
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<LocationRole>('VIEWER');
  const candidates = useQuery({
    queryKey: ['member-candidates'],
    queryFn: ({ signal }) => locationApi.listMemberCandidates('', signal),
  });
  const linked = new Set(current.map((member) => member.userId));
  const options = (candidates.data?.items ?? []).filter((user) => !linked.has(user.id));

  const add = useMutation({
    mutationFn: () => locationApi.setMember(locationId, userId, { role }),
    onSuccess: async () => {
      await onAdded();
      setUserId('');
      toast.success('Membro incluído.');
    },
  });

  return (
    <form
      className="flex flex-wrap items-end gap-3 border-y bg-background/50 px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (userId) add.mutate();
      }}
    >
      <div className="w-full sm:w-64">
        <label htmlFor="novo-membro" className="mb-1.5 block font-medium">
          Incluir membro
        </label>
        <Select id="novo-membro" value={userId} onChange={(event) => setUserId(event.target.value)}>
          <option value="">{options.length ? 'Escolha um usuário' : 'Nenhum usuário disponível'}</option>
          {options.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name} ({user.email})
            </option>
          ))}
        </Select>
      </div>
      <div className="w-full sm:w-40">
        <label htmlFor="novo-papel" className="mb-1.5 block font-medium">
          Papel
        </label>
        <Select
          id="novo-papel"
          value={role}
          onChange={(event) => setRole(event.target.value as LocationRole)}
        >
          {LOCATION_ROLES.map((r) => (
            <option key={r} value={r}>
              {LOCATION_ROLE_LABEL[r]}
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" disabled={!userId || add.isPending}>
        <UserPlus aria-hidden />
        Incluir
      </Button>
      {add.isError && (
        <div className="w-full">
          <FormError>{agencyErrorMessage(add.error)}</FormError>
        </div>
      )}
    </form>
  );
}

function RemoveDialog({
  locationId,
  member,
  onClose,
  onRemoved,
}: {
  locationId: string;
  member: MemberDto;
  onClose: () => void;
  onRemoved: () => Promise<unknown>;
}) {
  const remove = useMutation({
    mutationFn: () => locationApi.removeMember(locationId, member.userId),
    onSuccess: async () => {
      await onRemoved();
      toast.success('Membro removido.');
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Remover ${member.name}?`}
        description="A pessoa perde o acesso a esta sub-conta. A conta dela na agência continua."
      >
        <FormError>{remove.isError && agencyErrorMessage(remove.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={remove.isPending} onClick={() => remove.mutate()}>
            Remover
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
