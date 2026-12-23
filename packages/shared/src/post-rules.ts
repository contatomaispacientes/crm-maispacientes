/**
 * Regras de cada rede e formato (design da spec 02, "Regras por rede"; AGE-02.1, AGE-02.3).
 * A mesma configuração e a mesma função de validação rodam no servidor e no front.
 */
import { collaboratorIssues } from './collab.js';
import type { AssetKind } from './enums.js';
import { MB, MEDIA_RULES } from './media-limits.js';
import type { PostFormat, PostIssue, PostIssueCode } from './posts.js';
import { POST_OPTIONS_SCHEMAS } from './schemas/posts.js';
import { PLATFORM_LABELS, type SocialPlatform } from './social.js';

/** Data da última conferência das regras na documentação oficial de cada rede. */
export const POST_RULES_VERSION = '2026-12-14';

/** Como cada rede conta o texto. */
export type TextCount = 'codepoints' | 'utf16' | 'utf8bytes';

export interface MediaItemRule {
  kind: Extract<AssetKind, 'IMAGE' | 'VIDEO'>;
  mimes: readonly string[];
  maxBytes: number;
  minDurationMs?: number;
  maxDurationMs?: number;
}

export interface FormatRule {
  caption: {
    max: number;
    count: TextCount;
    required: boolean;
    maxHashtags?: number;
    maxMentions?: number;
  };
  media: {
    min: number;
    max: number;
    /** Cada item precisa casar com uma das regras (pelo tipo e MIME). */
    items: readonly MediaItemRule[];
    /** Largura / altura aceita. `firstOnly`: a rede recorta as demais pela primeira. */
    aspect?: { min: number; max: number; firstOnly: boolean };
  };
  /** Publicações pela API por conta em 24 h móveis; o servidor soma (Regra 3). */
  dailyLimit?: number;
}

export type PostRules = Readonly<Record<SocialPlatform, Readonly<Partial<Record<PostFormat, FormatRule>>>>>;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const JPEG = ['image/jpeg'] as const;
const VIDEO_MIMES = MEDIA_RULES.VIDEO.mimes;
const LIBRARY_VIDEO_MAX = MEDIA_RULES.VIDEO.maxBytes;

const IG_CAPTION = {
  max: 2200,
  count: 'codepoints',
  required: false,
  maxHashtags: 30,
  maxMentions: 20,
} as const;
/** `content_publishing_limit` informa 50 (o guia ainda diz 100): vale o menor (conferido em 11/12/2026). */
const IG_DAILY_LIMIT = 50;
const FB_CAPTION_MAX = 63_206;

export const POST_RULES: PostRules = deepFreeze({
  INSTAGRAM: {
    PHOTO: {
      caption: IG_CAPTION,
      media: {
        min: 1,
        max: 1,
        items: [{ kind: 'IMAGE', mimes: JPEG, maxBytes: 8 * MB }],
        aspect: { min: 4 / 5, max: 1.91, firstOnly: false },
      },
      dailyLimit: IG_DAILY_LIMIT,
    },
    CAROUSEL: {
      caption: IG_CAPTION,
      media: {
        min: 2,
        max: 10,
        items: [
          { kind: 'IMAGE', mimes: JPEG, maxBytes: 8 * MB },
          { kind: 'VIDEO', mimes: VIDEO_MIMES, maxBytes: LIBRARY_VIDEO_MAX, maxDurationMs: 60 * SECOND },
        ],
        aspect: { min: 4 / 5, max: 1.91, firstOnly: true },
      },
      dailyLimit: IG_DAILY_LIMIT,
    },
    REEL: {
      caption: IG_CAPTION,
      media: {
        min: 1,
        max: 1,
        items: [
          {
            kind: 'VIDEO',
            mimes: VIDEO_MIMES,
            maxBytes: 300 * MB,
            minDurationMs: 3 * SECOND,
            maxDurationMs: 15 * MINUTE,
          },
        ],
      },
      dailyLimit: IG_DAILY_LIMIT,
    },
  },
  FACEBOOK: {
    TEXT: {
      caption: { max: FB_CAPTION_MAX, count: 'codepoints', required: true },
      media: { min: 0, max: 0, items: [] },
    },
    LINK: {
      caption: { max: FB_CAPTION_MAX, count: 'codepoints', required: false },
      media: { min: 0, max: 0, items: [] },
    },
    PHOTO: {
      caption: { max: FB_CAPTION_MAX, count: 'codepoints', required: false },
      media: {
        min: 1,
        max: 10,
        // A referência de `/photos` limita a 4 MB (conferido em 11/12/2026).
        items: [{ kind: 'IMAGE', mimes: ['image/jpeg', 'image/png'], maxBytes: 4 * MB }],
      },
    },
    VIDEO: {
      caption: { max: FB_CAPTION_MAX, count: 'codepoints', required: false },
      media: {
        min: 1,
        max: 1,
        items: [{ kind: 'VIDEO', mimes: VIDEO_MIMES, maxBytes: 1024 * MB, maxDurationMs: 240 * MINUTE }],
      },
    },
  },
  TIKTOK: {
    // O teto de duração vem da conta (`max_video_post_duration_sec`), lido na preparação.
    VIDEO: {
      caption: { max: 2200, count: 'utf16', required: false },
      media: {
        min: 1,
        max: 1,
        items: [
          { kind: 'VIDEO', mimes: VIDEO_MIMES, maxBytes: LIBRARY_VIDEO_MAX, minDurationMs: 3 * SECOND },
        ],
      },
    },
  },
  YOUTUBE: {
    // Shorts: vertical e ≤ 3 min, sem formato próprio. A legenda vira a descrição.
    VIDEO: {
      caption: { max: 5000, count: 'utf8bytes', required: false },
      media: {
        min: 1,
        max: 1,
        items: [{ kind: 'VIDEO', mimes: VIDEO_MIMES, maxBytes: LIBRARY_VIDEO_MAX }],
      },
    },
  },
});

/** Mídia como o validador a enxerga. Medida `null` (não medida) faz a regra dela ser pulada. */
export interface MediaForValidation {
  kind: AssetKind;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

/** Opções vivas da conta, quando já conhecidas (TikTok: `creator_info`, na preparação). */
export interface AccountConstraints {
  privacyOptions?: readonly string[];
  maxVideoDurationSec?: number;
  /** `@` da conta (`social_accounts.username`): a conta não pode ser colaboradora de si mesma (COL-01.2). */
  username?: string | null;
}

export interface TargetForValidation {
  platform: SocialPlatform;
  format: PostFormat;
  /** Legenda efetiva: `captionOverride ?? caption`. */
  caption: string;
  media: readonly MediaForValidation[];
  options: unknown;
  account?: AccountConstraints;
}

export function countText(text: string, mode: TextCount): number {
  switch (mode) {
    case 'codepoints':
      return [...text].length;
    case 'utf16':
      return text.length;
    case 'utf8bytes':
      return new TextEncoder().encode(text).length;
  }
}

const HASHTAG = /(?:^|[^\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;
const MENTION = /(?:^|[^\p{L}\p{N}_.@])@[A-Za-z0-9_.]+/gu;

export const countHashtags = (text: string) => text.match(HASHTAG)?.length ?? 0;
export const countMentions = (text: string) => text.match(MENTION)?.length ?? 0;

/** 63206 → "63.206". */
const num = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const UNIT_LABEL: Record<TextCount, string> = {
  codepoints: 'caracteres',
  utf16: 'caracteres',
  utf8bytes: 'bytes',
};

function formatDuration(ms: number): string {
  if (ms % MINUTE === 0) return `${ms / MINUTE} min`;
  return `${Math.round(ms / SECOND)} s`;
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * MB ? `${num(bytes / (1024 * MB))} GB` : `${num(Math.round(bytes / MB))} MB`;
}

const FORMAT_LABELS: Record<PostFormat, string> = {
  PHOTO: 'foto',
  CAROUSEL: 'carrossel',
  REEL: 'reel',
  TEXT: 'texto',
  LINK: 'link',
  VIDEO: 'vídeo',
};

/**
 * Valida um destino contra as regras da rede (AGE-02.1). Pura: nenhuma chamada externa.
 * O limite diário (`DAILY_LIMIT`) depende do banco e é somado pelo servidor.
 */
export function validateTarget(input: TargetForValidation, rules: PostRules = POST_RULES): PostIssue[] {
  const network = PLATFORM_LABELS[input.platform];
  const rule = rules[input.platform][input.format];
  if (!rule) {
    return [
      issue(
        'FORMAT_NOT_SUPPORTED',
        'format',
        `O ${network} não aceita ${FORMAT_LABELS[input.format]} por aqui`,
      ),
    ];
  }

  const issues: PostIssue[] = [];
  checkCaption(input.caption, rule, network, issues);
  checkMedia(input, rule, network, issues);
  checkOptions(input, network, issues);
  return issues;
}

function issue(code: PostIssueCode, field: string, message: string): PostIssue {
  return { code, field, message };
}

function checkCaption(caption: string, rule: FormatRule, network: string, issues: PostIssue[]) {
  const { caption: limits } = rule;
  if (limits.required && caption.trim() === '') {
    issues.push(issue('CAPTION_REQUIRED', 'caption', `Escreva o texto do post para o ${network}`));
  }
  const length = countText(caption, limits.count);
  if (length > limits.max) {
    issues.push(
      issue(
        'CAPTION_TOO_LONG',
        'caption',
        `A legenda tem ${num(length)} ${UNIT_LABEL[limits.count]}; o ${network} aceita até ${num(limits.max)}`,
      ),
    );
  }
  if (limits.maxHashtags !== undefined && countHashtags(caption) > limits.maxHashtags) {
    issues.push(
      issue('TOO_MANY_HASHTAGS', 'caption', `O ${network} aceita até ${limits.maxHashtags} hashtags`),
    );
  }
  if (limits.maxMentions !== undefined && countMentions(caption) > limits.maxMentions) {
    issues.push(
      issue('TOO_MANY_MENTIONS', 'caption', `O ${network} aceita até ${limits.maxMentions} menções`),
    );
  }
}

function checkMedia(input: TargetForValidation, rule: FormatRule, network: string, issues: PostIssue[]) {
  const { media: limits } = rule;
  const count = input.media.length;
  if (count < limits.min || count > limits.max) {
    issues.push(issue('MEDIA_COUNT', 'media', mediaCountMessage(limits.min, limits.max, network)));
  }

  input.media.forEach((media, index) => {
    const field = `media[${index}]`;
    const itemRule = limits.items.find(
      (candidate) => candidate.kind === media.kind && candidate.mimes.includes(media.mime),
    );
    if (!itemRule) {
      if (limits.max > 0) {
        issues.push(issue('MEDIA_TYPE', field, mediaTypeMessage(limits.items, network)));
      }
      return;
    }
    if (media.sizeBytes > itemRule.maxBytes) {
      issues.push(
        issue(
          'MEDIA_TOO_LARGE',
          field,
          `O ${network} aceita arquivos de até ${formatBytes(itemRule.maxBytes)}`,
        ),
      );
    }
    const maxDurationMs = maxDurationFor(itemRule, input);
    if (media.durationMs !== null) {
      if (itemRule.minDurationMs !== undefined && media.durationMs < itemRule.minDurationMs) {
        issues.push(
          issue(
            'MEDIA_DURATION',
            field,
            `O vídeo precisa ter pelo menos ${formatDuration(itemRule.minDurationMs)} no ${network}`,
          ),
        );
      }
      if (maxDurationMs !== undefined && media.durationMs > maxDurationMs) {
        issues.push(
          issue(
            'MEDIA_DURATION',
            field,
            `O vídeo pode ter até ${formatDuration(maxDurationMs)} no ${network}`,
          ),
        );
      }
    }
    const aspect = limits.aspect;
    if (aspect && (!aspect.firstOnly || index === 0) && media.width && media.height) {
      const ratio = media.width / media.height;
      // Tolerância de arredondamento: 1080×1350 dá exatamente 0,8; 1080×566 dá 1,908.
      if (ratio < aspect.min - 0.005 || ratio > aspect.max + 0.005) {
        issues.push(
          issue(
            'MEDIA_ASPECT',
            field,
            `A proporção precisa ficar entre 4:5 (vertical) e 1,91:1 (horizontal) no ${network}`,
          ),
        );
      }
    }
  });
}

function maxDurationFor(itemRule: MediaItemRule, input: TargetForValidation): number | undefined {
  const accountMax = input.account?.maxVideoDurationSec;
  if (input.platform === 'TIKTOK' && itemRule.kind === 'VIDEO' && accountMax !== undefined) {
    return accountMax * SECOND;
  }
  return itemRule.maxDurationMs;
}

function mediaCountMessage(min: number, max: number, network: string): string {
  if (max === 0) return `Este formato do ${network} não leva mídia`;
  if (min === max) return `Este formato do ${network} leva ${min === 1 ? '1 mídia' : `${min} mídias`}`;
  return `Este formato do ${network} leva de ${min} a ${max} mídias`;
}

const MIME_LABELS: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
};

function mediaTypeMessage(items: readonly MediaItemRule[], network: string): string {
  const labels = [...new Set(items.flatMap((item) => item.mimes.map((mime) => MIME_LABELS[mime] ?? mime)))];
  return `Este formato do ${network} aceita só ${labels.join(', ')}`;
}

function checkOptions(input: TargetForValidation, network: string, issues: PostIssue[]) {
  const raw = (input.options ?? {}) as Record<string, unknown>;
  // Colaboradores em rede sem collab (COL-01.3): a mensagem da spec 16, não a genérica.
  if (input.platform !== 'INSTAGRAM' && Array.isArray(raw.collaborators)) {
    issues.push(
      ...collaboratorIssues({
        platform: input.platform,
        format: input.format,
        collaborators: raw.collaborators as string[],
      }),
    );
    const { collaborators: _ignored, ...rest } = raw;
    return checkOptions({ ...input, options: rest }, network, issues);
  }
  const parsed = POST_OPTIONS_SCHEMAS[input.platform].safeParse(input.options ?? {});
  if (!parsed.success) {
    for (const problem of parsed.error.issues) {
      const path = problem.path.length ? `options.${problem.path.join('.')}` : 'options';
      // Os erros dos colaboradores já vêm em pt-BR do schema (COL-01.2).
      const message =
        problem.path[0] === 'collaborators' ? problem.message : `Opção inválida para o ${network}`;
      issues.push(issue('FIELD_INVALID', path, message));
    }
    return;
  }
  const options = parsed.data as Record<string, unknown>;

  switch (input.platform) {
    case 'FACEBOOK':
      if (input.format === 'LINK') {
        const link = options.link;
        if (typeof link !== 'string') {
          issues.push(issue('FIELD_REQUIRED', 'options.link', 'Informe o link do post'));
        } else if (!link.startsWith('https://')) {
          issues.push(issue('FIELD_INVALID', 'options.link', 'O link precisa começar com https://'));
        }
      }
      break;
    case 'TIKTOK': {
      const privacy = options.privacy;
      if (privacy === undefined) {
        issues.push(issue('FIELD_REQUIRED', 'options.privacy', 'Escolha quem pode ver o vídeo no TikTok'));
      } else if (input.account?.privacyOptions && !input.account.privacyOptions.includes(privacy as string)) {
        issues.push(
          issue(
            'FIELD_INVALID',
            'options.privacy',
            'Esta privacidade não está disponível para a conta do TikTok',
          ),
        );
      }
      break;
    }
    case 'YOUTUBE': {
      const title = typeof options.title === 'string' ? options.title.trim() : '';
      if (title === '') {
        issues.push(issue('FIELD_REQUIRED', 'options.title', 'Informe o título do vídeo no YouTube'));
      } else if (/[<>]/.test(title)) {
        issues.push(issue('FIELD_INVALID', 'options.title', 'O título não pode ter os caracteres < e >'));
      }
      if (options.privacy === undefined) {
        issues.push(issue('FIELD_REQUIRED', 'options.privacy', 'Escolha a visibilidade do vídeo no YouTube'));
      }
      if (options.madeForKids === undefined) {
        issues.push(
          issue('FIELD_REQUIRED', 'options.madeForKids', 'Informe se o vídeo é feito para crianças'),
        );
      }
      // A descrição (a legenda) também não aceita < e >.
      if (/[<>]/.test(input.caption)) {
        issues.push(
          issue('FIELD_INVALID', 'caption', 'A descrição do YouTube não pode ter os caracteres < e >'),
        );
      }
      // As tags somam até 500 caracteres; a tag com espaço conta com as aspas que a API põe.
      if (Array.isArray(options.tags)) {
        const tags = options.tags.filter((tag): tag is string => typeof tag === 'string');
        const total =
          tags.reduce((sum, tag) => sum + [...tag].length + (tag.includes(' ') ? 2 : 0), 0) +
          Math.max(0, tags.length - 1);
        if (total > 500) {
          issues.push(
            issue('FIELD_INVALID', 'options.tags', 'As tags do YouTube somam mais de 500 caracteres'),
          );
        }
      }
      break;
    }
    case 'INSTAGRAM':
      issues.push(
        ...collaboratorIssues({
          platform: input.platform,
          format: input.format,
          collaborators: (options.collaborators as string[] | undefined) ?? [],
          accountUsername: input.account?.username,
        }),
      );
      break;
  }
}

/** Regra do primeiro comentário de uma rede (design da spec 03, CMP-11.2). */
export interface CommentRule {
  max: number;
  count: TextCount;
  maxHashtags?: number;
  maxMentions?: number;
}

/** Só Instagram e Facebook publicam o primeiro comentário; nas outras redes o campo é ignorado. */
export const COMMENT_RULES: Readonly<Partial<Record<SocialPlatform, CommentRule>>> = deepFreeze({
  INSTAGRAM: { max: 2200, count: 'codepoints', maxHashtags: 30, maxMentions: 20 },
  FACEBOOK: { max: 8000, count: 'codepoints' },
});

/**
 * Texto do primeiro comentário que um destino publica: o do destino ou o comentário-base, sem
 * espaços nas pontas. Vazio quando não há comentário ou a rede não aceita (CMP-11.1). A validação
 * e o envio usam esta mesma função, para que o validado seja o enviado.
 */
export function effectiveComment(
  platform: SocialPlatform,
  override: string | null,
  base: string | null,
): string {
  if (!COMMENT_RULES[platform]) return '';
  return (override ?? base ?? '').trim();
}

/** Valida o primeiro comentário efetivo de um destino (CMP-11.2). Vazio ou rede sem comentário: nada. */
export function validateComment(platform: SocialPlatform, text: string): PostIssue[] {
  const rule = COMMENT_RULES[platform];
  if (!rule || text.trim() === '') return [];
  const network = PLATFORM_LABELS[platform];
  const issues: PostIssue[] = [];
  const length = countText(text, rule.count);
  if (length > rule.max) {
    issues.push(
      issue(
        'COMMENT_TOO_LONG',
        'firstComment',
        `O comentário tem ${num(length)} ${UNIT_LABEL[rule.count]}; o ${network} aceita até ${num(rule.max)}`,
      ),
    );
  }
  if (rule.maxHashtags !== undefined && countHashtags(text) > rule.maxHashtags) {
    issues.push(
      issue(
        'TOO_MANY_HASHTAGS',
        'firstComment',
        `O ${network} aceita até ${rule.maxHashtags} hashtags no comentário`,
      ),
    );
  }
  if (rule.maxMentions !== undefined && countMentions(text) > rule.maxMentions) {
    issues.push(
      issue(
        'TOO_MANY_MENTIONS',
        'firstComment',
        `O ${network} aceita até ${rule.maxMentions} menções no comentário`,
      ),
    );
  }
  return issues;
}

/** Problema de conta sem a permissão de comentar (CMP-11.5), montado pelo servidor e pelo composer. */
export function commentPermissionIssue(platform: SocialPlatform): PostIssue {
  return issue(
    'COMMENT_PERMISSION_MISSING',
    'firstComment',
    `A conta não tem permissão para comentar no ${PLATFORM_LABELS[platform]}. Reconecte a conta`,
  );
}

/**
 * Formato sugerido para um destino a partir da mídia (design da spec 03, Regra 8.1). O usuário
 * pode trocar depois; a validação confere o que foi escolhido.
 */
export function suggestFormat(
  platform: SocialPlatform,
  media: readonly Pick<MediaForValidation, 'kind'>[],
  options: { link?: string } = {},
): PostFormat {
  const videos = media.filter((item) => item.kind === 'VIDEO').length;
  switch (platform) {
    case 'INSTAGRAM':
      if (media.length > 1) return 'CAROUSEL';
      return videos === 1 ? 'REEL' : 'PHOTO';
    case 'FACEBOOK':
      if (media.length === 0) return options.link ? 'LINK' : 'TEXT';
      return videos > 0 ? 'VIDEO' : 'PHOTO';
    case 'TIKTOK':
    case 'YOUTUBE':
      return 'VIDEO';
  }
}

/** Problema do limite diário, montado pelo servidor ao somar as publicações (Regra 3). */
export function dailyLimitIssue(platform: SocialPlatform, limit: number): PostIssue {
  return issue(
    'DAILY_LIMIT',
    'schedule',
    `A conta já tem ${limit} publicações no ${PLATFORM_LABELS[platform]} nas 24 horas deste horário`,
  );
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
