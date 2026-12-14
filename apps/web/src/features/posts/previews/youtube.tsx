import type { YouTubeOptionsInput } from '@crmsociais/shared';
import { RATIO, previewRatio } from './truncation';
import { FoldedCaption, MediaFrame, MediaView, PreviewAvatar } from './parts';
import type { YouTubePreviewProps } from './types';

const PRIVACY_LABEL: Record<NonNullable<YouTubeOptionsInput['privacy']>, string> = {
  PUBLIC: 'Público',
  UNLISTED: 'Não listado',
  PRIVATE: 'Privado',
};

/** 16:9, ou 9:16 (Shorts) com vídeo vertical; título, canal e descrição cortada (CMP-05.2). */
export function YouTubePreview({ format, caption, account, media, options }: YouTubePreviewProps) {
  const ratio = previewRatio('YOUTUBE', format, media) ?? RATIO.WIDE;
  const isShort = ratio < 1;
  const title = options?.title?.trim();
  return (
    <article
      aria-label={`Prévia no YouTube: ${account.name}`}
      className={
        isShort
          ? 'mx-auto w-full max-w-[300px] text-sm text-card-foreground'
          : 'mx-auto w-full max-w-[560px] text-sm text-card-foreground'
      }
    >
      <MediaFrame ratio={ratio} className="rounded-xl">
        <MediaView item={media[0]} label={isShort ? 'Vídeo do Shorts' : 'Vídeo do YouTube'} />
        {isShort && (
          <span className="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">
            Shorts
          </span>
        )}
      </MediaFrame>
      <div className="flex gap-3 pt-3">
        <PreviewAvatar account={account} className="size-9" />
        <div className="min-w-0 flex-1">
          <p className={title ? 'font-semibold' : 'font-semibold text-muted-foreground italic'}>
            {title || 'Sem título'}
          </p>
          <p className="text-xs text-muted-foreground">
            {account.name}
            {options?.privacy && ` · ${PRIVACY_LABEL[options.privacy]}`}
          </p>
          <div className="mt-2 rounded-lg bg-muted/60 p-2">
            <FoldedCaption platform="YOUTUBE" text={caption} className="text-xs" />
          </div>
        </div>
      </div>
    </article>
  );
}
