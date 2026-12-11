import { describe, expect, it } from 'vitest';
import { MB } from './media-limits.js';
import {
  countHashtags,
  countMentions,
  countText,
  dailyLimitIssue,
  type MediaForValidation,
  POST_RULES,
  POST_RULES_VERSION,
  type TargetForValidation,
  validateTarget,
} from './post-rules.js';

const jpeg = (extra: Partial<MediaForValidation> = {}): MediaForValidation => ({
  kind: 'IMAGE',
  mime: 'image/jpeg',
  sizeBytes: 2 * MB,
  width: 1080,
  height: 1350,
  durationMs: null,
  ...extra,
});
const png = (extra: Partial<MediaForValidation> = {}) => jpeg({ mime: 'image/png', ...extra });
const mp4 = (extra: Partial<MediaForValidation> = {}): MediaForValidation => ({
  kind: 'VIDEO',
  mime: 'video/mp4',
  sizeBytes: 50 * MB,
  width: 1080,
  height: 1920,
  durationMs: 30_000,
  ...extra,
});

const YT_OPTIONS = { title: 'Consulta', privacy: 'PRIVATE', madeForKids: false };
const TT_OPTIONS = { privacy: 'SELF_ONLY' };

function check(input: Partial<TargetForValidation> & Pick<TargetForValidation, 'platform' | 'format'>) {
  return validateTarget({ caption: '', media: [], options: {}, ...input });
}
const codes = (input: Parameters<typeof check>[0]) =>
  check(input).map((issue) => `${issue.code}@${issue.field}`);

describe('[AGE-02.3] configuração versionada e compartilhada', () => {
  it('[AGE-02.3] tem versão e não muda em tempo de execução', () => {
    expect(POST_RULES_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Object.isFrozen(POST_RULES.INSTAGRAM.PHOTO)).toBe(true);
    expect(Object.isFrozen(POST_RULES.INSTAGRAM.PHOTO!.caption)).toBe(true);
  });
});

describe('[AGE-02.1] contagem de texto', () => {
  it('[AGE-02.1] codepoints, utf16 e utf8bytes contam diferente', () => {
    const text = 'é😀';
    expect(countText(text, 'codepoints')).toBe(2);
    expect(countText(text, 'utf16')).toBe(3);
    expect(countText(text, 'utf8bytes')).toBe(6);
  });

  it('[AGE-02.1] hashtags e menções', () => {
    expect(countHashtags('#saúde #bem_estar texto#não &#39; #')).toBe(2);
    expect(countMentions('@dra.ana e @clinica_x; email a@b.com')).toBe(2);
  });
});

describe('[AGE-02.1] Instagram', () => {
  it('[AGE-02.1] legenda no limite de 2.200 passa; acima, CAPTION_TOO_LONG (codepoints)', () => {
    const media = [jpeg()];
    expect(check({ platform: 'INSTAGRAM', format: 'PHOTO', media, caption: '😀'.repeat(2200) })).toEqual([]);
    expect(codes({ platform: 'INSTAGRAM', format: 'PHOTO', media, caption: 'a'.repeat(2201) })).toEqual([
      'CAPTION_TOO_LONG@caption',
    ]);
  });

  it('[AGE-02.1] mais de 30 hashtags e mais de 20 menções', () => {
    const media = [jpeg()];
    const tags = (n: number) => Array.from({ length: n }, (_, i) => `#t${i}`).join(' ');
    const mentions = (n: number) => Array.from({ length: n }, (_, i) => `@u${i}`).join(' ');
    expect(check({ platform: 'INSTAGRAM', format: 'PHOTO', media, caption: tags(30) })).toEqual([]);
    expect(codes({ platform: 'INSTAGRAM', format: 'PHOTO', media, caption: tags(31) })).toEqual([
      'TOO_MANY_HASHTAGS@caption',
    ]);
    expect(check({ platform: 'INSTAGRAM', format: 'PHOTO', media, caption: mentions(20) })).toEqual([]);
    expect(codes({ platform: 'INSTAGRAM', format: 'PHOTO', media, caption: mentions(21) })).toEqual([
      'TOO_MANY_MENTIONS@caption',
    ]);
  });

  it('[AGE-02.1] foto: só JPEG, até 8 MB, uma mídia', () => {
    expect(codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [png()] })).toEqual([
      'MEDIA_TYPE@media[0]',
    ]);
    expect(
      codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [jpeg({ sizeBytes: 8 * MB + 1 })] }),
    ).toEqual(['MEDIA_TOO_LARGE@media[0]']);
    expect(codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [] })).toEqual(['MEDIA_COUNT@media']);
    expect(codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [jpeg(), jpeg()] })).toEqual([
      'MEDIA_COUNT@media',
    ]);
  });

  it('[AGE-02.1] foto: proporção entre 4:5 e 1,91:1', () => {
    const ok = [
      jpeg({ width: 1080, height: 1350 }),
      jpeg({ width: 1080, height: 566 }),
      jpeg({ width: 1, height: 1 }),
    ];
    for (const media of ok)
      expect(check({ platform: 'INSTAGRAM', format: 'PHOTO', media: [media] })).toEqual([]);
    expect(
      codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [jpeg({ width: 1080, height: 1920 })] }),
    ).toEqual(['MEDIA_ASPECT@media[0]']);
    expect(
      codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [jpeg({ width: 2000, height: 1000 })] }),
    ).toEqual(['MEDIA_ASPECT@media[0]']);
  });

  it('[AGE-02.1] carrossel: 2 a 10 itens, vídeo até 60 s, proporção só da primeira', () => {
    expect(codes({ platform: 'INSTAGRAM', format: 'CAROUSEL', media: [jpeg()] })).toEqual([
      'MEDIA_COUNT@media',
    ]);
    expect(codes({ platform: 'INSTAGRAM', format: 'CAROUSEL', media: Array(11).fill(jpeg()) })).toEqual([
      'MEDIA_COUNT@media',
    ]);
    expect(
      check({ platform: 'INSTAGRAM', format: 'CAROUSEL', media: [jpeg(), mp4({ durationMs: 60_000 })] }),
    ).toEqual([]);
    expect(
      codes({ platform: 'INSTAGRAM', format: 'CAROUSEL', media: [jpeg(), mp4({ durationMs: 61_000 })] }),
    ).toEqual(['MEDIA_DURATION@media[1]']);
    expect(
      codes({
        platform: 'INSTAGRAM',
        format: 'CAROUSEL',
        media: [jpeg({ width: 1080, height: 1920 }), jpeg()],
      }),
    ).toEqual(['MEDIA_ASPECT@media[0]']);
  });

  it('[AGE-02.1] reel: vídeo de 3 s a 15 min, até 300 MB', () => {
    expect(check({ platform: 'INSTAGRAM', format: 'REEL', media: [mp4()] })).toEqual([]);
    expect(codes({ platform: 'INSTAGRAM', format: 'REEL', media: [mp4({ durationMs: 2_999 })] })).toEqual([
      'MEDIA_DURATION@media[0]',
    ]);
    expect(
      codes({ platform: 'INSTAGRAM', format: 'REEL', media: [mp4({ durationMs: 15 * 60_000 + 1 })] }),
    ).toEqual(['MEDIA_DURATION@media[0]']);
    expect(
      codes({ platform: 'INSTAGRAM', format: 'REEL', media: [mp4({ sizeBytes: 300 * MB + 1 })] }),
    ).toEqual(['MEDIA_TOO_LARGE@media[0]']);
    expect(codes({ platform: 'INSTAGRAM', format: 'REEL', media: [jpeg()] })).toEqual([
      'MEDIA_TYPE@media[0]',
    ]);
  });

  it('[AGE-02.1] medida nula é pulada (a recusa da rede vira MEDIA_REJECTED)', () => {
    const unmeasured = { width: null, height: null, durationMs: null };
    expect(check({ platform: 'INSTAGRAM', format: 'PHOTO', media: [jpeg(unmeasured)] })).toEqual([]);
    expect(check({ platform: 'INSTAGRAM', format: 'REEL', media: [mp4(unmeasured)] })).toEqual([]);
  });

  it('[AGE-02.1] Instagram não aceita opções de outra rede', () => {
    expect(
      codes({ platform: 'INSTAGRAM', format: 'PHOTO', media: [jpeg()], options: { link: 'https://a.com' } }),
    ).toEqual(['FIELD_INVALID@options']);
  });
});

describe('[AGE-02.1] Facebook', () => {
  it('[AGE-02.1] texto: obrigatório e até 63.206 caracteres', () => {
    expect(codes({ platform: 'FACEBOOK', format: 'TEXT', caption: '   ' })).toEqual([
      'CAPTION_REQUIRED@caption',
    ]);
    expect(check({ platform: 'FACEBOOK', format: 'TEXT', caption: 'a'.repeat(63_206) })).toEqual([]);
    expect(codes({ platform: 'FACEBOOK', format: 'TEXT', caption: 'a'.repeat(63_207) })).toEqual([
      'CAPTION_TOO_LONG@caption',
    ]);
    expect(codes({ platform: 'FACEBOOK', format: 'TEXT', caption: 'oi', media: [jpeg()] })).toEqual([
      'MEDIA_COUNT@media',
    ]);
  });

  it('[AGE-02.1] link: URL https obrigatória', () => {
    expect(codes({ platform: 'FACEBOOK', format: 'LINK' })).toEqual(['FIELD_REQUIRED@options.link']);
    expect(codes({ platform: 'FACEBOOK', format: 'LINK', options: { link: 'http://a.com' } })).toEqual([
      'FIELD_INVALID@options.link',
    ]);
    expect(check({ platform: 'FACEBOOK', format: 'LINK', options: { link: 'https://a.com' } })).toEqual([]);
  });

  it('[AGE-02.1] foto: 1 a 10 imagens JPEG ou PNG até 4 MB', () => {
    expect(
      check({ platform: 'FACEBOOK', format: 'PHOTO', media: [jpeg(), png({ width: 1080, height: 1920 })] }),
    ).toEqual([]);
    expect(codes({ platform: 'FACEBOOK', format: 'PHOTO', media: [jpeg({ mime: 'image/webp' })] })).toEqual([
      'MEDIA_TYPE@media[0]',
    ]);
    expect(codes({ platform: 'FACEBOOK', format: 'PHOTO', media: [png({ sizeBytes: 4 * MB + 1 })] })).toEqual(
      ['MEDIA_TOO_LARGE@media[0]'],
    );
    expect(codes({ platform: 'FACEBOOK', format: 'PHOTO', media: Array(11).fill(jpeg()) })).toEqual([
      'MEDIA_COUNT@media',
    ]);
  });

  it('[AGE-02.1] vídeo: até 1 GB e 240 min', () => {
    expect(
      check({ platform: 'FACEBOOK', format: 'VIDEO', media: [mp4({ mime: 'video/quicktime' })] }),
    ).toEqual([]);
    expect(
      codes({ platform: 'FACEBOOK', format: 'VIDEO', media: [mp4({ durationMs: 240 * 60_000 + 1 })] }),
    ).toEqual(['MEDIA_DURATION@media[0]']);
    expect(
      codes({ platform: 'FACEBOOK', format: 'VIDEO', media: [mp4({ sizeBytes: 1024 * MB + 1 })] }),
    ).toEqual(['MEDIA_TOO_LARGE@media[0]']);
  });
});

describe('[AGE-02.1] TikTok', () => {
  it('[AGE-02.1] privacidade obrigatória e entre as opções da conta', () => {
    expect(codes({ platform: 'TIKTOK', format: 'VIDEO', media: [mp4()] })).toEqual([
      'FIELD_REQUIRED@options.privacy',
    ]);
    expect(check({ platform: 'TIKTOK', format: 'VIDEO', media: [mp4()], options: TT_OPTIONS })).toEqual([]);
    expect(
      codes({
        platform: 'TIKTOK',
        format: 'VIDEO',
        media: [mp4()],
        options: { privacy: 'PUBLIC_TO_EVERYONE' },
        account: { privacyOptions: ['SELF_ONLY'] },
      }),
    ).toEqual(['FIELD_INVALID@options.privacy']);
  });

  it('[AGE-02.1] legenda até 2.200 unidades UTF-16', () => {
    const base = { platform: 'TIKTOK', format: 'VIDEO', media: [mp4()], options: TT_OPTIONS } as const;
    expect(check({ ...base, caption: 'a'.repeat(2200) })).toEqual([]);
    // 1.101 emojis = 2.202 unidades UTF-16, mas só 1.101 codepoints.
    expect(codes({ ...base, caption: '😀'.repeat(1101) })).toEqual(['CAPTION_TOO_LONG@caption']);
  });

  it('[AGE-02.1] vídeo de pelo menos 3 s e até o máximo da conta', () => {
    const base = { platform: 'TIKTOK', format: 'VIDEO', options: TT_OPTIONS } as const;
    expect(codes({ ...base, media: [mp4({ durationMs: 2_000 })] })).toEqual(['MEDIA_DURATION@media[0]']);
    expect(check({ ...base, media: [mp4({ durationMs: 600_000 })] })).toEqual([]);
    expect(
      codes({ ...base, media: [mp4({ durationMs: 61_000 })], account: { maxVideoDurationSec: 60 } }),
    ).toEqual(['MEDIA_DURATION@media[0]']);
  });

  it('[AGE-02.1] foto no TikTok: FORMAT_NOT_SUPPORTED', () => {
    expect(codes({ platform: 'TIKTOK', format: 'PHOTO', media: [jpeg()] })).toEqual([
      'FORMAT_NOT_SUPPORTED@format',
    ]);
  });
});

describe('[AGE-02.1] YouTube', () => {
  it('[AGE-02.1] título, privacidade e "feito para crianças" obrigatórios', () => {
    expect(codes({ platform: 'YOUTUBE', format: 'VIDEO', media: [mp4()] })).toEqual([
      'FIELD_REQUIRED@options.title',
      'FIELD_REQUIRED@options.privacy',
      'FIELD_REQUIRED@options.madeForKids',
    ]);
    expect(check({ platform: 'YOUTUBE', format: 'VIDEO', media: [mp4()], options: YT_OPTIONS })).toEqual([]);
  });

  it('[AGE-02.1] título sem < e >, até 100 caracteres', () => {
    const base = { platform: 'YOUTUBE', format: 'VIDEO', media: [mp4()] } as const;
    expect(codes({ ...base, options: { ...YT_OPTIONS, title: 'a <b>' } })).toEqual([
      'FIELD_INVALID@options.title',
    ]);
    expect(codes({ ...base, options: { ...YT_OPTIONS, title: 'a'.repeat(101) } })).toEqual([
      'FIELD_INVALID@options.title',
    ]);
  });

  it('[AGE-02.1] descrição até 5.000 bytes UTF-8', () => {
    const base = { platform: 'YOUTUBE', format: 'VIDEO', media: [mp4()], options: YT_OPTIONS } as const;
    expect(check({ ...base, caption: 'a'.repeat(5000) })).toEqual([]);
    // 2.501 "é" = 5.002 bytes.
    expect(codes({ ...base, caption: 'é'.repeat(2501) })).toEqual(['CAPTION_TOO_LONG@caption']);
  });

  it('[AGE-02.1] descrição sem < e >', () => {
    const base = { platform: 'YOUTUBE', format: 'VIDEO', media: [mp4()], options: YT_OPTIONS } as const;
    expect(codes({ ...base, caption: 'antes <depois>' })).toEqual(['FIELD_INVALID@caption']);
  });

  it('[AGE-02.1] tags somam até 500 caracteres, com aspas nas que têm espaço e as vírgulas', () => {
    const base = { platform: 'YOUTUBE', format: 'VIDEO', media: [mp4()] } as const;
    // 5 × 99 + 4 vírgulas = 499.
    const fits = Array.from({ length: 5 }, () => 'a'.repeat(99));
    expect(check({ ...base, options: { ...YT_OPTIONS, tags: fits } })).toEqual([]);
    // Uma com espaço ganha 2 aspas: 501.
    const quoted = [...fits.slice(0, 4), `${'a'.repeat(49)} ${'a'.repeat(49)}`];
    expect(codes({ ...base, options: { ...YT_OPTIONS, tags: quoted } })).toEqual([
      'FIELD_INVALID@options.tags',
    ]);
  });
});

describe('[AGE-02.1] formatos fora da tabela', () => {
  it('[AGE-02.1] formato sem regra responde só FORMAT_NOT_SUPPORTED', () => {
    expect(codes({ platform: 'INSTAGRAM', format: 'TEXT', caption: 'oi' })).toEqual([
      'FORMAT_NOT_SUPPORTED@format',
    ]);
    expect(codes({ platform: 'YOUTUBE', format: 'REEL', media: [mp4()] })).toEqual([
      'FORMAT_NOT_SUPPORTED@format',
    ]);
  });

  it('[AGE-02.2] toda mensagem está em pt-BR e traz o nome da rede', () => {
    const issues = check({
      platform: 'INSTAGRAM',
      format: 'PHOTO',
      media: [png()],
      caption: 'a'.repeat(2201),
    });
    expect(issues.map((issue) => issue.message)).toEqual([
      'A legenda tem 2.201 caracteres; o Instagram aceita até 2.200',
      'Este formato do Instagram aceita só JPEG',
    ]);
    expect(dailyLimitIssue('INSTAGRAM', 100)).toMatchObject({ code: 'DAILY_LIMIT', field: 'schedule' });
  });
});
