import { FileText, Film } from 'lucide-react';
import {
  PLATFORM_LABELS,
  type PostSummary,
  type SocialAccountDto,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { ApprovalBadge } from '@/features/approvals/approval-badge';
import { isNativePost, NativeBadge, NativeLink, nativePermalink } from '@/features/history/native-post';
import { CategoryName, EMPTY_LABELS, originLabel, TagChips } from '@/features/labels/labels-ui';
import { QueuePostIcon } from '@/features/queues/queue-post-icon';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';
import { POST_STATUS_LABEL, STATUS_TONE_CLASS, TARGET_STATUS_LABEL } from '../post-labels';
import { CollabBadge, postCollaborators } from '../collab';
import { SeriesIcon } from '../series-icon';
import { formatDateTimeIn } from './calendar-format';

/** A partir desta largura a Lista é tabela; abaixo, cartões (CMP-NF3). */
export const LIST_TABLE_QUERY = '(min-width: 768px)';

type AccountNames = ReadonlyMap<string, Pick<SocialAccountDto, 'name'>>;

/** Seleção por linha das ações em massa (CMP-10.1); sem ela, a Lista não mostra caixas. */
export interface ListSelection {
  has: (id: string) => boolean;
  toggle: (id: string, selected: boolean) => void;
  disabled?: boolean;
}

/**
 * Visão Lista (CMP-01.5): trecho da legenda, miniatura com "+N", status, horário no fuso da
 * sub-conta, contas de destino, categoria, tags (até 2 e "+N") e origem (CAT-04.1), na ordem que a API devolve (por horário). Tabela no desktop e
 * cartões em telas pequenas, com o mesmo conteúdo.
 */
export function ListView({
  posts,
  timeZone,
  accounts,
  selection,
}: {
  posts: PostSummary[];
  timeZone: string;
  accounts: AccountNames;
  selection?: ListSelection;
}) {
  const wide = useMediaQuery(LIST_TABLE_QUERY);

  if (!wide) {
    return (
      <ul aria-label="Posts" className="divide-y">
        {posts.map((post) => (
          <li key={post.id} className="flex gap-3 px-3 py-3">
            {selection && <SelectBox post={post} selection={selection} className="mt-4" />}
            <Thumbnail post={post} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <When post={post} timeZone={timeZone} />
                <StatusBadge post={post} />
              </div>
              <Caption post={post} className="line-clamp-2" />
              <Targets post={post} accounts={accounts} />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <CategoryName category={(post.labels ?? EMPTY_LABELS).category} />
                <TagChips tags={(post.labels ?? EMPTY_LABELS).tags} />
                <span className="text-muted-foreground">Origem: {originLabel(post)}</span>
              </div>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Table aria-label="Posts">
      <THead>
        <tr>
          {selection && (
            <Th className="w-10">
              <span className="sr-only">Seleção</span>
            </Th>
          )}
          <Th>Horário</Th>
          <Th>Post</Th>
          <Th>Status</Th>
          <Th>Contas</Th>
          <Th>Categoria</Th>
          <Th>Tags</Th>
          <Th>Origem</Th>
        </tr>
      </THead>
      <TBody>
        {posts.map((post) => (
          <tr key={post.id}>
            {selection && (
              <Td className="w-10">
                <SelectBox post={post} selection={selection} />
              </Td>
            )}
            <Td className="whitespace-nowrap">
              <When post={post} timeZone={timeZone} />
            </Td>
            <Td>
              <div className="flex min-w-0 items-center gap-3">
                <Thumbnail post={post} />
                <Caption post={post} className="line-clamp-2 max-w-md" />
              </div>
            </Td>
            <Td>
              <StatusBadge post={post} />
            </Td>
            <Td>
              <Targets post={post} accounts={accounts} />
            </Td>
            <Td className="max-w-40">
              <CategoryName category={(post.labels ?? EMPTY_LABELS).category} />
            </Td>
            <Td>
              <TagChips tags={(post.labels ?? EMPTY_LABELS).tags} />
            </Td>
            <Td className="whitespace-nowrap">{originLabel(post)}</Td>
          </tr>
        ))}
      </TBody>
    </Table>
  );
}

function SelectBox({
  post,
  selection,
  className,
}: {
  post: PostSummary;
  selection: ListSelection;
  className?: string;
}) {
  const caption = post.captionPreview.trim();
  // Post publicado direto na rede fica fora das ações em massa (HIS-02.7).
  const native = isNativePost(post);
  const label = native
    ? 'Publicado na rede: fica fora das ações em massa'
    : caption
      ? `Selecionar o post “${caption.length > 60 ? `${caption.slice(0, 60)}…` : caption}”`
      : 'Selecionar o post sem legenda';
  return (
    <input
      type="checkbox"
      aria-label={label}
      className={cn('size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed', className)}
      checked={!native && selection.has(post.id)}
      disabled={selection.disabled || native}
      onChange={(event) => selection.toggle(post.id, event.target.checked)}
    />
  );
}

function When({ post, timeZone }: { post: PostSummary; timeZone: string }) {
  const at = post.scheduledAt ?? post.plannedAt;
  if (!at)
    return (
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        Sem data
        {post.seriesId && <SeriesIcon className="size-3.5" />}
        {post.queueId && <QueuePostIcon className="size-3.5" />}
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 font-medium tabular">
      <time dateTime={at}>{formatDateTimeIn(at, timeZone)}</time>
      {!post.scheduledAt && <span className="font-normal text-muted-foreground">(pretendido)</span>}
      {post.seriesId && <SeriesIcon className="size-3.5 text-muted-foreground" />}
      {post.queueId && <QueuePostIcon className="size-3.5 text-muted-foreground" />}
    </span>
  );
}

function Caption({ post, className }: { post: PostSummary; className?: string }) {
  const text = post.captionPreview ? (
    <p className={cn('min-w-0 break-words', className)}>{post.captionPreview}</p>
  ) : (
    <p className={cn('text-muted-foreground italic', className)}>Sem legenda</p>
  );
  if (!isNativePost(post)) return text;
  // Publicado direto na rede (HIS-02.9): o link para o post, quando a API o traz.
  const permalink = nativePermalink(post.targets);
  return (
    <div className="min-w-0 space-y-0.5">
      {text}
      {permalink && <NativeLink href={permalink} className="text-sm" />}
    </div>
  );
}

/** Status do post e, quando há, o selo de aprovação (APR-02.5). */
function StatusBadge({ post }: { post: PostSummary }) {
  const status = POST_STATUS_LABEL[post.status];
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span
        className={cn(
          'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
          STATUS_TONE_CLASS[status.tone],
        )}
      >
        {status.label}
      </span>
      {isNativePost(post) && <NativeBadge />}
      <ApprovalBadge status={post.approvalStatus} />
      <CollabBadge collaborators={postCollaborators(post.targets)} />
    </span>
  );
}

/** Miniatura da primeira mídia, com ícone de vídeo e "+N" quando há mais de uma (CMP-01.5). */
function Thumbnail({ post }: { post: PostSummary }) {
  const extra = post.mediaCount - 1;
  return (
    <div className="relative size-12 shrink-0 overflow-hidden rounded-md border bg-secondary text-muted-foreground">
      {post.thumbnail?.kind === 'IMAGE' ? (
        <img src={post.thumbnail.url} alt="" loading="lazy" className="size-full object-cover" />
      ) : post.thumbnail?.kind === 'VIDEO' ? (
        <>
          <video
            src={post.thumbnail.url}
            muted
            preload="metadata"
            aria-hidden
            className="size-full object-cover"
          />
          <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
            <Film aria-hidden className="size-4" />
          </span>
        </>
      ) : (
        <span className="grid size-full place-items-center">
          <FileText aria-hidden className="size-4" />
        </span>
      )}
      {extra > 0 && (
        <span className="absolute right-0.5 bottom-0.5 rounded bg-foreground/80 px-1 text-[0.6875rem] leading-4 font-semibold text-background">
          <span aria-hidden>+{extra}</span>
        </span>
      )}
      <span className="sr-only">{mediaDescription(post)}</span>
    </div>
  );
}

function mediaDescription(post: PostSummary): string {
  if (post.mediaCount === 0) return 'Sem mídia';
  const first = post.thumbnail?.kind === 'VIDEO' ? 'Vídeo' : 'Imagem';
  const extra = post.mediaCount - 1;
  return extra > 0 ? `${first} e mais ${extra} ${extra === 1 ? 'mídia' : 'mídias'}` : first;
}

function Targets({ post, accounts }: { post: PostSummary; accounts: AccountNames }) {
  if (post.targets.length === 0) return <span className="text-muted-foreground">Nenhuma conta</span>;
  return (
    <ul aria-label="Contas de destino" className="flex flex-wrap gap-x-3 gap-y-1">
      {post.targets.map((target) => (
        <li key={target.id} className="flex min-w-0 items-center gap-1.5">
          <PlatformIcon platform={target.platform} className="size-3.5 text-muted-foreground" />
          <span className="truncate">{accountName(target.accountId, target.platform, accounts)}</span>
          <span className="text-xs text-muted-foreground">· {TARGET_STATUS_LABEL[target.status]}</span>
        </li>
      ))}
    </ul>
  );
}

const accountName = (accountId: string, platform: SocialPlatform, accounts: AccountNames) =>
  accounts.get(accountId)?.name ?? PLATFORM_LABELS[platform];
