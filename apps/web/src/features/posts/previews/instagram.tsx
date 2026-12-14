import { Bookmark, Heart, MessageCircle, Send } from 'lucide-react';
import { previewRatio } from './truncation';
import {
  FORMAT_LABEL,
  FoldedCaption,
  MediaCarousel,
  MediaFrame,
  MediaView,
  PreviewAvatar,
  handleOf,
} from './parts';
import type { InstagramPreviewProps } from './types';

/** Feed (foto e carrossel entre 4:5 e 1,91:1 pela primeira mídia) e Reel 9:16 (CMP-05.2). */
export function InstagramPreview({ format, caption, account, media }: InstagramPreviewProps) {
  const ratio = previewRatio('INSTAGRAM', format, media) ?? 1;
  const handle = handleOf(account);
  return (
    <article
      aria-label={`Prévia no Instagram: ${account.name}`}
      className="mx-auto w-full max-w-[360px] overflow-hidden rounded-xl border bg-card text-sm text-card-foreground"
    >
      <header className="flex items-center gap-2 p-3">
        <PreviewAvatar account={account} />
        <span className="min-w-0 truncate font-semibold">{handle}</span>
        <span className="ml-auto text-xs text-muted-foreground">{FORMAT_LABEL[format]}</span>
      </header>

      {format === 'CAROUSEL' && media.length > 1 ? (
        <MediaCarousel media={media} ratio={ratio} />
      ) : (
        <MediaFrame ratio={ratio}>
          <MediaView item={media[0]} label={format === 'REEL' ? 'Vídeo do Reel' : 'Foto do post'} />
        </MediaFrame>
      )}

      <div aria-hidden className="flex items-center gap-3 px-3 pt-2">
        <Heart className="size-5" />
        <MessageCircle className="size-5" />
        <Send className="size-5" />
        <Bookmark className="ml-auto size-5" />
      </div>
      <FoldedCaption
        platform="INSTAGRAM"
        text={caption}
        prefix={<strong className="mr-1 font-semibold">{handle}</strong>}
        className="px-3 pt-1 pb-3"
      />
    </article>
  );
}
