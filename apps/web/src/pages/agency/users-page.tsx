import { type ComponentProps, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { KeyRound, Mail, Pencil, Plus, Power, ShieldOff, Users } from 'lucide-react';
import { toast } from 'sonner';
import {
  AGENCY_ROLES,
  type AgencyRole,
  UserInviteSchema,
  type UserInviteInput,
  type UserDto,
  type UserSort,
  type UserStatus,
  USER_STATUSES,
  AgencyRoleEnum,
  PersonNameSchema,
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
import { formatDateTime } from '@/lib/format';
import { AGENCY_ROLE_LABEL } from '@/lib/labels';
import { pick, useListParams } from '@/lib/list-params';
import { useCan } from '@/lib/permissions';
import { useSession } from '@/lib/auth';

const PAGE_SIZE = 20;
const SORTS = ['name_asc', 'created_desc', 'last_login_desc'] as const satisfies readonly UserSort[];
const SORT_LABEL: Record<UserSort, string> = {
  name_asc: 'Nome (A–Z)',
  created_desc: 'Mais recentes',
  last_login_desc: 'Último acesso',
};
const STATUS_LABEL: Record<UserStatus, string> = {
  ACTIVE: 'Ativo',
  INACTIVE: 'Desativado',
  PENDING: 'Convite pendente',
};
const STATUS_TONE: Record<UserStatus, 'success' | 'neutral' | 'warning'> = {
  ACTIVE: 'success',
  INACTIVE: 'neutral',
  PENDING: 'warning',
};

const EditSchema = z.strictObject({ name: PersonNameSchema, agencyRole: AgencyRoleEnum });
type Values = z.infer<typeof EditSchema>;

type Action =
  | { kind: 'invite' }
  | { kind: 'edit'; user: UserDto }
  | { kind: 'toggle'; user: UserDto }
  | { kind: 'reset'; user: UserDto };

/** Usuários da agência (FND-05.1, 05.4, 03.6, FND-11.7). */
export function UsersPage() {
  const { params, update, page } = useListParams();
  const can = useCan();
  const { user: me } = useSession();
  const search = params.get('busca') ?? '';
  const agencyRole = pick(params.get('papel'), ['', ...AGENCY_ROLES] as const, '');
  const status = pick(params.get('situacao'), ['', ...USER_STATUSES] as const, '');
  const sort = pick(params.get('ordem'), SORTS, 'name_asc');
  const [action, setAction] = useState<Action | null>(null);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['users', { page, search, agencyRole, status, sort }],
    queryFn: ({ signal }) =>
      agencyApi.listUsers({ page, pageSize: PAGE_SIZE, search, agencyRole, status, sort }, signal),
    placeholderData: (previous) => previous,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['users'] });

  const resend = useMutation({
    mutationFn: (id: string) => agencyApi.resendInvite(id),
    onSuccess: () => toast.success('Convite reenviado. O link anterior deixou de valer.'),
    onError: (error) => toast.error(agencyErrorMessage(error)),
  });

  const filtered = Boolean(search || agencyRole || status);
  // OWNER só é gerenciado por OWNER (USERS_MANAGE_OWNERS).
  const canManage = (target: UserDto) => target.agencyRole !== 'OWNER' || can('USERS_MANAGE_OWNERS');

  return (
    <>
      <PageHeader
        title="Usuários"
        description="Quem acessa a agência. O acesso de cada pessoa às sub-contas é definido nas configurações da sub-conta."
        actions={
          <Button onClick={() => setAction({ kind: 'invite' })}>
            <Plus aria-hidden />
            Convidar usuário
          </Button>
        }
      />
      <div className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-center gap-3 border-b p-3">
          <SearchBox
            label="Buscar por nome ou e-mail"
            value={search}
            onChange={(value) => update({ busca: value })}
          />
          <div className="w-full sm:w-40">
            <Select aria-label="Papel" value={agencyRole} onChange={(e) => update({ papel: e.target.value })}>
              <option value="">Todos os papéis</option>
              {AGENCY_ROLES.map((role) => (
                <option key={role} value={role}>
                  {AGENCY_ROLE_LABEL[role]}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-full sm:w-48">
            <Select
              aria-label="Situação"
              value={status}
              onChange={(e) => update({ situacao: e.target.value })}
            >
              <option value="">Todas as situações</option>
              {USER_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {STATUS_LABEL[item]}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-full sm:w-44">
            <Select
              aria-label="Ordenar por"
              value={sort}
              onChange={(e) => update({ ordem: e.target.value }, { ordem: 'name_asc' })}
            >
              {SORTS.map((item) => (
                <option key={item} value={item}>
                  {SORT_LABEL[item]}
                </option>
              ))}
            </Select>
          </div>
        </div>
        <QueryStates
          query={query}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<Users aria-hidden className="size-6" />}
              title={filtered ? 'Nenhum usuário encontrado' : 'Nenhum usuário ainda'}
              description={
                filtered ? 'Tente outra busca ou limpe os filtros.' : 'Convide a equipe por e-mail.'
              }
            />
          }
        >
          {(data) => (
            <>
              <Table>
                <caption className="sr-only">Usuários da agência</caption>
                <THead>
                  <tr>
                    <Th>Usuário</Th>
                    <Th>Papel</Th>
                    <Th>Situação</Th>
                    <Th>2 etapas</Th>
                    <Th>Último acesso</Th>
                    <Th className="text-right">Ações</Th>
                  </tr>
                </THead>
                <TBody>
                  {data.items.map((item) => {
                    const manageable = canManage(item);
                    const self = item.id === me?.id;
                    return (
                      <tr key={item.id}>
                        <Td>
                          <div className="font-medium break-words">{item.name}</div>
                          <div className="break-all text-muted-foreground">{item.email}</div>
                        </Td>
                        <Td>{AGENCY_ROLE_LABEL[item.agencyRole]}</Td>
                        <Td>
                          <Badge tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</Badge>
                        </Td>
                        <Td>{item.totpEnabled ? 'Ativas' : 'Não ativadas'}</Td>
                        <Td>{item.lastLoginAt ? formatDateTime(item.lastLoginAt) : 'Nunca'}</Td>
                        <Td>
                          <div className="flex flex-wrap justify-end gap-1">
                            {manageable && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setAction({ kind: 'edit', user: item })}
                              >
                                <Pencil aria-hidden />
                                Editar <span className="sr-only">{item.name}</span>
                              </Button>
                            )}
                            {manageable && item.status === 'PENDING' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={resend.isPending}
                                onClick={() => resend.mutate(item.id)}
                              >
                                <Mail aria-hidden />
                                Reenviar convite <span className="sr-only">para {item.name}</span>
                              </Button>
                            )}
                            {manageable && !self && item.status !== 'PENDING' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setAction({ kind: 'toggle', user: item })}
                              >
                                <Power aria-hidden />
                                {item.status === 'ACTIVE' ? 'Desativar' : 'Reativar'}{' '}
                                <span className="sr-only">{item.name}</span>
                              </Button>
                            )}
                            {can('USERS_RESET_TOTP') && !self && item.totpEnabled && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setAction({ kind: 'reset', user: item })}
                              >
                                <ShieldOff aria-hidden />
                                Redefinir 2 etapas <span className="sr-only">de {item.name}</span>
                              </Button>
                            )}
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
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

      {action?.kind === 'invite' && (
        <InviteDialog
          onClose={() => setAction(null)}
          onDone={refresh}
          canInviteOwner={can('USERS_MANAGE_OWNERS')}
        />
      )}
      {action?.kind === 'edit' && (
        <EditDialog
          user={action.user}
          canAssignOwner={can('USERS_MANAGE_OWNERS')}
          onClose={() => setAction(null)}
          onDone={refresh}
        />
      )}
      {action?.kind === 'toggle' && (
        <ToggleDialog user={action.user} onClose={() => setAction(null)} onDone={refresh} />
      )}
      {action?.kind === 'reset' && (
        <ResetDialog user={action.user} onClose={() => setAction(null)} onDone={refresh} />
      )}
    </>
  );
}

function RoleSelect({
  canAssignOwner,
  current,
  ...props
}: { canAssignOwner: boolean; current?: AgencyRole } & ComponentProps<'select'>) {
  return (
    <div className="space-y-1.5">
      <label htmlFor="agency-role" className="block font-medium">
        Papel na agência
      </label>
      <Select id="agency-role" {...props}>
        {AGENCY_ROLES.filter((role) => canAssignOwner || role !== 'OWNER' || current === 'OWNER').map(
          (role) => (
            <option key={role} value={role}>
              {AGENCY_ROLE_LABEL[role]}
            </option>
          ),
        )}
      </Select>
      <p className="text-xs text-muted-foreground">
        Dono e administrador acessam todas as sub-contas. Membro só as que forem liberadas.
      </p>
    </div>
  );
}

function InviteDialog({
  onClose,
  onDone,
  canInviteOwner,
}: {
  onClose: () => void;
  onDone: () => unknown;
  canInviteOwner: boolean;
}) {
  const form = useForm<UserInviteInput>({
    resolver: zodResolver(UserInviteSchema),
    defaultValues: { name: '', email: '', agencyRole: 'MEMBER' },
  });
  const invite = useMutation({
    mutationFn: (input: UserInviteInput) => agencyApi.inviteUser(input),
    onSuccess: async (_, input) => {
      await onDone();
      toast.success(`Convite enviado para ${input.email}.`);
      onClose();
    },
  });
  const emailTaken = hasCode(invite.error, 'EMAIL_IN_USE');

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Convidar usuário"
          description="A pessoa recebe um link por e-mail, válido por 72 horas."
        />
        <form noValidate className="space-y-4" onSubmit={form.handleSubmit((input) => invite.mutate(input))}>
          <FormError>{invite.isError && !emailTaken && agencyErrorMessage(invite.error)}</FormError>
          <Field
            label="Nome"
            autoFocus
            maxLength={120}
            autoComplete="off"
            error={form.formState.errors.name && 'O nome precisa ter de 2 a 120 caracteres.'}
            {...form.register('name')}
          />
          <Field
            label="E-mail"
            type="email"
            autoComplete="off"
            error={
              emailTaken
                ? agencyErrorMessage(invite.error)
                : form.formState.errors.email && 'Informe um e-mail válido.'
            }
            {...form.register('email')}
          />
          <RoleSelect canAssignOwner={canInviteOwner} {...form.register('agencyRole')} />
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={onClose}>
              Cancelar
            </Button>
            <SubmitButton pending={invite.isPending}>Enviar convite</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({
  user,
  canAssignOwner,
  onClose,
  onDone,
}: {
  user: UserDto;
  canAssignOwner: boolean;
  onClose: () => void;
  onDone: () => unknown;
}) {
  const form = useForm<Values>({
    resolver: zodResolver(EditSchema),
    defaultValues: { name: user.name, agencyRole: user.agencyRole },
  });
  const save = useMutation({
    mutationFn: (values: Values) => {
      const changes = {
        ...(values.name !== user.name && { name: values.name }),
        ...(values.agencyRole !== user.agencyRole && { agencyRole: values.agencyRole }),
      };
      return Object.keys(changes).length > 0 ? agencyApi.updateUser(user.id, changes) : Promise.resolve(null);
    },
    onSuccess: async (saved) => {
      if (saved) await onDone();
      toast.success(saved ? 'Usuário atualizado.' : 'Nada para alterar.');
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader title="Editar usuário" description={user.email} />
        <form noValidate className="space-y-4" onSubmit={form.handleSubmit((values) => save.mutate(values))}>
          <FormError>{save.isError && agencyErrorMessage(save.error)}</FormError>
          <Field
            label="Nome"
            autoFocus
            maxLength={120}
            autoComplete="off"
            error={form.formState.errors.name && 'O nome precisa ter de 2 a 120 caracteres.'}
            {...form.register('name')}
          />
          <RoleSelect
            canAssignOwner={canAssignOwner}
            current={user.agencyRole}
            {...form.register('agencyRole')}
          />
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={onClose}>
              Cancelar
            </Button>
            <SubmitButton pending={save.isPending}>Salvar</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ToggleDialog({
  user,
  onClose,
  onDone,
}: {
  user: UserDto;
  onClose: () => void;
  onDone: () => unknown;
}) {
  const deactivating = user.status === 'ACTIVE';
  const toggle = useMutation({
    mutationFn: () => (deactivating ? agencyApi.deactivateUser(user.id) : agencyApi.activateUser(user.id)),
    onSuccess: async () => {
      await onDone();
      toast.success(deactivating ? 'Usuário desativado.' : 'Usuário reativado.');
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={deactivating ? `Desativar ${user.name}?` : `Reativar ${user.name}?`}
        description={
          deactivating
            ? 'A pessoa é desconectada agora e não consegue entrar até ser reativada.'
            : 'A pessoa volta a poder entrar com a senha que já tem.'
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
            variant={deactivating ? 'destructive' : 'default'}
            size="lg"
            disabled={toggle.isPending}
            onClick={() => toggle.mutate()}
          >
            {deactivating ? 'Desativar' : 'Reativar'}
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ResetDialog({
  user,
  onClose,
  onDone,
}: {
  user: UserDto;
  onClose: () => void;
  onDone: () => unknown;
}) {
  const reset = useMutation({
    mutationFn: () => agencyApi.resetTotp(user.id),
    onSuccess: async () => {
      await onDone();
      toast.success('Verificação em duas etapas redefinida.');
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Redefinir as 2 etapas de ${user.name}?`}
        description="A pessoa é desconectada e, no próximo acesso, precisa configurar o aplicativo autenticador de novo."
      >
        <FormError>{reset.isError && agencyErrorMessage(reset.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={reset.isPending} onClick={() => reset.mutate()}>
            <KeyRound aria-hidden />
            Redefinir
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
