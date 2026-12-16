import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, FileText, Film } from 'lucide-react';
import {
  METRIC_STAGE_GONE_LABEL,
  METRIC_STAGE_LABELS,
  PLATFORM_LABELS,
  type MetricsPostItem,
  type MetricsSort,
  type MetricTotals,
  type PostThumbnail,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { formatDateTimeIn } from '@/features/posts/calendar/calendar-format';
import { ReuseInQueueButton } from '@/features/queues/reuse-in-queue';
import { cn } from '@/lib/utils';
import { formatCount, formatRate } from './metrics-format';

type NumericColumn = Exclude<MetricsSort, 'publishedAt'>;

/** Colunas de métrica, na ordem da tabela; todas ordenáveis (MET-06.2). */
export const METRIC_COLUMNS: readonly { key: NumericColumn; label: string }[] = [
  { key: 'reach', label: 'Alcance' },
  { key: 'views', label: 'Visualizações' },
  { key: 'likes', label: 'Curtidas' },
  { key: 'comments', label: 'Comentários' },
  { key: 'shares', label: 'Compart.' },
  { key: 'saves', label: 'Salvam.' },
  { key: 'engagement', label: 'Engajamento' },
  { key: 'engagementRate', label: 'Taxa' },
];

const formatColumn = (key: NumericColumn, value: number | null) =>
  key === 'engagementRate' ? formatRate(value) : formatCount(value);

export function Thumbnail({
  thumbnail,
  className = 'size-10',
}: {
  thumbnail: PostThumbnail | null;
  className?: string;
}) {
  if (thumbnail?.kind === 'IMAGE')
    return (
      <img
        src={thumbnail.url}
        alt=""
        loading="lazy"
        className={cn('shrink-0 rounded-md object-cover', className)}
      />
    );
  const Icon = thumbnail?.kind === 'VIDEO' ? Film : FileText;
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center rounded-md bg-secondary text-muted-foreground',
        className,
      )}
    >
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

/**
 * Tabela de posts publicados no período (MET-06.1–06.2, MET-03.3): métricas canônicas, marco e
 * horário da coleta, link na rede e a linha de total do filtro inteiro (MET-07.1).
 */
export function PostsTable({
  items,
  totals,
  sort,
  order,
  timeZone,
  accounts,
  onSort,
  locationId,
}: {
  locationId: string;
  items: MetricsPostItem[];
  totals: MetricTotals;
  sort: MetricsSort;
  order: 'asc' | 'desc';
  timeZone: string;
  accounts: Map<string, SocialAccountDto>;
  onSort: (sort: MetricsSort) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[960px] text-left text-sm">
        <caption className="sr-only">Posts publicados no período</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            <th scope="col" className="sm:sticky sm:left-0 sm:z-10 bg-card px-3 py-2.5 text-xs font-medium">
              Post
            </th>
            <SortHeader
              column="publishedAt"
              label="Publicado em"
              sort={sort}
              order={order}
              onSort={onSort}
              align="left"
            />
            {METRIC_COLUMNS.map((column) => (
              <SortHeader
                key={column.key}
                column={column.key}
                label={column.label}
                sort={sort}
                order={order}
                onSort={onSort}
              />
            ))}
            <th scope="col" className="px-3 py-2.5 text-xs font-medium">
              Coleta
            </th>
            <th scope="col" className="px-3 py-2.5 text-xs font-medium">
              <span className="sr-only">Ações</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {items.map((item) => (
            <tr key={item.targetId}>
              <td className="sm:sticky sm:left-0 sm:z-10 max-w-72 bg-card px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Thumbnail thumbnail={item.thumbnail} />
                  <div className="min-w-0">
                    <p className="truncate">{item.captionExcerpt || 'Sem legenda'}</p>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground">
                      <PlatformIcon platform={item.platform} className="size-3.5" />
                      <span className="sr-only">{PLATFORM_LABELS[item.platform]}:</span>
                      <span className="truncate">
                        {accounts.get(item.accountId)?.name ?? PLATFORM_LABELS[item.platform]}
                      </span>
                    </p>
                  </div>
                </div>
              </td>
              <td className="px-3 py-2.5 whitespace-nowrap tabular">
                {formatDateTimeIn(item.publishedAt, timeZone)}
              </td>
              {METRIC_COLUMNS.map((column) => (
                <td key={column.key} className="px-3 py-2.5 text-right tabular">
                  {formatColumn(column.key, item[column.key])}
                </td>
              ))}
              <td className="px-3 py-2.5 text-xs whitespace-nowrap text-muted-foreground">
                {item.stage && item.collectedAt ? (
                  <>
                    <span className="font-medium text-foreground">{METRIC_STAGE_LABELS[item.stage]}</span> ·{' '}
                    {formatDateTimeIn(item.collectedAt, timeZone)}
                  </>
                ) : item.done ? (
                  METRIC_STAGE_GONE_LABEL
                ) : (
                  'Aguardando primeira coleta'
                )}
              </td>
              <td className="px-3 py-2.5 whitespace-nowrap">
                <div className="flex items-center gap-1">
                  <ReuseInQueueButton
                    compact
                    locationId={locationId}
                    postId={item.postId}
                    label={`Reaproveitar na fila: ${item.captionExcerpt || 'post sem legenda'}`}
                  />
                  {item.permalink && (
                    <a
                      href={item.permalink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                    >
                      Ver na rede
                      <ExternalLink aria-hidden className="size-3.5" />
                    </a>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t-2 font-semibold">
          <tr data-testid="metrics-total-row">
            <th scope="row" className="sm:sticky sm:left-0 sm:z-10 bg-card px-3 py-2.5 text-left">
              Total · {formatCount(totals.posts)} {totals.posts === 1 ? 'publicação' : 'publicações'}
            </th>
            <td className="px-3 py-2.5" />
            {METRIC_COLUMNS.map((column) => (
              <td
                key={column.key}
                className="px-3 py-2.5 text-right tabular"
                data-testid={`total-${column.key}`}
              >
                {formatColumn(column.key, totals[column.key])}
              </td>
            ))}
            <td className="px-3 py-2.5" colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function SortHeader({
  column,
  label,
  sort,
  order,
  onSort,
  align = 'right',
}: {
  column: MetricsSort;
  label: string;
  sort: MetricsSort;
  order: 'asc' | 'desc';
  onSort: (sort: MetricsSort) => void;
  align?: 'left' | 'right';
}) {
  const active = sort === column;
  const Icon = !active ? ArrowUpDown : order === 'desc' ? ArrowDown : ArrowUp;
  return (
    <th
      scope="col"
      aria-sort={active ? (order === 'desc' ? 'descending' : 'ascending') : undefined}
      className={cn('px-3 py-2.5 text-xs font-medium whitespace-nowrap', align === 'right' && 'text-right')}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          'inline-flex items-center gap-1 rounded outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30',
          active && 'text-foreground',
        )}
      >
        {label}
        <Icon aria-hidden className="size-3" />
      </button>
    </th>
  );
}
