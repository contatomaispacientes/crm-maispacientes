import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListOrdered, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { DEFAULT_TIMEZONE, describeQueueFrequency } from '@crmsociais/shared';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader } from '@/components/ui/dialog';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { useCurrentLocation } from '@/features/location/location-context';
import { formatDateTimeIn } from '@/features/posts/calendar/calendar-format';
import { useCan } from '@/lib/permissions';
import { isApiCode, QueueStateBadge, queueErrorMessage } from './queue-format';
import { NEW_QUEUE_VALUES, QueueSettingsForm, toSettingsInput } from './queue-settings-form';
import { queuesApi, queuesKeys } from './queues-api';

export const queuePath = (locationId: string, queueId: string) =>
  `/l/${encodeURIComponent(locationId)}/filas/${encodeURIComponent(queueId)}`;

/** Filas evergreen da sub-conta (FIL-01.2) e "Nova fila" (FIL-01.1). */
export function QueuesPage() {
  const location = useCurrentLocation();
  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const canPublish = useCan()('POSTS_PUBLISH');
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    queryKey: queuesKeys.list(locationId),
    queryFn: ({ signal }) => queuesApi.list(locationId, signal),
    enabled: Boolean(locationId),
  });

  const newButton = canPublish && (
    <Button onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      Nova fila
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Filas"
        description="Posts que não envelhecem, publicados sozinhos em horários fixos da semana."
        actions={newButton}
      />
      <QueryStates
        query={query}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<ListOrdered aria-hidden className="size-6" />}
            title="Nenhuma fila ainda"
            description="Crie uma fila, escolha os horários da semana e adicione posts: o sistema publica e recicla."
            action={newButton || undefined}
          />
        }
      >
        {(data) => (
          <Table>
            <caption className="sr-only">Filas da sub-conta</caption>
            <THead>
              <tr>
                <Th>Nome</Th>
                <Th>Itens</Th>
                <Th>Publicações por semana</Th>
                <Th>Próxima publicação</Th>
                <Th>Situação</Th>
              </tr>
            </THead>
            <TBody>
              {data.items.map((queue) => (
                <tr key={queue.id}>
                  <Td className="font-medium">
                    <Link to={queuePath(locationId, queue.id)} className="text-primary hover:underline">
                      {queue.name}
                    </Link>
                  </Td>
                  <Td className="tabular">{queue.itemCount}</Td>
                  <Td>{describeQueueFrequency(queue.slots.length)}</Td>
                  <Td className="whitespace-nowrap">
                    {queue.nextAt ? (
                      <time dateTime={queue.nextAt}>{formatDateTimeIn(queue.nextAt, timeZone)}</time>
                    ) : (
                      <span className="text-muted-foreground">Nenhuma</span>
                    )}
                  </Td>
                  <Td>
                    <QueueStateBadge state={queue.state} />
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
      </QueryStates>
      {creating && <NewQueueDialog locationId={locationId} onClose={() => setCreating(false)} />}
    </>
  );
}

function NewQueueDialog({ locationId, onClose }: { locationId: string; onClose: () => void }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (values: Parameters<typeof toSettingsInput>[0]) =>
      queuesApi.create(locationId, toSettingsInput(values)),
    onSuccess: (queue) => {
      client.setQueryData(queuesKeys.detail(locationId, queue.id), queue);
      void client.invalidateQueries({ queryKey: queuesKeys.list(locationId) });
      toast.success(`Fila “${queue.name}” criada. Adicione posts a ela.`);
      void navigate(queuePath(locationId, queue.id));
    },
  });
  const nameTaken = isApiCode(create.error, 'QUEUE_NAME_TAKEN');

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[min(34rem,calc(100vw-2rem))]">
        <DialogHeader
          title="Nova fila"
          description="Os horários valem para todos os posts da fila; cada post sai nas contas com que foi criado."
        />
        <QueueSettingsForm
          defaultValues={NEW_QUEUE_VALUES}
          submitLabel="Criar fila"
          pending={create.isPending}
          error={create.isError && !nameTaken && queueErrorMessage(create.error)}
          nameError={nameTaken ? queueErrorMessage(create.error) : null}
          onSubmit={(values) => create.mutate(values)}
        />
      </DialogContent>
    </Dialog>
  );
}
