import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, FileText, Film, Info } from 'lucide-react';
import {
  METRIC_STAGE_GONE_LABEL,
  METRIC_STAGE_IMPORT_HINT,
  METRIC_STAGE_LABELS,
  NO_CATEGORY_LABEL,
  PLATFORM_LABELS,
  POST_ORIGIN_LABELS,
  type MetricsPostItem,
  type MetricsSort,
  type MetricTotals,
  type PostThumbnail,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { formatDateIn, formatDateTimeIn } from '@/features/posts/calendar/calendar-format';
import { CollabBadge } from '@/features/posts/collab';
import { ReuseInQueueButton } from '@/features/queues/reuse-in-queue';
import { cn } from '@/lib/utils';
import { CategoryDot } from './label-filters';
import { formatCount, formatRate, NO_VALUE } from './metrics-format';

/** Tags visíveis na célula; as demais viram "+N" (como na Lista do calendário, CAT-04.1). */
export const TAGS_SHOWN = 2;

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
      <table className="w-full min-w-[1240px] text-left text-sm">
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
            <th scope="col" className="px-3 py-2.5 text-xs font-medium">
              Categoria
            </th>
            <th scope="col" className="px-3 py-2.5 text-xs font-medium">
              Tags
            </th>
            <th scope="col" className="px-3 py-2.5 text-xs font-medium">
              Origem
            </th>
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
                      <CollabBadge collaborators={item.collaborators ?? []} compact />
                    </p>
                  </div>
                </div>
              </td>
              <td className="px-3 py-2.5 whitespace-nowrap tabular">
                {formatDateTimeIn(item.publishedAt, timeZone)}
              </td>
              <LabelCells item={item} />
              {METRIC_COLUMNS.map((column) => (
                <td key={column.key} className="px-3 py-2.5 text-right tabular">
                  {formatColumn(column.key, item[column.key])}
                </td>
              ))}
              <td className="px-3 py-2.5 text-xs whitespace-nowrap text-muted-foreground">
                {item.stage === 'IMPORT' && item.collectedAt ? (
                  // Coleta única da importação (HIS-03.3): o dia e a dica de que não muda mais.
                  <span title={METRIC_STAGE_IMPORT_HINT}>
                    <span className="font-medium text-foreground">{METRIC_STAGE_LABELS.IMPORT}</span> ·{' '}
                    {formatDateIn(item.collectedAt, timeZone)}
                    <Info aria-hidden className="ml-1 inline size-3.5 align-[-2px]" />
                    <span className="sr-only"> ({METRIC_STAGE_IMPORT_HINT})</span>
                  </span>
                ) : item.stage && item.collectedAt ? (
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
                  {/* Publicado direto na rede não é duplicado para agendar (HIS-02.7). */}
                  {item.origin !== 'NATIVE' && (
                    <ReuseInQueueButton
                      compact
                      locationId={locationId}
                      postId={item.postId}
                      label={`Reaproveitar na fila: ${item.captionExcerpt || 'post sem legenda'}`}
                    />
                  )}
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
            <td className="px-3 py-2.5" colSpan={4} />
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

/** Categoria, tags e origem do post (CAT-05.1). Campos ausentes (servidor antigo) mostram "—". */
function LabelCells({ item }: { item: MetricsPostItem }) {
  const tags = item.tags ?? [];
  const hidden = tags.slice(TAGS_SHOWN);
  return (
    <>
      <td className="max-w-40 px-3 py-2.5">
        {item.category === undefined ? (
          NO_VALUE
        ) : (
          <span className="flex min-w-0 items-center gap-1.5">
            <CategoryDot color={item.category?.color ?? null} />
            <span className={cn('truncate', !item.category && 'text-muted-foreground')}>
              {item.category?.name ?? NO_CATEGORY_LABEL}
            </span>
          </span>
        )}
      </td>
      <td className="max-w-48 px-3 py-2.5">
        {tags.length === 0 ? (
          <span className="text-muted-foreground">{NO_VALUE}</span>
        ) : (
          <span className="flex min-w-0 items-center gap-1">
            {tags.slice(0, TAGS_SHOWN).map((tag) => (
              <span key={tag.id} className="truncate rounded-full bg-secondary px-2 py-0.5 text-xs">
                {tag.name}
              </span>
            ))}
            {hidden.length > 0 && (
              <span
                className="shrink-0 text-xs text-muted-foreground"
                title={hidden.map((tag) => tag.name).join(', ')}
              >
                +{hidden.length}
                <span className="sr-only">: {hidden.map((tag) => tag.name).join(', ')}</span>
              </span>
            )}
          </span>
        )}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap">
        {item.origin ? POST_ORIGIN_LABELS[item.origin] : NO_VALUE}
      </td>
    </>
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
