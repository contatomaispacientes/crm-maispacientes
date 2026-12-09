import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader } from 'lucide-react';
import { toast } from 'sonner';
import { PLATFORM_LABELS, type SocialAccountDto } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { connectionsApi, connectionsKeys } from './connections-api';

/** Confirmação de desconexão com a contagem dos posts agendados (CON-08.1, CON-08.2). */
export function DisconnectDialog({
  account,
  locationId,
  onClose,
}: {
  account: SocialAccountDto;
  locationId: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: connectionsKeys.disconnectPreview(locationId, account.id),
    queryFn: ({ signal }) => connectionsApi.disconnectPreview(locationId, account.id, signal),
    staleTime: 0,
  });
  const disconnect = useMutation({
    mutationFn: () => connectionsApi.disconnect(locationId, account.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: connectionsKeys.accounts(locationId) });
      void client.invalidateQueries({ queryKey: connectionsKeys.status(locationId) });
      toast.success(`${account.name} foi desconectada.`);
      onClose();
    },
  });

  const count = preview.data?.scheduledPostsCount;
  const network = PLATFORM_LABELS[account.platform];

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Desconectar ${account.name}?`}
        description="A conta deixa de publicar e de ser medida. Os posts, as métricas e o registro da conta continuam guardados."
      >
        <div className="space-y-2">
          <p aria-live="polite" className="font-medium text-foreground">
            {preview.isPending
              ? 'Contando os posts agendados…'
              : preview.isError
                ? 'Não foi possível contar os posts agendados para esta conta.'
                : count === 0
                  ? 'Nenhum post agendado para esta conta.'
                  : count === 1
                    ? '1 post agendado ficará retido até reconectar.'
                    : `${count} posts agendados ficarão retidos até reconectar.`}
          </p>
          <p className="text-muted-foreground">
            Pedimos ao {network} para revogar o acesso quando a rede permite. Para ter certeza, remova também
            o app nas configurações de apps conectados do {network}.
          </p>
        </div>
        <FormError>{disconnect.isError && agencyErrorMessage(disconnect.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button
            variant="destructive"
            size="lg"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            {disconnect.isPending && <Loader aria-hidden className="animate-spin" />}
            Desconectar
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
