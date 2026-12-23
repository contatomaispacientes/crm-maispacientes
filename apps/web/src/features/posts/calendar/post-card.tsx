import type { ComponentProps, CSSProperties } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Clock, FileText, Film } from 'lucide-react';
import {
  CATEGORY_COLOR_HEX,
  PLATFORM_LABELS,
  POST_HOLD_MESSAGES,
  type CalendarItem,
  type PostFailureReason,
  type PostTargetStatus,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { ApprovalBadge } from '@/features/approvals/approval-badge';
import { isNativePost, NativeBadge, NativeLink, nativePermalink } from '@/features/history/native-post';
import { CategoryName, originLabel, TagChips } from '@/features/labels/labels-ui';
import { QueuePostIcon } from '@/features/queues/queue-post-icon';
import { cn } from '@/lib/utils';
import { POST_STATUS_LABEL, STATUS_TONE_CLASS, TARGET_STATUS_LABEL } from '../post-labels';
import { CollabBadge, postCollaborators } from '../collab';
import { SeriesIcon } from '../series-icon';
import { formatDateTimeIn, formatTimeIn } from './calendar-format';
import { CELL_ITEM_ATTR } from './use-calendar-grid';

export type AccountNames = ReadonlyMap<string, Pick<SocialAccountDto, 'name'>>;
type CalendarTarget = CalendarItem['targets'][number];

/** Espera antes de abrir a prévia no hover; no foco do teclado vale a mesma espera curta. */
export const PREVIEW_OPEN_DELAY_MS = 300;

/** Cor da bolinha de status de cada destino; o texto do status vai junto, para o leitor de tela. */
const TARGET_DOT: Readonly<Record<PostTargetStatus, string>> = {
  DRAFT: 'bg-muted-foreground/60',
  SCHEDULED: 'bg-primary',
  QUEUED: 'bg-primary',
  PUBLISHING: 'bg-primary',
  RETRYING: 'bg-warning',
  PUBLISHED: 'bg-success',
  FAILED: 'bg-destructive',
  ON_HOLD: 'bg-warning',
  CANCELED: 'bg-muted-foreground/40',
};

/** Motivo da falha em poucas palavras (a mensagem completa fica no painel dos destinos). */
const FAILURE_REASON_LABEL: Readonly<Record<PostFailureReason, string>> = {
  VALIDATION_FAILED: 'O conteúdo não atende às regras da rede.',
  CONTENT_REJECTED: 'A rede recusou o conteúdo.',
  MEDIA_REJECTED: 'A rede recusou a mídia.',
  PLATFORM_UNAVAILABLE: 'A rede ficou indisponível.',
  PUBLISH_UNCONFIRMED: 'Não deu para confirmar a publicação.',
};

const accountName = (target: CalendarTarget, accounts: AccountNames) =>
  accounts.get(target.accountId)?.name ?? PLATFORM_LABELS[target.platform];

/**
 * Faixas de texto do card (CMP-02.2, CMP-02.5): o problema é dito em palavras, não só com cor.
 */
export function cardProblems(item: CalendarItem): string[] {
  const problems: string[] = [];
  const failed = item.targets.filter((target) => target.status === 'FAILED').length;
  if (failed > 0) problems.push(failed === 1 ? '1 falhou' : `${failed} falharam`);
  const held = item.targets.filter((target) => target.status === 'ON_HOLD');
  const isAccountHold = (reason: string | null) => reason !== 'OVERDUE' && reason !== 'APPROVAL_PENDING';
  if (held.some((target) => isAccountHold(target.holdReason))) problems.push('Retido: reconectar');
  if (held.some((target) => target.holdReason === 'OVERDUE')) problems.push('Retido: horário passou');
  if (held.some((target) => target.holdReason === 'APPROVAL_PENDING'))
    problems.push('Retido: aguardando aprovação');
  if (item.conflict) problems.push('Conflito de horário');
  return problems;
}

/** Problema de um destino, para a prévia. */
function targetProblem(target: CalendarTarget): string | null {
  if (target.status === 'ON_HOLD' && target.holdReason) return POST_HOLD_MESSAGES[target.holdReason];
  if (target.status === 'FAILED') {
    return target.failureReason ? FAILURE_REASON_LABEL[target.failureReason] : 'A publicação falhou.';
  }
  return null;
}

export interface PostCardProps extends Omit<ComponentProps<typeof Link>, 'to' | 'children'> {
  item: CalendarItem;
  timeZone: string;
  accounts: AccountNames;
  /** Caminho do post (`/l/:locationId/posts/:postId`). */
  href: string;
  /** Mês: uma linha de legenda; grade de horas: o que couber na altura. */
  density?: 'compact' | 'regular';
  style?: CSSProperties;
}

/**
 * Card do post no calendário (CMP-02.1, 02.2, 02.5): hora, trecho da legenda, miniatura, contas com
 * a bolinha de status e as faixas de problema. Rascunho no dia pretendido fica tracejado. É um link
 * para o post; passar o cursor ou focar abre a prévia (CMP-02.6). As props extras vão para o link,
 * para o arrastar (tarefa 16) espalhar `attributes`, `listeners` e o `ref` do `useDraggable`.
 */
export function PostCard({
  item,
  timeZone,
  accounts,
  href,
  density = 'compact',
  className,
  style,
  ...linkProps
}: PostCardProps) {
  const problems = cardProblems(item);
  const time = formatTimeIn(item.at, timeZone);
  const caption = item.captionPreview || 'Sem legenda';

  return (
    <HoverCard openDelay={PREVIEW_OPEN_DELAY_MS} closeDelay={100}>
      <HoverCardTrigger asChild>
        <Link
          to={href}
          {...{ [CELL_ITEM_ATTR]: '' }}
          data-post-id={item.id}
          style={style}
          className={cn(
            'group/card flex min-w-0 flex-col gap-0.5 overflow-hidden rounded-md border bg-card px-1.5 py-1 text-left text-xs leading-4 shadow-[0_1px_2px_oklch(0.2_0.03_265/0.08)] outline-none hover:border-primary/50 focus-visible:ring-[3px] focus-visible:ring-ring/50',
            item.isPlanned && 'border-dashed bg-secondary/40',
            problems.length > 0 && 'border-l-[3px] border-l-destructive',
            className,
          )}
          {...linkProps}
        >
          <span className="flex min-w-0 items-center gap-1">
            {item.labels?.category && (
              // Cor da categoria (CAT-04.1); o nome vai no rótulo acessível, a cor não é a única pista.
              <span
                role="img"
                aria-label={`Categoria: ${item.labels.category.name}`}
                title={item.labels.category.name}
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: CATEGORY_COLOR_HEX[item.labels.category.color] }}
              />
            )}
            <time dateTime={item.at} className="font-semibold tabular">
              {time}
            </time>
            {item.isPlanned && (
              <span className="rounded bg-secondary px-1 text-[0.6875rem] font-medium text-secondary-foreground">
                Rascunho
              </span>
            )}
            {isNativePost(item) && <NativeBadge compact />}
            <ApprovalBadge status={item.approvalStatus} size="compact" className="truncate" />
            <CollabBadge collaborators={postCollaborators(item.targets)} compact />
            {item.seriesId && <SeriesIcon className="size-3 text-muted-foreground" />}
            {item.queueId && <QueuePostIcon className="size-3 text-muted-foreground" />}
            <TargetDots targets={item.targets} accounts={accounts} />
          </span>
          <span className="flex min-w-0 items-start gap-1.5">
            {density === 'regular' && <CardThumbnail item={item} />}
            <span
              className={cn(
                'min-w-0 flex-1 break-words',
                density === 'compact' ? 'truncate' : 'line-clamp-2',
                !item.captionPreview && 'text-muted-foreground italic',
              )}
            >
              {caption}
            </span>
            {density === 'compact' && item.mediaCount > 0 && <MediaIcon item={item} />}
          </span>
          {problems.map((problem) => (
            <span key={problem} className="flex items-center gap-1 truncate font-medium text-destructive">
              <AlertTriangle aria-hidden className="size-3 shrink-0" />
              {problem}
            </span>
          ))}
        </Link>
      </HoverCardTrigger>
      <HoverCardContent
        side="right"
        role="region"
        aria-label="Prévia do post"
        className="w-80 p-3"
        // O Esc com a prévia aberta só a fecha; não chega ao card (que voltaria para a célula).
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        <PostPreview item={item} timeZone={timeZone} accounts={accounts} problems={problems} />
      </HoverCardContent>
    </HoverCard>
  );
}

/** Ícone de cada conta de destino com a bolinha do status (CMP-02.1). */
function TargetDots({ targets, accounts }: { targets: CalendarItem['targets']; accounts: AccountNames }) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1">
      {targets.map((target) => (
        <span key={target.id} className="relative inline-flex text-muted-foreground">
          <PlatformIcon platform={target.platform} className="size-3.5" />
          <span
            aria-hidden
            className={cn(
              'absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-card',
              TARGET_DOT[target.status],
            )}
          />
          <span className="sr-only">
            {`${accountName(target, accounts)}: ${TARGET_STATUS_LABEL[target.status]}`}
          </span>
        </span>
      ))}
    </span>
  );
}

function MediaIcon({ item }: { item: CalendarItem }) {
  const Icon = item.thumbnail?.kind === 'VIDEO' ? Film : FileText;
  return item.thumbnail?.kind === 'IMAGE' ? (
    <img src={item.thumbnail.url} alt="" loading="lazy" className="size-4 shrink-0 rounded-sm object-cover" />
  ) : (
    <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
  );
}

/** Miniatura da primeira mídia; vídeo com o ícone por cima. */
function CardThumbnail({ item, size = 'size-8' }: { item: CalendarItem; size?: string }) {
  if (!item.thumbnail) return null;
  return (
    <span className={cn('relative shrink-0 overflow-hidden rounded-sm bg-secondary', size)}>
      {item.thumbnail.kind === 'IMAGE' ? (
        <img src={item.thumbnail.url} alt="" loading="lazy" className="size-full object-cover" />
      ) : (
        <>
          <video
            src={item.thumbnail.url}
            muted
            preload="metadata"
            aria-hidden
            className="size-full object-cover"
          />
          <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
            <Film aria-hidden className="size-3.5" />
          </span>
        </>
      )}
    </span>
  );
}

/** Prévia maior (CMP-02.6): legenda, mídia e o status de cada destino, com o problema em texto. */
function PostPreview({
  item,
  timeZone,
  accounts,
  problems,
}: {
  item: CalendarItem;
  timeZone: string;
  accounts: AccountNames;
  problems: string[];
}) {
  const status = POST_STATUS_LABEL[item.status];
  const extra = item.mediaCount - 1;
  const native = isNativePost(item);
  const permalink = native ? nativePermalink(item.targets) : null;
  const collaborators = postCollaborators(item.targets);
  return (
    <div className="space-y-3 text-sm">
      {native && (
        // Publicado direto na rede (HIS-02.9): selo e o link para o post.
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <NativeBadge />
          {permalink && <NativeLink href={permalink} />}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-medium tabular">
          <Clock aria-hidden className="size-3.5 text-muted-foreground" />
          {formatDateTimeIn(item.at, timeZone)}
          {item.isPlanned && <span className="font-normal text-muted-foreground">(pretendido)</span>}
        </span>
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
            STATUS_TONE_CLASS[status.tone],
          )}
        >
          {status.label}
        </span>
      </div>
      {collaborators.length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs">
          <CollabBadge collaborators={collaborators} />
          <span className="text-muted-foreground">
            {collaborators.map((handle) => `@${handle}`).join(', ')}
          </span>
        </p>
      )}
      {item.approvalStatus && item.approvalStatus !== 'NONE' && (
        <p className="flex items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">Aprovação:</span>
          <ApprovalBadge status={item.approvalStatus} />
        </p>
      )}
      {item.thumbnail && (
        <div className="relative">
          {item.thumbnail.kind === 'IMAGE' ? (
            <img src={item.thumbnail.url} alt="" className="max-h-48 w-full rounded-md object-cover" />
          ) : (
            <video
              src={item.thumbnail.url}
              muted
              preload="metadata"
              aria-hidden
              className="max-h-48 w-full rounded-md bg-black object-cover"
            />
          )}
          {extra > 0 && (
            <span className="absolute right-1.5 bottom-1.5 rounded bg-foreground/80 px-1.5 text-xs font-semibold text-background">
              +{extra} {extra === 1 ? 'mídia' : 'mídias'}
            </span>
          )}
        </div>
      )}
      <p
        className={cn(
          'break-words whitespace-pre-line',
          !item.captionPreview && 'text-muted-foreground italic',
        )}
      >
        {item.captionPreview || 'Sem legenda'}
      </p>
      {problems.length > 0 && <p className="font-medium text-destructive">{problems.join(' · ')}</p>}
      {item.labels && (
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Categoria</dt>
          <dd className="min-w-0">
            <CategoryName category={item.labels.category} />
          </dd>
          {item.labels.tags.length > 0 && (
            <>
              <dt className="text-muted-foreground">Tags</dt>
              <dd className="min-w-0">
                <TagChips tags={item.labels.tags} max={5} />
              </dd>
            </>
          )}
          {item.origin && (
            <>
              <dt className="text-muted-foreground">Origem</dt>
              <dd>{originLabel(item)}</dd>
            </>
          )}
        </dl>
      )}
      <ul aria-label="Status por conta" className="space-y-1.5 border-t pt-2">
        {item.targets.map((target) => {
          const problem = targetProblem(target);
          return (
            <li key={target.id} className="text-xs">
              <span className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2 shrink-0 rounded-full', TARGET_DOT[target.status])} />
                <PlatformIcon platform={target.platform} className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 truncate font-medium">{accountName(target, accounts)}</span>
                <span className="ml-auto text-muted-foreground">{TARGET_STATUS_LABEL[target.status]}</span>
              </span>
              {problem && <span className="mt-0.5 block pl-5 text-destructive">{problem}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
