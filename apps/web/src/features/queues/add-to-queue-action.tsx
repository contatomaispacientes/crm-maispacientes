import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ListOrdered, Loader } from 'lucide-react';
import { toast } from 'sonner';
import type { QueueSummary, SocialAccountDto } from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import type { ComposerActionContext } from '@/features/posts/composer/composer-page';
import { issueCount } from '@/features/posts/composer/issues';
import { postsKeys } from '@/features/posts/posts-api';
import { useCan } from '@/lib/permissions';
import { QueueItemError, QueuePickerDialog, queuePath } from './queue-picker-dialog';
import { queuesApi, queuesKeys } from './queues-api';

/** `posts/novo?fila=<queueId>`: o composer em modo fila (spec 11, seção 3.6). */
export const QUEUE_PARAM = 'fila';
const ACTION_PARAM = 'acao';
const ACTION = 'fila';

/** Corpo da URL de um post com a fila escolhida, preservada entre salvar e adicionar. */
export const queueSearch = (queueId: string | null) =>
  queueId ? `?${new URLSearchParams({ [QUEUE_PARAM]: queueId })}` : '';

/**
 * "Adicionar à fila" no rodapé do composer (FIL-02.1), só para quem publica e só em rascunho. Como o
 * "Agendar": salva antes e abre a escolha da fila pela URL (`?acao=fila`); confirma com `POST items`
 * e `removeSource: true`, e o rascunho vira item da fila. Em modo fila (`?fila=`), é o botão principal.
 */
export function AddToQueueAction({
  context,
  locationId,
  accounts,
  primary = false,
}: {
  context: ComposerActionContext;
  locationId: string;
  accounts: readonly SocialAccountDto[];
  primary?: boolean;
}) {
  const can = useCan();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [opening, setOpening] = useState(false);
  const { post, targets, issues, dirty } = context;
  const queueId = params.get(QUEUE_PARAM);
  const open = Boolean(post) && params.get(ACTION_PARAM) === ACTION;

  const add = useMutation({
    mutationFn: (queue: QueueSummary) =>
      queuesApi.addItem(locationId, queue.id, { fromPostId: post!.id, removeSource: true }),
    onSuccess: (_item, queue) => {
      toast.success(`Post adicionado à fila ${queue.name}.`);
      navigate(queuePath(locationId, queue.id));
      // O rascunho foi apagado: as listas e o calendário buscam de novo quando abrirem.
      void queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId), refetchType: 'none' });
      void queryClient.invalidateQueries({ queryKey: queuesKeys.all(locationId) });
    },
  });

  if (!can('POSTS_PUBLISH')) return null;
  // Só rascunho vira item da fila (`QUEUE_SOURCE_NOT_DRAFT`).
  if (post && post.targets.some((target) => target.status !== 'DRAFT')) return null;

  const blocked = targets.length === 0 || issueCount(issues) > 0;
  const start = async () => {
    let id = post?.id;
    if (!post || dirty) {
      setOpening(true);
      const saved = await context.save();
      setOpening(false);
      if (!saved) return;
      id = saved.id;
    }
    const next = new URLSearchParams();
    if (queueId) next.set(QUEUE_PARAM, queueId);
    next.set(ACTION_PARAM, ACTION);
    navigate(`/l/${locationId}/posts/${id}?${next}`, { replace: true });
  };
  const close = () => {
    add.reset();
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(ACTION_PARAM);
        return next;
      },
      { replace: true },
    );
  };

  return (
    <>
      <Button
        type="button"
        variant={primary ? 'default' : 'outline'}
        size="lg"
        disabled={blocked || opening}
        aria-busy={opening}
        onClick={() => void start()}
      >
        {opening ? <Loader aria-hidden className="animate-spin" /> : <ListOrdered aria-hidden />}
        Adicionar à fila
      </Button>
      <QueuePickerDialog
        open={open}
        onOpenChange={(next) => !next && close()}
        locationId={locationId}
        title="Adicionar à fila"
        description="O conteúdo vai para o fim da fila e o rascunho sai do calendário."
        confirmLabel="Adicionar à fila"
        initialQueueId={queueId}
        pending={add.isPending}
        error={add.isError ? <QueueItemError error={add.error} accounts={accounts} /> : null}
        onConfirm={(queue) => add.mutate(queue)}
      />
    </>
  );
}
