import { Film, FileText } from 'lucide-react';
import {
  PLATFORM_LABELS,
  QUEUE_ERROR_MESSAGES,
  QUEUE_STATE_LABELS,
  type PostThumbnail,
  type QueueErrorCode,
  type QueueState,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Badge } from '@/components/ui/badge';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { postErrorMessage } from '@/features/posts/post-errors';
import { ApiError } from '@/lib/http';

/** Dias da semana ISO (1 = segunda … 7 = domingo), como nos horários da fila. */
export const QUEUE_WEEKDAYS = [
  { value: 1, label: 'Segunda', short: 'Seg' },
  { value: 2, label: 'Terça', short: 'Ter' },
  { value: 3, label: 'Quarta', short: 'Qua' },
  { value: 4, label: 'Quinta', short: 'Qui' },
  { value: 5, label: 'Sexta', short: 'Sex' },
  { value: 6, label: 'Sábado', short: 'Sáb' },
  { value: 7, label: 'Domingo', short: 'Dom' },
] as const;

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Texto de um erro das rotas de filas: os códigos novos vêm do shared, o resto dos posts. */
export function queueErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code in QUEUE_ERROR_MESSAGES) {
    return QUEUE_ERROR_MESSAGES[error.code as QueueErrorCode];
  }
  return postErrorMessage(error);
}

export const isApiCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

const STATE_TONE: Readonly<Record<QueueState, 'success' | 'neutral' | 'warning'>> = {
  ACTIVE: 'success',
  PAUSED: 'neutral',
  NO_ITEMS_AVAILABLE: 'warning',
};

export function QueueStateBadge({ state }: { state: QueueState }) {
  return <Badge tone={STATE_TONE[state]}>{QUEUE_STATE_LABELS[state]}</Badge>;
}

/** Ícones das redes com o nome em texto para leitores de tela. */
export function Platforms({ platforms }: { platforms: readonly SocialPlatform[] }) {
  if (platforms.length === 0) return <span className="text-muted-foreground">Nenhuma rede</span>;
  return (
    <ul aria-label="Redes" className="flex flex-wrap items-center gap-2">
      {platforms.map((platform) => (
        <li key={platform} className="flex items-center gap-1 text-muted-foreground">
          <PlatformIcon platform={platform} className="size-3.5" />
          <span className="sr-only">{PLATFORM_LABELS[platform]}</span>
        </li>
      ))}
    </ul>
  );
}

export function Thumbnail({ thumbnail }: { thumbnail: PostThumbnail | null }) {
  return (
    <div className="relative size-12 shrink-0 overflow-hidden rounded-md border bg-secondary text-muted-foreground">
      {thumbnail?.kind === 'IMAGE' ? (
        <img src={thumbnail.url} alt="" loading="lazy" className="size-full object-cover" />
      ) : thumbnail?.kind === 'VIDEO' ? (
        <>
          <video
            src={thumbnail.url}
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
    </div>
  );
}
