import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Ban, Check, CircleCheck, Clock, Copy, Link2, Loader, Plus, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import {
  addDays,
  APPROVAL_CLIENT_NAME_MAX,
  APPROVAL_LINK_MAX_DAYS,
  APPROVAL_LINK_VALIDITY,
  approvalIncludesClient,
  localDate,
  z,
  type ApprovalLinkCreateResponse,
  type ApprovalLinkStatus,
  type ApprovalLinkSummary,
} from '@crmsociais/shared';
import { Field, FormError, Notice, SubmitButton } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { useCurrentLocation } from '@/features/location/location-context';
import { formatCalendarDate, formatDateTimeIn } from '@/features/posts/calendar/calendar-format';
import { postErrorMessage } from '@/features/posts/post-errors';
import { useListParams } from '@/lib/list-params';
import { useCan } from '@/lib/permissions';
import { approvalsApi, approvalsKeys } from './approvals-api';
import { locationApprovalMode } from './location-mode';

type LinkStatus = ApprovalLinkStatus;
const PAGE_SIZE = 20;

const STATUS: Readonly<
  Record<LinkStatus, { label: string; icon: typeof CircleCheck; tone: 'success' | 'neutral' }>
> = {
  ACTIVE: { label: 'Ativo', icon: CircleCheck, tone: 'success' },
  EXPIRED: { label: 'Vencido', icon: Clock, tone: 'neutral' },
  REVOKED: { label: 'Revogado', icon: Ban, tone: 'neutral' },
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Mesmas regras do `ApprovalLinkCreateBody`, com as mensagens da tela (APR-03.1). */
const FormSchema = z
  .object({
    fromDate: z.string().regex(DATE, 'Escolha o primeiro dia.'),
    toDate: z.string().regex(DATE, 'Escolha o último dia.'),
    clientName: z
      .string()
      .trim()
      .max(APPROVAL_CLIENT_NAME_MAX, `Use até ${APPROVAL_CLIENT_NAME_MAX} caracteres.`),
    expiresInDays: z
      .number({ error: 'Informe a validade.' })
      .int()
      .min(APPROVAL_LINK_VALIDITY.min)
      .max(APPROVAL_LINK_VALIDITY.max),
    includePosts: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (!DATE.test(value.fromDate) || !DATE.test(value.toDate)) return;
    const days = daysBetween(value.fromDate, value.toDate);
    if (days < 0)
      ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'O último dia vem antes do primeiro.' });
    else if (days > APPROVAL_LINK_MAX_DAYS - 1)
      ctx.addIssue({
        code: 'custom',
        path: ['toDate'],
        message: `O período pode ter no máximo ${APPROVAL_LINK_MAX_DAYS} dias.`,
      });
  });
type FormValues = z.infer<typeof FormSchema>;

/** Primeiro e último dia do mês seguinte a `today` (`AAAA-MM-DD`). */
export function nextMonthPeriod(today: string): { fromDate: string; toDate: string } {
  const [year, month] = today.split('-').map(Number) as [number, number];
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const fromDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
  const afterYear = nextMonth === 12 ? nextYear + 1 : nextYear;
  const afterMonth = nextMonth === 12 ? 1 : nextMonth + 1;
  const toDate = addDays(`${afterYear}-${String(afterMonth).padStart(2, '0')}-01`, -1);
  return { fromDate, toDate };
}

/**
 * Links de aprovação do cliente (APR-03.1, APR-03.2, APR-03.8): lista com cliente, período,
 * validade, situação, última visita e contagens; "Novo link" e "Revogar" para quem publica.
 */
export function ApprovalLinksPage() {
  const location = useCurrentLocation();
  const can = useCan();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApprovalLinkSummary | null>(null);
  const { update, page } = useListParams();
  const locationId = location?.id ?? '';
  const query = useQuery({
    queryKey: [...approvalsKeys.links(locationId), { page }],
    queryFn: ({ signal }) => approvalsApi.listLinks(locationId, { page, pageSize: PAGE_SIZE }, signal),
    enabled: Boolean(locationId),
    placeholderData: (previous) => previous,
  });

  if (!location) return null;
  const clientMode = approvalIncludesClient(locationApprovalMode(location));
  const canManage = can('POSTS_PUBLISH') && location.status !== 'ARCHIVED';
  const newLink = canManage && clientMode && (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      Novo link
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Aprovações"
        description="Links para o cliente aprovar os posts de um período pelo celular, sem login."
        actions={newLink || undefined}
      />
      {!clientMode && (
        <div className="mb-4">
          <Notice>
            Esta sub-conta não pede aprovação do cliente. Para criar links, escolha o modo "Cliente" ou
            "Interna e cliente" em Configurações.
          </Notice>
        </div>
      )}
      <div className="rounded-lg border bg-card">
        <QueryStates
          query={query}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<Link2 aria-hidden className="size-6" />}
              title="Nenhum link de aprovação"
              description="Crie um link do período e mande ao cliente por WhatsApp ou e-mail."
              action={newLink || undefined}
            />
          }
        >
          {(data) => (
            <>
              <Table>
                <caption className="sr-only">Links de aprovação da sub-conta</caption>
                <THead>
                  <tr>
                    <Th>Cliente</Th>
                    <Th>Período</Th>
                    <Th>Validade</Th>
                    <Th>Situação</Th>
                    <Th>Última visita</Th>
                    <Th>Posts</Th>
                    {canManage && <Th className="text-right">Ações</Th>}
                  </tr>
                </THead>
                <TBody>
                  {data.items.map((link) => (
                    <LinkRow
                      key={link.id}
                      link={link}
                      timeZone={location.timezone}
                      canManage={canManage}
                      onRevoke={() => setRevoking(link)}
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

      {creating && (
        <CreateLinkDialog
          locationId={location.id}
          timeZone={location.timezone}
          clientOnly={locationApprovalMode(location) === 'CLIENT'}
          onClose={() => setCreating(false)}
        />
      )}
      {revoking && (
        <RevokeDialog locationId={location.id} link={revoking} onClose={() => setRevoking(null)} />
      )}
    </>
  );
}

const period = (link: Pick<ApprovalLinkSummary, 'fromDate' | 'toDate'>) =>
  `${formatCalendarDate(link.fromDate)} a ${formatCalendarDate(link.toDate)}`;

function LinkRow({
  link,
  timeZone,
  canManage,
  onRevoke,
}: {
  link: ApprovalLinkSummary;
  timeZone: string;
  canManage: boolean;
  onRevoke: () => void;
}) {
  const status = STATUS[link.status];
  const name = link.clientName ?? 'Sem nome';
  return (
    <tr className={link.status === 'ACTIVE' ? undefined : 'text-muted-foreground'}>
      <Td className="break-words">
        <span className="font-medium">{name}</span>
        <span className="block text-xs text-muted-foreground">…{link.tokenHint}</span>
      </Td>
      <Td className="whitespace-nowrap tabular">{period(link)}</Td>
      <Td className="whitespace-nowrap tabular">
        <time dateTime={link.expiresAt}>{formatDateTimeIn(link.expiresAt, timeZone)}</time>
      </Td>
      <Td>
        <Badge tone={status.tone} className="gap-1 py-1">
          <status.icon aria-hidden className="size-3.5" />
          {status.label}
        </Badge>
      </Td>
      <Td className="whitespace-nowrap tabular">
        {link.lastViewedAt ? (
          <time dateTime={link.lastViewedAt}>{formatDateTimeIn(link.lastViewedAt, timeZone)}</time>
        ) : (
          'Ainda não aberto'
        )}
      </Td>
      <Td className="text-sm">
        <span className="whitespace-nowrap">{link.counts.approved} aprovados</span>
        {' · '}
        <span className="whitespace-nowrap">{link.counts.pending} pendentes</span>
        {' · '}
        <span className="whitespace-nowrap">{link.counts.changesRequested} com ajuste</span>
      </Td>
      {canManage && (
        <Td className="text-right">
          {link.status === 'ACTIVE' && (
            <Button variant="ghost" size="sm" onClick={onRevoke}>
              <Ban aria-hidden />
              Revogar{' '}
              <span className="sr-only">
                o link de {name}, {period(link)}
              </span>
            </Button>
          )}
        </Td>
      )}
    </tr>
  );
}

function CreateLinkDialog({
  locationId,
  timeZone,
  clientOnly,
  onClose,
}: {
  locationId: string;
  timeZone: string;
  clientOnly: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: {
      ...nextMonthPeriod(localDate(Date.now(), timeZone)),
      clientName: '',
      expiresInDays: APPROVAL_LINK_VALIDITY.default,
      includePosts: true,
    },
  });
  const create = useMutation({
    mutationFn: (input: FormValues) =>
      approvalsApi.createLink(locationId, {
        fromDate: input.fromDate,
        toDate: input.toDate,
        ...(input.clientName && { clientName: input.clientName }),
        expiresInDays: input.expiresInDays,
        includePosts: input.includePosts,
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: approvalsKeys.links(locationId) });
      // `includePosts` muda o status de aprovação dos posts do período.
      void client.invalidateQueries({ queryKey: ['posts', locationId] });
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
              title="Novo link de aprovação"
              description="O cliente abre o link no celular e aprova ou pede ajuste em cada post do período."
            />
            <form
              noValidate
              className="space-y-4"
              onSubmit={form.handleSubmit((input) => create.mutate(input))}
            >
              <FormError>{create.isError && postErrorMessage(create.error)}</FormError>
              <fieldset className="space-y-2">
                <legend className="mb-1.5 font-medium">Período</legend>
                <div className="flex flex-wrap items-start gap-3">
                  <Field
                    label="De"
                    type="date"
                    className="w-44"
                    error={errors.fromDate?.message}
                    {...form.register('fromDate')}
                  />
                  <Field
                    label="Até"
                    type="date"
                    className="w-44"
                    error={errors.toDate?.message}
                    {...form.register('toDate')}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const next = nextMonthPeriod(localDate(Date.now(), timeZone));
                    form.setValue('fromDate', next.fromDate, { shouldValidate: true });
                    form.setValue('toDate', next.toDate, { shouldValidate: true });
                  }}
                >
                  Próximo mês
                </Button>
              </fieldset>
              <Field
                label="Nome de quem aprova (opcional)"
                maxLength={APPROVAL_CLIENT_NAME_MAX}
                autoComplete="off"
                error={errors.clientName?.message}
                {...form.register('clientName')}
              />
              <Field
                label="Validade em dias"
                type="number"
                inputMode="numeric"
                min={APPROVAL_LINK_VALIDITY.min}
                max={APPROVAL_LINK_VALIDITY.max}
                step={1}
                className="w-28 tabular"
                hint={`De ${APPROVAL_LINK_VALIDITY.min} a ${APPROVAL_LINK_VALIDITY.max} dias. Depois disso o link deixa de funcionar.`}
                error={
                  errors.expiresInDays &&
                  `Use um número inteiro de ${APPROVAL_LINK_VALIDITY.min} a ${APPROVAL_LINK_VALIDITY.max}.`
                }
                {...form.register('expiresInDays', { valueAsNumber: true })}
              />
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1 size-4 shrink-0 accent-primary"
                  aria-describedby="link-incluir-dica"
                  {...form.register('includePosts')}
                />
                <span>
                  <span className="block font-medium">Enviar ao cliente os posts do período</span>
                  <span id="link-incluir-dica" className="block text-sm text-muted-foreground">
                    {clientOnly
                      ? 'Os posts sem aprovação ou com ajuste feito passam a aguardar o cliente.'
                      : 'Os posts aprovados pela equipe já aguardam o cliente.'}
                  </span>
                </span>
              </label>
              <DialogFooter>
                <Button type="button" variant="outline" size="lg" onClick={onClose}>
                  Cancelar
                </Button>
                <SubmitButton pending={create.isPending}>Criar link</SubmitButton>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A URL completa só existe aqui, uma vez (APR-03.2): fechar o diálogo descarta. */
function CreatedLink({ created, onClose }: { created: ApprovalLinkCreateResponse; onClose: () => void }) {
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
      <DialogHeader title="Link criado" description={`Posts de ${period(created.link)}.`} />
      <div role="alert" className="flex gap-2 rounded-md bg-warning-soft px-3 py-2.5">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <p className="min-w-0 font-medium">Copie agora: este link não será mostrado de novo.</p>
      </div>
      <div className="flex gap-2">
        <Input
          readOnly
          aria-label="Link de aprovação"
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
  link,
  onClose,
}: {
  locationId: string;
  link: ApprovalLinkSummary;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => approvalsApi.revokeLink(locationId, link.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: approvalsKeys.links(locationId) });
      toast.success('Link revogado. Ele deixou de funcionar.');
      onClose();
    },
  });

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title="Revogar este link?"
        description="O cliente deixa de abrir o link na hora. As decisões já tomadas continuam valendo."
      >
        <FormError>{revoke.isError && postErrorMessage(revoke.error)}</FormError>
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
