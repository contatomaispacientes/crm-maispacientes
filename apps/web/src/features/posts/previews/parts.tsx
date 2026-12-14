import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import type { PostFormat, SocialPlatform } from '@crmsociais/shared';
import { cn } from '@/lib/utils';
import { foldCaption } from './truncation';
import type { PreviewAccount, PreviewMedia } from './types';

export const FORMAT_LABEL: Record<PostFormat, string> = {
  PHOTO: 'Foto',
  CAROUSEL: 'Carrossel',
  REEL: 'Reel',
  TEXT: 'Texto',
  LINK: 'Link',
  VIDEO: 'Vídeo',
};

/** Nome curto da conta: o @ quando a rede tem, senão o nome. */
export const handleOf = (account: PreviewAccount) => account.username || account.name;

export function PreviewAvatar({ account, className }: { account: PreviewAccount; className?: string }) {
  const initials = account.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');
  if (account.avatarUrl) {
    // Foto do storage do sistema, nunca do CDN da rede (ADR-006).
    return (
      <img
        src={account.avatarUrl}
        alt=""
        loading="lazy"
        className={cn('size-8 shrink-0 rounded-full border object-cover', className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground',
        className,
      )}
    >
      {initials}
    </span>
  );
}

/** Quadro com a proporção do formato. `data-ratio` deixa a proporção legível nos testes. */
export function MediaFrame({
  ratio,
  children,
  className,
}: {
  ratio: number;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-testid="preview-frame"
      data-ratio={ratio.toFixed(4)}
      style={{ aspectRatio: String(ratio) }}
      className={cn('relative w-full overflow-hidden bg-muted', className)}
    >
      {children}
    </div>
  );
}

export function MediaView({ item, label }: { item: PreviewMedia | undefined; label: string }) {
  if (!item) {
    return (
      <div className="absolute inset-0 grid place-items-center text-muted-foreground">
        <span className="flex flex-col items-center gap-1 text-xs">
          <ImageOff className="size-5" aria-hidden />
          Sem mídia
        </span>
      </div>
    );
  }
  if (item.kind === 'VIDEO') {
    return (
      <video
        key={item.id}
        src={item.url}
        preload="metadata"
        muted
        playsInline
        aria-label={label}
        className="absolute inset-0 size-full object-cover"
      />
    );
  }
  return <img key={item.id} src={item.url} alt={label} className="absolute inset-0 size-full object-cover" />;
}

/**
 * Carrossel da prévia: botões, pontos e setas do teclado (← →, Home, End) com o foco no próprio
 * carrossel (CMP-05.2).
 */
export function MediaCarousel({ media, ratio }: { media: readonly PreviewMedia[]; ratio: number }) {
  const [index, setIndex] = useState(0);
  const count = media.length;
  const current = Math.min(index, Math.max(0, count - 1));
  const go = (next: number) => setIndex(Math.min(count - 1, Math.max(0, next)));

  const onKeyDown = (event: KeyboardEvent) => {
    const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: count - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    go(next);
  };

  const position = `${current + 1} de ${count}`;
  return (
    <section
      aria-roledescription="carrossel"
      aria-label="Mídias do carrossel"
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="relative focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
    >
      <MediaFrame ratio={ratio}>
        <MediaView item={media[current]} label={`Mídia ${position}`} />
        <span className="absolute top-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-xs font-medium text-white">
          {current + 1}/{count}
        </span>
        <button
          type="button"
          aria-label="Mídia anterior"
          disabled={current === 0}
          onClick={() => go(current - 1)}
          className="absolute top-1/2 left-2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-black shadow disabled:hidden"
        >
          <ChevronLeft className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Próxima mídia"
          disabled={current === count - 1}
          onClick={() => go(current + 1)}
          className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-black shadow disabled:hidden"
        >
          <ChevronRight className="size-4" aria-hidden />
        </button>
      </MediaFrame>
      <div aria-hidden className="flex justify-center gap-1 py-2">
        {media.map((item, i) => (
          <span
            key={item.id}
            className={cn('size-1.5 rounded-full', i === current ? 'bg-primary' : 'bg-muted-foreground/40')}
          />
        ))}
      </div>
      <p aria-live="polite" className="sr-only">
        Mídia {position}
      </p>
    </section>
  );
}

/**
 * Legenda cortada onde a rede mostra "mais" (`truncation.ts`). O botão "mais" abre o texto todo;
 * mudar a legenda fecha de novo.
 */
export function FoldedCaption({
  platform,
  text,
  prefix,
  className,
  moreClassName,
}: {
  platform: SocialPlatform;
  text: string;
  prefix?: ReactNode;
  className?: string;
  moreClassName?: string;
}) {
  const [openFor, setOpenFor] = useState<string | null>(null);
  if (!text && !prefix) return null;
  const { visible, truncated } = foldCaption(platform, text);
  const open = openFor === text;
  return (
    <p data-testid="preview-caption" className={cn('break-words whitespace-pre-wrap', className)}>
      {prefix}
      {open || !truncated ? text : visible}
      {truncated && !open && (
        <>
          {'… '}
          <button
            type="button"
            onClick={() => setOpenFor(text)}
            className={cn('font-medium text-muted-foreground hover:underline', moreClassName)}
          >
            mais
          </button>
        </>
      )}
    </p>
  );
}
