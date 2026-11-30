import { describe, expect, it } from 'vitest';
import { checkUpload, classifyMime, MB, MEDIA_RULES } from './media-limits.js';

describe('[FND-09.2] tipos e tamanhos de mídia', () => {
  it('[FND-09.2] limites por tipo: imagem 30 MB, vídeo 1 GB, PDF 100 MB', () => {
    expect(MEDIA_RULES.IMAGE.maxBytes).toBe(30 * MB);
    expect(MEDIA_RULES.VIDEO.maxBytes).toBe(1024 * MB);
    expect(MEDIA_RULES.DOCUMENT.maxBytes).toBe(100 * MB);
  });

  it.each([
    ['image/jpeg', 'IMAGE'],
    ['image/png', 'IMAGE'],
    ['image/webp', 'IMAGE'],
    ['video/mp4', 'VIDEO'],
    ['video/quicktime', 'VIDEO'],
    ['application/pdf', 'DOCUMENT'],
  ])('[FND-09.2] %s é classificado como %s', (mime, kind) => {
    expect(classifyMime(mime)).toBe(kind);
  });

  it.each([
    'image/gif',
    'image/svg+xml',
    'text/html',
    'application/x-msdownload',
    'video/mp4; codecs=avc1',
    '',
    'IMAGE/JPEG ',
  ])('[FND-09.2] %j não é aceito', (mime) => {
    expect(classifyMime(mime)).toBeNull();
  });

  it('[FND-09.2] tipo fora da lista → MEDIA_TYPE_NOT_ALLOWED', () => {
    expect(checkUpload({ mime: 'image/svg+xml', sizeBytes: 10 })).toEqual({
      ok: false,
      code: 'MEDIA_TYPE_NOT_ALLOWED',
    });
  });

  it('[FND-09.2] acima do máximo do tipo → MEDIA_TOO_LARGE; no limite exato passa', () => {
    expect(checkUpload({ mime: 'image/png', sizeBytes: 30 * MB + 1 })).toEqual({
      ok: false,
      code: 'MEDIA_TOO_LARGE',
    });
    expect(checkUpload({ mime: 'image/png', sizeBytes: 30 * MB })).toEqual({ ok: true, kind: 'IMAGE' });
    expect(checkUpload({ mime: 'video/mp4', sizeBytes: 1024 * MB })).toEqual({ ok: true, kind: 'VIDEO' });
  });

  it('[FND-09.2] tamanho zero, negativo ou fracionado é entrada inválida (VALIDATION_ERROR)', () => {
    for (const sizeBytes of [0, -1, 1.5, Number.NaN]) {
      expect(checkUpload({ mime: 'image/png', sizeBytes })).toEqual({ ok: false, code: 'VALIDATION_ERROR' });
    }
  });
});
