import type { PostFormat, SocialPlatform } from '@crmsociais/shared';
import type { PreviewMedia } from './types';

/**
 * Onde cada rede corta a legenda e mostra "mais" no feed, em caracteres (code points). São
 * aproximações (design da spec 03, Front 8.4): as redes cortam também por linhas e pela largura.
 * No YouTube o corte vale para a descrição; o título aparece inteiro.
 */
export const CAPTION_FOLD: Readonly<Record<SocialPlatform, number>> = Object.freeze({
  INSTAGRAM: 125,
  FACEBOOK: 480,
  TIKTOK: 100,
  YOUTUBE: 100,
});

export interface FoldedText {
  /** Texto visível antes do "mais" (o texto inteiro quando cabe). */
  visible: string;
  truncated: boolean;
}

/** Corta `text` em `limit` code points (emoji conta como um), sem espaço sobrando no fim. */
export function foldText(text: string, limit: number): FoldedText {
  const chars = Array.from(text);
  if (chars.length <= limit) return { visible: text, truncated: false };
  return { visible: chars.slice(0, limit).join('').trimEnd(), truncated: true };
}

export const foldCaption = (platform: SocialPlatform, text: string) => foldText(text, CAPTION_FOLD[platform]);

/** Proporções (largura / altura) usadas pelas prévias. */
export const RATIO = Object.freeze({
  VERTICAL: 9 / 16,
  WIDE: 16 / 9,
  SQUARE: 1,
  FEED_MIN: 4 / 5,
  FEED_MAX: 1.91,
  LINK: 1.91,
});

const naturalRatio = (item: PreviewMedia | undefined) =>
  item?.width && item.height ? item.width / item.height : null;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Proporção do quadro da mídia na prévia (CMP-05.2): feed do Instagram entre 4:5 e 1,91:1 pela
 * primeira mídia, Reel e TikTok 9:16, YouTube 16:9 ou 9:16 com vídeo vertical, link do Facebook
 * 1,91:1. `null` quando o formato não tem mídia (texto do Facebook).
 */
export function previewRatio(
  platform: SocialPlatform,
  format: PostFormat,
  media: readonly PreviewMedia[],
): number | null {
  const first = naturalRatio(media[0]);
  switch (platform) {
    case 'INSTAGRAM':
      return format === 'REEL'
        ? RATIO.VERTICAL
        : clamp(first ?? RATIO.SQUARE, RATIO.FEED_MIN, RATIO.FEED_MAX);
    case 'FACEBOOK':
      if (format === 'TEXT') return null;
      if (format === 'LINK') return RATIO.LINK;
      if (format === 'VIDEO') return clamp(first ?? RATIO.WIDE, RATIO.VERTICAL, RATIO.WIDE);
      return clamp(first ?? RATIO.SQUARE, RATIO.FEED_MIN, RATIO.FEED_MAX);
    case 'TIKTOK':
      return RATIO.VERTICAL;
    case 'YOUTUBE':
      return first !== null && first < 1 ? RATIO.VERTICAL : RATIO.WIDE;
  }
}
