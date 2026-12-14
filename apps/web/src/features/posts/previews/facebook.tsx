import { Globe, Link2, MessageCircle, Share2, ThumbsUp } from 'lucide-react';
import { previewRatio } from './truncation';
import { FORMAT_LABEL, FoldedCaption, MediaFrame, MediaView, PreviewAvatar } from './parts';
import type { FacebookPreviewProps, PreviewMedia } from './types';

function hostOf(link: string | undefined): string | null {
  if (!link) return null;
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Várias fotos: grade de até 4, a última com "+N". */
function PhotoGrid({ media }: { media: readonly PreviewMedia[] }) {
  const shown = media.slice(0, 4);
  const rest = media.length - shown.length;
  return (
    <div className="grid grid-cols-2 gap-0.5">
      {shown.map((item, i) => (
        <MediaFrame key={item.id} ratio={1}>
          <MediaView item={item} label={`Foto ${i + 1} de ${media.length}`} />
          {rest > 0 && i === shown.length - 1 && (
            <span className="absolute inset-0 grid place-items-center bg-black/60 text-lg font-semibold text-white">
              +{rest}
            </span>
          )}
        </MediaFrame>
      ))}
    </div>
  );
}

/** Texto, link, foto e vídeo; legenda acima da mídia, cortada em ~480 caracteres (CMP-05.2). */
export function FacebookPreview({ format, caption, account, media, options }: FacebookPreviewProps) {
  const ratio = previewRatio('FACEBOOK', format, media);
  const host = hostOf(options?.link);
  return (
    <article
      aria-label={`Prévia no Facebook: ${account.name}`}
      className="mx-auto w-full max-w-[500px] overflow-hidden rounded-xl border bg-card text-sm text-card-foreground"
    >
      <header className="flex items-center gap-2 p-3">
        <PreviewAvatar account={account} className="size-10" />
        <div className="min-w-0">
          <p className="truncate font-semibold">{account.name}</p>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            Agora · <Globe className="size-3" aria-hidden />
            <span className="sr-only">Público</span>
          </p>
        </div>
        <span className="ml-auto text-xs text-muted-foreground">{FORMAT_LABEL[format]}</span>
      </header>

      <FoldedCaption platform="FACEBOOK" text={caption} className="px-3 pb-3" />

      {format === 'LINK' && ratio !== null && (
        <div className="border-t bg-muted/40">
          <MediaFrame ratio={ratio}>
            <span className="absolute inset-0 grid place-items-center text-muted-foreground">
              <Link2 className="size-6" aria-hidden />
            </span>
          </MediaFrame>
          <p className="truncate px-3 py-2 text-xs text-muted-foreground uppercase">
            {host ?? 'Informe o link na aba do Facebook'}
          </p>
        </div>
      )}
      {format === 'PHOTO' && media.length > 1 && <PhotoGrid media={media} />}
      {(format === 'PHOTO' || format === 'VIDEO') && media.length <= 1 && ratio !== null && (
        <MediaFrame ratio={ratio}>
          <MediaView item={media[0]} label={format === 'VIDEO' ? 'Vídeo do post' : 'Foto do post'} />
        </MediaFrame>
      )}

      <div aria-hidden className="flex justify-around border-t px-3 py-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <ThumbsUp className="size-4" /> Curtir
        </span>
        <span className="flex items-center gap-1">
          <MessageCircle className="size-4" /> Comentar
        </span>
        <span className="flex items-center gap-1">
          <Share2 className="size-4" /> Compartilhar
        </span>
      </div>
    </article>
  );
}
