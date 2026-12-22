import { ExternalLink, Globe } from 'lucide-react';
import { POST_ORIGIN_LABELS, type PostOrigin } from '@crmsociais/shared';
import { cn } from '@/lib/utils';

/**
 * Post importado da rede (HIS-02.9): `native: true` nas respostas de posts (tarefa 5 da spec 15) ou,
 * na falta dele, a origem deduzida `NATIVE`. Somente leitura no CRM, menos categoria e tags.
 */
export function isNativePost(post: { native?: boolean; origin?: PostOrigin }): boolean {
  return post.native === true || post.origin === 'NATIVE';
}

/**
 * Link do post na rede a partir dos destinos. Em `PostSummary` e `CalendarItem` o `permalink` do
 * destino só vem nos posts nativos (seção 4.2 da spec 15); sem ele, não há link.
 */
export function nativePermalink(targets: readonly object[]): string | null {
  for (const target of targets) {
    const permalink = (target as { permalink?: unknown }).permalink;
    if (typeof permalink === 'string' && permalink) return permalink;
  }
  return null;
}

/** Selo "Publicado na rede" (HIS-02.9). */
export function NativeBadge({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full bg-success-soft font-medium whitespace-nowrap text-success',
        compact ? 'px-1 text-[0.6875rem]' : 'px-2 py-0.5 text-xs',
        className,
      )}
    >
      <Globe aria-hidden className={compact ? 'size-3' : 'size-3.5'} />
      {POST_ORIGIN_LABELS.NATIVE}
    </span>
  );
}

/** "Ver na rede", abrindo em outra aba. */
export function NativeLink({ href, className }: { href: string; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline',
        className,
      )}
    >
      Ver na rede
      <ExternalLink aria-hidden className="size-3.5" />
    </a>
  );
}
