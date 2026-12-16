import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  closestCenter,
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { ArrowDown, ArrowUp, GripVertical, Inbox, Loader, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { QueueDetail, QueueItemSummary } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { EmptyState } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { formatDateTimeIn } from '@/features/posts/calendar/calendar-format';
import { postsKeys } from '@/features/posts/posts-api';
import { cn } from '@/lib/utils';
import { Platforms, plural, queueErrorMessage, Thumbnail } from './queue-format';
import { queuesApi, queuesKeys } from './queues-api';

const enc = encodeURIComponent;

function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

/**
 * Itens da fila em ordem (FIL-02.4, FIL-02.5): miniatura, trecho, redes, usos, último uso e
 * "Esgotado". Reordena arrastando (ponteiro) ou por "Subir"/"Descer" (teclado); "Editar" e
 * "Adicionar post" abrem o composer.
 */
export function QueueItems({
  locationId,
  queue,
  timeZone,
  canPublish,
}: {
  locationId: string;
  queue: QueueDetail;
  timeZone: string;
  canPublish: boolean;
}) {
  const client = useQueryClient();
  const [removing, setRemoving] = useState<QueueItemSummary | null>(null);
  const items = queue.items;

  const reorder = useMutation({
    mutationFn: (next: QueueItemSummary[]) =>
      queuesApi.reorder(
        locationId,
        queue.id,
        next.map((item) => item.id),
      ),
    onMutate: (next) => {
      client.setQueryData<QueueDetail>(queuesKeys.detail(locationId, queue.id), (old) =>
        old ? { ...old, items: next } : old,
      );
    },
    onSuccess: (detail) => {
      client.setQueryData(queuesKeys.detail(locationId, queue.id), detail);
      void client.invalidateQueries({ queryKey: queuesKeys.plan(locationId, queue.id) });
      void client.invalidateQueries({ queryKey: queuesKeys.list(locationId) });
      void client.invalidateQueries({ queryKey: postsKeys.all(locationId) });
    },
    onError: (error) => {
      toast.error(queueErrorMessage(error));
      void client.invalidateQueries({ queryKey: queuesKeys.detail(locationId, queue.id) });
    },
  });

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    reorder.mutate(moveItem(items, from, to));
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || over.id === active.id) return;
    move(
      items.findIndex((item) => item.id === active.id),
      items.findIndex((item) => item.id === over.id),
    );
  };

  const addPath = `/l/${enc(locationId)}/posts/novo?fila=${enc(queue.id)}`;

  return (
    <section aria-labelledby="queue-items-title" className="space-y-4 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="queue-items-title" className="text-base font-semibold">
            Itens
          </h2>
          <p className="text-sm text-muted-foreground">
            {plural(items.length, 'item', 'itens')}, na ordem em que entram no rodízio.
          </p>
        </div>
        {canPublish && (
          <Button asChild>
            <Link to={addPath}>
              <Plus aria-hidden />
              Adicionar post
            </Link>
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Inbox aria-hidden className="size-6" />}
          title="Nenhum item na fila"
          description="Adicione posts pelo composer ou use “Reaproveitar na fila” num post publicado."
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
          accessibility={{
            screenReaderInstructions: {
              draggable: 'Para reordenar pelo teclado, use os botões Subir e Descer de cada item.',
            },
          }}
        >
          <ol aria-label="Itens da fila, na ordem" aria-busy={reorder.isPending} className="divide-y">
            {items.map((item, index) => (
              <ItemRow
                key={item.id}
                item={item}
                index={index}
                total={items.length}
                timeZone={timeZone}
                canPublish={canPublish}
                busy={reorder.isPending}
                editPath={`/l/${enc(locationId)}/filas/${enc(queue.id)}/itens/${enc(item.id)}`}
                onMove={(to) => move(index, to)}
                onRemove={() => setRemoving(item)}
              />
            ))}
          </ol>
        </DndContext>
      )}

      {removing && (
        <RemoveItemDialog
          locationId={locationId}
          queueId={queue.id}
          item={removing}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}

function ItemRow({
  item,
  index,
  total,
  timeZone,
  canPublish,
  busy,
  editPath,
  onMove,
  onRemove,
}: {
  item: QueueItemSummary;
  index: number;
  total: number;
  timeZone: string;
  canPublish: boolean;
  busy: boolean;
  editPath: string;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const drag = useDraggable({ id: item.id, disabled: !canPublish || busy });
  const drop = useDroppable({ id: item.id });
  const setRef = (node: HTMLElement | null) => {
    drag.setNodeRef(node);
    drop.setNodeRef(node);
  };
  const style = drag.transform
    ? { transform: `translate3d(${drag.transform.x}px, ${drag.transform.y}px, 0)` }
    : undefined;
  const n = index + 1;
  const name = `item ${n}`;
  const preview = item.captionPreview.trim() || 'Sem legenda';

  return (
    <li
      ref={setRef}
      style={style}
      className={cn(
        'flex flex-wrap items-center gap-3 bg-card py-3',
        drag.isDragging && 'relative z-10 shadow-lg',
        drop.isOver && !drag.isDragging && 'ring-2 ring-ring',
      )}
    >
      {canPublish && (
        // O arrasto é só para o ponteiro; pelo teclado, os botões Subir e Descer.
        <span
          ref={drag.setActivatorNodeRef}
          {...drag.listeners}
          aria-hidden
          className="grid size-7 cursor-grab touch-none place-items-center text-muted-foreground active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </span>
      )}
      <span className="w-6 text-right text-sm text-muted-foreground tabular">{n}.</span>
      <Thumbnail thumbnail={item.thumbnail} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate" title={item.captionPreview}>
          {preview}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <Platforms platforms={item.platforms} />
          <span>
            {item.useCount === 0 ? 'Nunca usado' : `Usado ${plural(item.useCount, 'vez', 'vezes')}`}
          </span>
          {item.lastUsedAt && (
            <span>
              Último uso:{' '}
              <time dateTime={item.lastUsedAt}>{formatDateTimeIn(item.lastUsedAt, timeZone)}</time>
            </span>
          )}
          {item.exhausted && <Badge tone="warning">Esgotado</Badge>}
        </div>
      </div>
      {canPublish && (
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Subir ${name}`}
            disabled={busy || index === 0}
            onClick={() => onMove(index - 1)}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Descer ${name}`}
            disabled={busy || index === total - 1}
            onClick={() => onMove(index + 1)}
          >
            <ArrowDown aria-hidden />
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link to={editPath} aria-label={`Editar ${name}`}>
              <Pencil aria-hidden />
              Editar
            </Link>
          </Button>
          <Button variant="ghost" size="sm" aria-label={`Remover ${name}`} onClick={onRemove}>
            <Trash2 aria-hidden />
            Remover
          </Button>
        </div>
      )}
    </li>
  );
}

function RemoveItemDialog({
  locationId,
  queueId,
  item,
  onClose,
}: {
  locationId: string;
  queueId: string;
  item: QueueItemSummary;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: () => queuesApi.removeItem(locationId, queueId, item.id),
    onSuccess: () => {
      toast.success('Item removido da fila.');
      void client.invalidateQueries({ queryKey: queuesKeys.all(locationId) });
      void client.invalidateQueries({ queryKey: postsKeys.all(locationId) });
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title="Remover este item da fila?"
        description="Os posts futuros dele que ninguém mexeu saem do calendário e a fila é replanejada. Os já publicados ficam."
      >
        <p className="truncate rounded-md bg-secondary px-3 py-2 text-sm" title={item.captionPreview}>
          {item.captionPreview.trim() || 'Sem legenda'}
        </p>
        <FormError>{remove.isError && queueErrorMessage(remove.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Voltar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending && <Loader aria-hidden className="animate-spin" />}
            Remover item
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
