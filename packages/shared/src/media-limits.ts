import type { AssetKind } from './enums.js';

/** 1 MB = 1024 × 1024 bytes. */
export const MB = 1024 * 1024;

/**
 * Tipos e tamanhos aceitos na biblioteca de mídia (FND-09.2). O MIME precisa vir exatamente
 * como na lista (minúsculas, sem parâmetros): ele é assinado na URL pré-assinada e o storage
 * recusa um envio com Content-Type diferente.
 */
export const MEDIA_RULES = Object.freeze({
  IMAGE: Object.freeze({ mimes: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: 30 * MB }),
  VIDEO: Object.freeze({ mimes: ['video/mp4', 'video/quicktime'], maxBytes: 1024 * MB }),
  DOCUMENT: Object.freeze({ mimes: ['application/pdf'], maxBytes: 100 * MB }),
} as const satisfies Record<AssetKind, { mimes: readonly string[]; maxBytes: number }>);

export function classifyMime(mime: string): AssetKind | null {
  for (const [kind, rule] of Object.entries(MEDIA_RULES) as [AssetKind, { mimes: readonly string[] }][]) {
    if (rule.mimes.includes(mime)) return kind;
  }
  return null;
}

export type UploadCheck =
  | { ok: true; kind: AssetKind }
  | { ok: false; code: 'MEDIA_TYPE_NOT_ALLOWED' | 'MEDIA_TOO_LARGE' | 'VALIDATION_ERROR' };

/** Mesma regra no web (antes de pedir a URL) e na API (sempre). */
export function checkUpload(input: { mime: string; sizeBytes: number }): UploadCheck {
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0)
    return { ok: false, code: 'VALIDATION_ERROR' };
  const kind = classifyMime(input.mime);
  if (kind === null) return { ok: false, code: 'MEDIA_TYPE_NOT_ALLOWED' };
  if (input.sizeBytes > MEDIA_RULES[kind].maxBytes) return { ok: false, code: 'MEDIA_TOO_LARGE' };
  return { ok: true, kind };
}
