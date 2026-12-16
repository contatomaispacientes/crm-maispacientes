import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Recycle } from 'lucide-react';
import { toast } from 'sonner';
import type { QueueSummary } from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { useCurrentLocation } from '@/features/location/location-context';
import { useCan } from '@/lib/permissions';
import { QueueItemError, QueuePickerDialog } from './queue-picker-dialog';
import { queuesApi, queuesKeys } from './queues-api';

/**
 * "Reaproveitar na fila" de um post publicado (FIL-02.2): no ranking das Estatísticas e nas ações
 * do post. Copia o conteúdo para um item no fim da fila escolhida (`removeSource: false`); o post
 * original não muda. Só para quem publica (FIL-05.1).
 */
export function ReuseInQueueButton({
  locationId,
  postId,
  label,
  compact = false,
  disabled = false,
}: {
  locationId: string;
  postId: string;
  /** Nome acessível do botão compacto (só ícone), para distinguir os posts de uma lista. */
  label?: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const can = useCan();
  const location = useCurrentLocation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const add = useMutation({
    mutationFn: (queue: QueueSummary) =>
      queuesApi.addItem(locationId, queue.id, { fromPostId: postId, removeSource: false }),
    onSuccess: (_item, queue) => {
      setOpen(false);
      toast.success(`Post adicionado à fila ${queue.name}.`);
      void queryClient.invalidateQueries({ queryKey: queuesKeys.all(locationId) });
    },
  });

  if (!can('POSTS_PUBLISH') || location?.status === 'ARCHIVED') return null;

  const change = (next: boolean) => {
    if (!next) add.reset();
    setOpen(next);
  };
  return (
    <>
      {compact ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          disabled={disabled}
          aria-label={label ?? 'Reaproveitar na fila'}
          title="Reaproveitar na fila"
          onClick={() => change(true)}
        >
          <Recycle aria-hidden />
        </Button>
      ) : (
        <Button type="button" variant="outline" disabled={disabled} onClick={() => change(true)}>
          <Recycle aria-hidden />
          Reaproveitar na fila
        </Button>
      )}
      <QueuePickerDialog
        open={open}
        onOpenChange={change}
        locationId={locationId}
        title="Reaproveitar na fila"
        description="Uma cópia do conteúdo vai para o fim da fila. O post publicado não muda."
        confirmLabel="Adicionar à fila"
        pending={add.isPending}
        error={add.isError ? <QueueItemError error={add.error} /> : null}
        onConfirm={(queue) => add.mutate(queue)}
      />
    </>
  );
}
