import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Loader, Repeat } from 'lucide-react';
import { toast } from 'sonner';
import type { PostDetail } from '@crmsociais/shared';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { postErrorMessage } from '../post-errors';
import { postsApi, postsKeys } from '../posts-api';

/** A ocorrência faz parte de uma série ainda ativa (pode encerrar a partir dela). */
export const hasActiveSeries = (post: PostDetail) => Boolean(post.seriesId && !post.series?.endedAt);

/**
 * "Encerrar repetição a partir daqui" (LOP-03.3), nas ações do post: confirma e chama
 * `POST series/:seriesId/end`. Esta ocorrência e as anteriores ficam; as próximas não enviadas somem.
 */
export function SeriesEndAction({
  locationId,
  post,
  disabled,
}: {
  locationId: string;
  post: PostDetail;
  disabled?: boolean;
}) {
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const end = useMutation({
    mutationFn: () => postsApi.endSeries(locationId, post.seriesId!, { fromPostId: post.id }),
    onSuccess: async () => {
      setConfirming(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: postsKeys.all(locationId) }),
        client.invalidateQueries({ queryKey: postsKeys.detail(locationId, post.id) }),
      ]);
      toast.success('Repetição encerrada. As próximas ocorrências foram apagadas.');
    },
    onError: (error) => toast.error(postErrorMessage(error)),
  });

  if (!hasActiveSeries(post)) return null;

  return (
    <>
      <Button variant="outline" disabled={disabled || end.isPending} onClick={() => setConfirming(true)}>
        <Repeat aria-hidden />
        Encerrar repetição a partir daqui
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent
          title="Encerrar a repetição?"
          description="Este post e os anteriores continuam. As próximas ocorrências que ainda não saíram são apagadas e nenhuma outra será criada."
        >
          <DialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline">Voltar</Button>
            </AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={end.isPending}
              aria-busy={end.isPending}
              onClick={() => end.mutate()}
            >
              {end.isPending && <Loader aria-hidden className="animate-spin" />}
              Encerrar repetição
            </Button>
          </DialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
