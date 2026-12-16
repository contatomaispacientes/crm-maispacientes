import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader, Pause, Play, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_TIMEZONE, type QueueDetail, type QueueSettingsUpdateInput } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { useCurrentLocation } from '@/features/location/location-context';
import { postsKeys } from '@/features/posts/posts-api';
import { useCan } from '@/lib/permissions';
import { isApiCode, plural, QueueStateBadge, queueErrorMessage } from './queue-format';
import { QueueItems } from './queue-items';
import { QueuePlan } from './queue-plan';
import { QueueSettingsForm, toSettingsInput, type QueueFormValues } from './queue-settings-form';
import { queuesApi, queuesKeys } from './queues-api';

/** Estados de post que o replanejamento pode retirar (FIL-04.3). */
const REMOVABLE = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD']);

const formValues = (queue: QueueDetail): QueueFormValues => ({
  name: queue.name,
  slots: queue.slots,
  recycle: queue.recycle,
  minRepeatDays: queue.minRepeatDays,
  prioritizeNew: queue.prioritizeNew,
});

/** Só os campos que mudaram: o `PATCH` exige ao menos um. */
function changes(queue: QueueDetail, values: QueueFormValues): QueueSettingsUpdateInput {
  const next = toSettingsInput(values);
  const current = toSettingsInput(formValues(queue));
  const out: QueueSettingsUpdateInput = {};
  if (next.name !== current.name) out.name = next.name;
  if (JSON.stringify(next.slots) !== JSON.stringify(current.slots)) out.slots = next.slots;
  if (next.recycle !== current.recycle) out.recycle = next.recycle;
  if (next.minRepeatDays !== current.minRepeatDays) out.minRepeatDays = next.minRepeatDays;
  if (next.prioritizeNew !== current.prioritizeNew) out.prioritizeNew = next.prioritizeNew;
  return out;
}

/** Tela da fila (seção 3.6): configuração, itens em ordem e as próximas 4 semanas. */
export function QueuePage() {
  const location = useCurrentLocation();
  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const { queueId = '' } = useParams();
  const canPublish = useCan()('POSTS_PUBLISH');
  const query = useQuery({
    queryKey: queuesKeys.detail(locationId, queueId),
    queryFn: ({ signal }) => queuesApi.get(locationId, queueId, signal),
    enabled: Boolean(locationId && queueId),
  });

  const back = (
    <Button variant="ghost" size="sm" asChild className="mb-2 -ml-2">
      <Link to={`/l/${encodeURIComponent(locationId)}/filas`}>
        <ArrowLeft aria-hidden />
        Filas
      </Link>
    </Button>
  );

  if (query.isPending) return <LoadingState />;
  if (query.isError) {
    return (
      <>
        {back}
        {isApiCode(query.error, 'QUEUE_NOT_FOUND') ? (
          <EmptyState
            headingLevel="h1"
            title="Fila não encontrada"
            description={queueErrorMessage(query.error)}
          />
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        )}
      </>
    );
  }
  const queue = query.data;

  return (
    <>
      {back}
      <QueueHeader locationId={locationId} queue={queue} canPublish={canPublish} />
      <div className="space-y-6">
        <SettingsSection locationId={locationId} queue={queue} canPublish={canPublish} />
        <QueueItems locationId={locationId} queue={queue} timeZone={timeZone} canPublish={canPublish} />
        <QueuePlan locationId={locationId} queueId={queue.id} timeZone={timeZone} />
      </div>
    </>
  );
}

function useQueueRefresh(locationId: string, queueId: string) {
  const client = useQueryClient();
  return (detail?: QueueDetail) => {
    if (detail) client.setQueryData(queuesKeys.detail(locationId, queueId), detail);
    void client.invalidateQueries({ queryKey: queuesKeys.plan(locationId, queueId) });
    void client.invalidateQueries({ queryKey: queuesKeys.list(locationId) });
    void client.invalidateQueries({ queryKey: postsKeys.all(locationId) });
  };
}

function QueueHeader({
  locationId,
  queue,
  canPublish,
}: {
  locationId: string;
  queue: QueueDetail;
  canPublish: boolean;
}) {
  const refresh = useQueueRefresh(locationId, queue.id);
  const [deleting, setDeleting] = useState(false);
  const paused = queue.pausedAt !== null;
  const toggle = useMutation({
    mutationFn: () =>
      paused ? queuesApi.resume(locationId, queue.id) : queuesApi.pause(locationId, queue.id),
    onSuccess: (detail) => {
      refresh(detail);
      toast.success(
        detail.pausedAt
          ? 'Fila pausada. Os posts futuros que ninguém mexeu saíram do calendário.'
          : 'Fila retomada. Os horários das próximas 4 semanas estão sendo preenchidos.',
      );
    },
    onError: (error) => toast.error(queueErrorMessage(error)),
  });

  return (
    <>
      <PageHeader
        title={queue.name}
        description={<QueueStateBadge state={queue.state} />}
        actions={
          canPublish && (
            <>
              <Button variant="outline" disabled={toggle.isPending} onClick={() => toggle.mutate()}>
                {toggle.isPending ? (
                  <Loader aria-hidden className="animate-spin" />
                ) : paused ? (
                  <Play aria-hidden />
                ) : (
                  <Pause aria-hidden />
                )}
                {paused ? 'Retomar' : 'Pausar'}
              </Button>
              <Button variant="outline" onClick={() => setDeleting(true)}>
                <Trash2 aria-hidden />
                Apagar fila
              </Button>
            </>
          )
        }
      />
      {deleting && (
        <DeleteQueueDialog locationId={locationId} queue={queue} onClose={() => setDeleting(false)} />
      )}
    </>
  );
}

function SettingsSection({
  locationId,
  queue,
  canPublish,
}: {
  locationId: string;
  queue: QueueDetail;
  canPublish: boolean;
}) {
  const refresh = useQueueRefresh(locationId, queue.id);
  const update = useMutation({
    mutationFn: (input: QueueSettingsUpdateInput) => queuesApi.update(locationId, queue.id, input),
    onSuccess: (detail) => {
      refresh(detail);
      toast.success('Configuração salva. A fila foi replanejada.');
    },
  });
  const nameTaken = isApiCode(update.error, 'QUEUE_NAME_TAKEN');

  return (
    <section aria-labelledby="queue-settings-title" className="space-y-4 rounded-lg border bg-card p-4">
      <h2 id="queue-settings-title" className="text-base font-semibold">
        Configuração
      </h2>
      <QueueSettingsForm
        // Recomeça o formulário com o que o servidor gravou.
        key={queue.updatedAt}
        defaultValues={formValues(queue)}
        submitLabel="Salvar configuração"
        pending={update.isPending}
        error={update.isError && !nameTaken && queueErrorMessage(update.error)}
        nameError={nameTaken ? queueErrorMessage(update.error) : null}
        onSubmit={
          canPublish
            ? (values) => {
                const input = changes(queue, values);
                if (Object.keys(input).length === 0) {
                  toast.info('Nada mudou na configuração.');
                  return;
                }
                update.mutate(input);
              }
            : undefined
        }
      />
    </section>
  );
}

function DeleteQueueDialog({
  locationId,
  queue,
  onClose,
}: {
  locationId: string;
  queue: QueueDetail;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const plan = client.getQueryData<Awaited<ReturnType<typeof queuesApi.plan>>>(
    queuesKeys.plan(locationId, queue.id),
  );
  const futureCount =
    plan?.weeks
      .flatMap((week) => week.slots)
      .filter((slot) => slot.state === 'FILLED' && slot.post && REMOVABLE.has(slot.post.status)).length ??
    null;
  const remove = useMutation({
    mutationFn: () => queuesApi.remove(locationId, queue.id),
    onSuccess: () => {
      client.removeQueries({ queryKey: queuesKeys.detail(locationId, queue.id) });
      void client.invalidateQueries({ queryKey: queuesKeys.list(locationId) });
      void client.invalidateQueries({ queryKey: postsKeys.all(locationId) });
      toast.success(`Fila “${queue.name}” apagada.`);
      void navigate(`/l/${encodeURIComponent(locationId)}/filas`);
    },
  });
  const posts =
    futureCount === null
      ? 'Os posts futuros da fila que ninguém mexeu'
      : futureCount === 0
        ? 'Nenhum post futuro da fila'
        : `Até ${plural(futureCount, 'post futuro', 'posts futuros')} da fila que ninguém mexeu`;

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Apagar a fila “${queue.name}”?`}
        description={`${posts} ${futureCount === 0 || futureCount === 1 ? 'sai' : 'saem'} do calendário e os itens são apagados. Os posts já publicados e os editados à mão ficam como posts comuns.`}
      >
        <FormError>{remove.isError && queueErrorMessage(remove.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Voltar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending && <Loader aria-hidden className="animate-spin" />}
            Apagar fila
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
