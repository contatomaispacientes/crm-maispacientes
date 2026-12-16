import { useParams } from 'react-router';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { AssetDto } from '@crmsociais/shared';
import { ErrorState, LoadingState } from '@/components/states';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { useCurrentLocation } from '@/features/location/location-context';
import { postValues } from '@/features/posts/composer/composer-form';
import { assetKey, Composer } from '@/features/posts/composer/composer-page';
import { locationApi } from '@/lib/location-api';
import { queuesApi, queuesKeys } from './queues-api';

/**
 * `filas/:queueId/itens/:itemId` (FIL-02.4): o formulário do composer com o conteúdo do item, sem
 * dia, agendamento, aprovação nem série. Salvar manda `PUT` com a versão do modelo e volta à fila.
 */
export function QueueItemComposerPage() {
  const location = useCurrentLocation();
  const { queueId = '', itemId = '' } = useParams();
  const locationId = location?.id ?? '';
  const item = useQuery({
    queryKey: queuesKeys.item(locationId, queueId, itemId),
    queryFn: ({ signal }) => queuesApi.getItem(locationId, queueId, itemId, signal),
    enabled: Boolean(locationId && queueId && itemId),
  });
  const accounts = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId),
  });
  const media = useQueries({
    queries: (item.data?.mediaAssetIds ?? []).map((assetId) => ({
      queryKey: assetKey(locationId, assetId),
      queryFn: ({ signal }: { signal: AbortSignal }) => locationApi.getAsset(locationId, assetId, signal),
      staleTime: Infinity,
    })),
  });

  if (!location) return null;
  const failed = [item, accounts, ...media].find((query) => query.isError);
  if (failed) {
    return (
      <ErrorState
        error={failed.error}
        onRetry={() => {
          void item.refetch();
          void accounts.refetch();
        }}
      />
    );
  }
  if (!item.data || !accounts.data || media.some((query) => !query.data)) {
    return <LoadingState rows={6} label="Carregando o item da fila…" />;
  }
  const assets = media.map((query) => query.data as AssetDto);
  return (
    <Composer
      key={`${item.data.id}:${item.data.version}`}
      locationId={locationId}
      timeZone={location.timezone}
      accounts={accounts.data}
      post={item.data}
      initial={postValues(item.data, assets, location.timezone)}
      queueItem={{ queueId, itemId }}
    />
  );
}
