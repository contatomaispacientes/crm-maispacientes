import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Ban, Check, CircleCheck, Clock, Copy, Loader, Plus, Send, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import {
  INVITE_VALIDITY,
  PLATFORM_LABELS,
  SOCIAL_PLATFORMS,
  SocialPlatformEnum,
  type ConnectInviteCreated,
  type ConnectInviteDto,
  type ConnectInviteStatus,
  z,
} from '@crmsociais/shared';
import { Field, FormError, SubmitButton } from '@/components/auth/form-parts';
import { Pagination } from '@/components/pagination';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { formatDate } from '@/lib/format';
import { useListParams } from '@/lib/list-params';
import { connectionsApi, connectionsKeys } from './connections-api';
import { plural } from './labels';
import { PlatformIcon } from './platform-icon';

const PAGE_SIZE = 20;

const STATUS: Record<
  ConnectInviteStatus,
  { label: string; icon: typeof CircleCheck; tone: 'success' | 'neutral' }
> = {
  ACTIVE: { label: 'Ativo', icon: CircleCheck, tone: 'success' },
  EXPIRED: { label: 'Vencido', icon: Clock, tone: 'neutral' },
  REVOKED: { label: 'Revogado', icon: Ban, tone: 'neutral' },
};

// Mesmas regras do `ConnectInviteCreateSchema`, com as mensagens da tela (CON-09.1, CON-09.6).
const FormSchema = z.strictObject({
  platforms: z.array(SocialPlatformEnum).min(1),
  validityDays: z.number().int().min(INVITE_VALIDITY.min).max(INVITE_VALIDITY.max),
});
type FormValues = z.infer<typeof FormSchema>;

/** Convites para o cliente conectar as próprias contas (CON-09). Só para quem tem `MANAGE`. */
export function InvitesTab({ locationId, readOnly }: { locationId: string; readOnly: boolean }) {
  const { update, page } = useListParams();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ConnectInviteDto | null>(null);

  const query = useQuery({
    queryKey: [...connectionsKeys.invites(locationId), { page }],
    queryFn: ({ signal }) => connectionsApi.listInvites(locationId, { page, pageSize: PAGE_SIZE }, signal),
    placeholderData: (previous) => previous,
  });

  const newInvite = !readOnly && (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      Novo convite
    </Button>
  );

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-muted-foreground">
          Um link para o cliente conectar as próprias redes, sem passar a senha para a equipe. O link vale
          para várias conexões até vencer ou ser revogado.
        </p>
        {newInvite}
      </div>

      <div className="rounded-lg border bg-card">
        <QueryStates
          query={query}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<Send aria-hidden className="size-6" />}
              title="Nenhum convite"
              description="Crie um convite e mande o link ao cliente por WhatsApp ou e-mail."
              action={newInvite || undefined}
            />
          }
        >
          {(data) => (
            <>
              <Table>
                <caption className="sr-only">Convites da sub-conta</caption>
                <THead>
                  <tr>
                    <Th>Redes</Th>
                    <Th>Criado por</Th>
                    <Th>Criado em</Th>
                    <Th>Expira em</Th>
                    <Th>Estado</Th>
                    <Th className="text-right">Contas conectadas</Th>
                    {!readOnly && <Th className="text-right">Ações</Th>}
                  </tr>
                </THead>
                <TBody>
                  {data.items.map((invite) => (
                    <InviteRow
                      key={invite.id}
                      invite={invite}
                      readOnly={readOnly}
                      onRevoke={() => setRevoking(invite)}
                    />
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

      {creating && <CreateInviteDialog locationId={locationId} onClose={() => setCreating(false)} />}
      {revoking && (
        <RevokeDialog locationId={locationId} invite={revoking} onClose={() => setRevoking(null)} />
      )}
    </>
  );
}

function InviteRow({
  invite,
  readOnly,
  onRevoke,
}: {
  invite: ConnectInviteDto;
  readOnly: boolean;
  onRevoke: () => void;
}) {
  const status = STATUS[invite.status];
  const networks = invite.platforms.map((p) => PLATFORM_LABELS[p]).join(', ');
  return (
    <tr className={invite.status === 'ACTIVE' ? undefined : 'text-muted-foreground'}>
      <Td>
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {invite.platforms.map((platform) => (
            <span key={platform} className="inline-flex items-center gap-1">
              <PlatformIcon platform={platform} className="size-3.5" />
              {PLATFORM_LABELS[platform]}
            </span>
          ))}
        </span>
      </Td>
      <Td className="break-words">{invite.createdBy.name}</Td>
      <Td className="whitespace-nowrap tabular">
        <time dateTime={invite.createdAt}>{formatDate(invite.createdAt)}</time>
      </Td>
      <Td className="whitespace-nowrap tabular">
        <time dateTime={invite.expiresAt}>{formatDate(invite.expiresAt)}</time>
      </Td>
      <Td>
        <Badge tone={status.tone} className="gap-1 py-1">
          <status.icon aria-hidden className="size-3.5" />
          {status.label}
        </Badge>
      </Td>
      <Td className="text-right tabular">{invite.accountsConnected}</Td>
      {!readOnly && (
        <Td className="text-right">
          {invite.status === 'ACTIVE' && (
            <Button variant="ghost" size="sm" onClick={onRevoke}>
              <Ban aria-hidden />
              Revogar <span className="sr-only">o convite de {networks}</span>
            </Button>
          )}
        </Td>
      )}
    </tr>
  );
}

function CreateInviteDialog({ locationId, onClose }: { locationId: string; onClose: () => void }) {
  const client = useQueryClient();
  const groupId = useId();
  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: { platforms: [], validityDays: INVITE_VALIDITY.default },
  });
  const create = useMutation({
    mutationFn: (input: FormValues) => connectionsApi.createInvite(locationId, input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: connectionsKeys.invites(locationId) });
    },
  });
  const { errors } = form.formState;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {create.data ? (
          <CreatedLink created={create.data} onClose={onClose} />
        ) : (
          <>
            <DialogHeader
              title="Novo convite"
              description="O cliente abre o link, entra na rede e escolhe as contas. Ninguém da equipe vê a senha."
            />
            <form
              noValidate
              className="space-y-4"
              onSubmit={form.handleSubmit((input) => create.mutate(input))}
            >
              <FormError>{create.isError && agencyErrorMessage(create.error)}</FormError>
              <fieldset
                className="space-y-2"
                aria-describedby={errors.platforms ? `${groupId}-erro` : undefined}
              >
                <legend className="mb-1.5 font-medium">Redes que o cliente poderá conectar</legend>
                <div className="grid grid-cols-2 gap-2">
                  {SOCIAL_PLATFORMS.map((platform) => (
                    <label
                      key={platform}
                      className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2.5 has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40"
                    >
                      <input
                        type="checkbox"
                        value={platform}
                        className="size-4 accent-primary"
                        {...form.register('platforms')}
                      />
                      <PlatformIcon platform={platform} className="size-4" />
                      {PLATFORM_LABELS[platform]}
                    </label>
                  ))}
                </div>
                {errors.platforms && (
                  <p id={`${groupId}-erro`} className="text-destructive">
                    Escolha ao menos uma rede.
                  </p>
                )}
              </fieldset>
              <Field
                label="Validade em dias"
                type="number"
                inputMode="numeric"
                min={INVITE_VALIDITY.min}
                max={INVITE_VALIDITY.max}
                step={1}
                className="w-28 tabular"
                hint={`De ${INVITE_VALIDITY.min} a ${INVITE_VALIDITY.max} dias. Depois disso o link deixa de funcionar.`}
                error={
                  errors.validityDays &&
                  `Use um número inteiro de ${INVITE_VALIDITY.min} a ${INVITE_VALIDITY.max}.`
                }
                {...form.register('validityDays', { valueAsNumber: true })}
              />
              <DialogFooter>
                <Button type="button" variant="outline" size="lg" onClick={onClose}>
                  Cancelar
                </Button>
                <SubmitButton pending={create.isPending}>Criar convite</SubmitButton>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** O link completo só existe aqui, uma vez (CON-09.2): fechar o diálogo descarta. */
function CreatedLink({ created, onClose }: { created: ConnectInviteCreated; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied(true);
    } catch {
      toast.error('Não foi possível copiar. Selecione o link e copie à mão.');
    }
  };

  return (
    <>
      <DialogHeader
        title="Convite criado"
        description={`Vale até ${formatDate(created.invite.expiresAt)} para ${plural(
          created.invite.platforms.length,
          'rede',
          'redes',
        )}: ${created.invite.platforms.map((p) => PLATFORM_LABELS[p]).join(', ')}.`}
      />
      <div role="alert" className="flex gap-2 rounded-md bg-warning-soft px-3 py-2.5">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <p className="min-w-0 font-medium">Copie agora: este link não será mostrado de novo.</p>
      </div>
      <div className="flex gap-2">
        <Input
          readOnly
          aria-label="Link do convite"
          value={created.url}
          className="h-10 min-w-0 flex-1 font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button size="lg" variant={copied ? 'outline' : 'default'} onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {copied ? 'Link copiado.' : ''}
      </p>
      <DialogFooter>
        <Button variant="outline" size="lg" onClick={onClose}>
          Concluir
        </Button>
      </DialogFooter>
    </>
  );
}

function RevokeDialog({
  locationId,
  invite,
  onClose,
}: {
  locationId: string;
  invite: ConnectInviteDto;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => connectionsApi.revokeInvite(locationId, invite.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: connectionsKeys.invites(locationId) });
      toast.success('Convite revogado. O link deixou de funcionar.');
      onClose();
    },
  });

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title="Revogar este convite?"
        description="O link deixa de funcionar na hora, inclusive para quem estiver no meio da conexão. As contas já conectadas por ele continuam conectadas."
      >
        <FormError>{revoke.isError && agencyErrorMessage(revoke.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
            {revoke.isPending && <Loader aria-hidden className="animate-spin" />}
            Revogar
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
