import { Bookmark, Heart, MessageCircle, Music2, Share2 } from 'lucide-react';
import { previewRatio } from './truncation';
import { FoldedCaption, MediaFrame, MediaView, PreviewAvatar, handleOf } from './parts';
import type { TikTokPreviewProps } from './types';

/** Vídeo 9:16 com a conta e a legenda sobrepostas, cortada em ~100 caracteres (CMP-05.2). */
export function TikTokPreview({ format, caption, account, media }: TikTokPreviewProps) {
  const ratio = previewRatio('TIKTOK', format, media) ?? 9 / 16;
  return (
    <article
      aria-label={`Prévia no TikTok: ${account.name}`}
      className="mx-auto w-full max-w-[300px] overflow-hidden rounded-xl border bg-black text-sm"
    >
      <MediaFrame ratio={ratio} className="bg-neutral-900">
        <MediaView item={media[0]} label="Vídeo do TikTok" />
        <div aria-hidden className="absolute right-2 bottom-24 flex flex-col items-center gap-4 text-white">
          <PreviewAvatar account={account} className="size-9 border-white" />
          <Heart className="size-6" />
          <MessageCircle className="size-6" />
          <Bookmark className="size-6" />
          <Share2 className="size-6" />
        </div>
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/70 to-transparent p-3 pr-14 pt-10 text-white">
          <p className="truncate font-semibold">@{handleOf(account)}</p>
          <FoldedCaption
            platform="TIKTOK"
            text={caption}
            className="mt-1 text-[13px] leading-snug"
            moreClassName="text-white"
          />
          <p aria-hidden className="mt-2 flex items-center gap-1 text-xs">
            <Music2 className="size-3" /> som original
          </p>
        </div>
      </MediaFrame>
    </article>
  );
}
