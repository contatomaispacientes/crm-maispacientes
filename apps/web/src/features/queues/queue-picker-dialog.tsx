import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ListOrdered, Loader } from 'lucide-react';
import { describeQueueFrequency, type QueueSummary, type SocialAccountDto } from '@crmsociais/shared';
import { ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { postErrorMessage, postValidationIssues } from '@/features/posts/post-errors';
import { queuesApi, queuesKeys } from './queues-api';

export const queuesPath = (locationId: string) => `/l/${locationId}/filas`;
export const queuePath = (locationId: string, queueId: string) => `${queuesPath(locationId)}/${queueId}`;

/**
 * Escolha da fila de "Adicionar à fila" e "Reaproveitar na fila" (spec 11, seção 3.6). Sem filas na
 * sub-conta, oferece "Criar fila" (a tela das filas).
 */
export function QueuePickerDialog({
  open,
  onOpenChange,
  locationId,
  title,
  description,
  confirmLabel,
  initialQueueId,
  pending,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
  title: string;
  description: string;
  confirmLabel: string;
  initialQueueId?: string | null;
  pending: boolean;
  error?: ReactNode;
  onConfirm: (queue: QueueSummary) => void;
}) {
  const groupId = useId();
  const queues = useQuery({
    queryKey: queuesKeys.list(locationId),
    queryFn: ({ signal }) => queuesApi.list(locationId, signal),
    enabled: open && Boolean(locationId),
  });
  const items = queues.data?.items ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  // Sem escolha, vale a fila da URL (`?fila=`) ou a única da sub-conta.
  const fallback =
    items.find((queue) => queue.id === initialQueueId)?.id ?? (items.length === 1 ? items[0]!.id : null);
  const selected = items.find((queue) => queue.id === (chosen ?? fallback)) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader title={title} description={description} />
        {queues.isPending ? (
          <LoadingState rows={2} label="Carregando as filas…" />
        ) : queues.isError ? (
          <ErrorState error={queues.error} onRetry={() => void queues.refetch()} />
        ) : items.length === 0 ? (
          <div className="space-y-2 rounded-md border border-dashed p-4 text-center">
            <p className="text-muted-foreground">Esta sub-conta ainda não tem filas.</p>
            <Button asChild variant="outline" size="sm">
              <Link to={queuesPath(locationId)}>
                <ListOrdered aria-hidden />
                Criar fila
              </Link>
            </Button>
          </div>
        ) : (
          <fieldset className="space-y-2">
            <legend className="mb-1 font-medium">Fila</legend>
            {items.map((queue) => (
              <label
                key={queue.id}
                className="flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 has-[:checked]:border-primary has-[:checked]:bg-primary/5"
              >
                <input
                  type="radio"
                  name={groupId}
                  value={queue.id}
                  checked={selected?.id === queue.id}
                  onChange={() => setChosen(queue.id)}
                  className="mt-1 accent-primary"
                />
                <span className="min-w-0">
                  <span className="block font-medium break-words">{queue.name}</span>
                  <span className="block text-sm text-muted-foreground">{queueLine(queue)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {error}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            disabled={!selected || pending}
            aria-busy={pending}
            onClick={() => selected && onConfirm(selected)}
          >
            {pending ? <Loader aria-hidden className="animate-spin" /> : <ListOrdered aria-hidden />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const queueLine = (queue: QueueSummary) =>
  [
    describeQueueFrequency(queue.slots.length),
    queue.itemCount === 1 ? '1 item' : `${queue.itemCount} itens`,
    ...(queue.pausedAt ? ['Pausada'] : []),
  ].join(' · ');

/**
 * Erro de `POST queues/:queueId/items`: a mensagem do shared e, em `QUEUE_ITEM_INVALID`, os
 * problemas por conta, como no agendar (FIL-02.3).
 */
export function QueueItemError({
  error,
  accounts,
}: {
  error: unknown;
  accounts?: readonly Pick<SocialAccountDto, 'id' | 'name'>[];
}) {
  const issues = postValidationIssues(error);
  const nameOf = (accountId: string) => accounts?.find((item) => item.id === accountId)?.name ?? 'Conta';
  return (
    <div role="alert" className="space-y-1 text-sm text-destructive">
      <p>{postErrorMessage(error)}</p>
      {issues.length > 0 && (
        <ul className="list-disc pl-5">
          {issues.flatMap((entry) =>
            entry.issues.map((issue) => (
              <li key={`${entry.accountId}:${issue.field}:${issue.message}`}>
                {nameOf(entry.accountId)}: {issue.message}
              </li>
            )),
          )}
        </ul>
      )}
    </div>
  );
}
