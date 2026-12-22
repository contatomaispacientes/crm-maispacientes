import { PLATFORM_LABELS, type MetricsPostItem } from '@crmsociais/shared';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { ReuseInQueueButton } from '@/features/queues/reuse-in-queue';
import { formatCount, formatRate } from './metrics-format';
import { Thumbnail } from './posts-table';

/** "Top 5 por engajamento" (MET-06.3): `metrics/posts?sort=engagement&order=desc&pageSize=5`. */
export function TopPosts({ items, locationId }: { items: MetricsPostItem[]; locationId: string }) {
  return (
    <section aria-labelledby="top-posts-title" className="rounded-lg border bg-card p-3">
      <h2 id="top-posts-title" className="text-sm font-semibold">
        Top 5 por engajamento
      </h2>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">Nenhuma publicação no período.</p>
      ) : (
        <ol className="mt-2 divide-y">
          {items.map((item, index) => (
            <li key={item.targetId} className="flex items-center gap-3 py-2">
              <span className="w-4 shrink-0 text-xs font-semibold text-muted-foreground tabular">
                {index + 1}
              </span>
              <Thumbnail thumbnail={item.thumbnail} className="size-9" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{item.captionExcerpt || 'Sem legenda'}</p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <PlatformIcon platform={item.platform} className="size-3.5" />
                  {PLATFORM_LABELS[item.platform]}
                </p>
              </div>
              <div className="shrink-0 text-right tabular">
                <p className="text-sm font-semibold">{formatCount(item.engagement)}</p>
                <p className="text-xs text-muted-foreground">{formatRate(item.engagementRate)}</p>
              </div>
              {item.origin !== 'NATIVE' && (
                <ReuseInQueueButton
                  compact
                  locationId={locationId}
                  postId={item.postId}
                  label={`Reaproveitar na fila: ${item.captionExcerpt || 'post sem legenda'}`}
                />
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
