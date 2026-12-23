/** Contratos do motor de agendamento (design da spec 02). */
import { COLLAB_MESSAGES } from './collab.js';

export const POST_FORMATS = ['PHOTO', 'CAROUSEL', 'REEL', 'TEXT', 'LINK', 'VIDEO'] as const;
export type PostFormat = (typeof POST_FORMATS)[number];

export const POST_STATUSES = [
  'DRAFT',
  'SCHEDULED',
  'PUBLISHING',
  'PUBLISHED',
  'PARTIALLY_FAILED',
  'FAILED',
  'ON_HOLD',
  'CANCELED',
] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const POST_TARGET_STATUSES = [
  'DRAFT',
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'RETRYING',
  'PUBLISHED',
  'FAILED',
  'ON_HOLD',
  'CANCELED',
] as const;
export type PostTargetStatus = (typeof POST_TARGET_STATUSES)[number];

export const POST_FAILURE_REASONS = [
  'VALIDATION_FAILED',
  'CONTENT_REJECTED',
  'MEDIA_REJECTED',
  'PLATFORM_UNAVAILABLE',
  'PUBLISH_UNCONFIRMED',
] as const;
export type PostFailureReason = (typeof POST_FAILURE_REASONS)[number];

export const POST_HOLD_REASONS = [
  'ACCOUNT_NEEDS_REAUTH',
  'ACCOUNT_DISCONNECTED',
  'OVERDUE',
  // Spec 08 (APR-05.1).
  'APPROVAL_PENDING',
] as const;
export type PostHoldReason = (typeof POST_HOLD_REASONS)[number];

/** Problemas da validação por rede (AGE-02.2). */
export type PostIssueCode =
  | 'FORMAT_NOT_SUPPORTED'
  | 'CAPTION_TOO_LONG'
  | 'CAPTION_REQUIRED'
  | 'TOO_MANY_HASHTAGS'
  | 'TOO_MANY_MENTIONS'
  | 'MEDIA_COUNT'
  | 'MEDIA_TYPE'
  | 'MEDIA_TOO_LARGE'
  | 'MEDIA_DURATION'
  | 'MEDIA_ASPECT'
  | 'FIELD_REQUIRED'
  | 'FIELD_INVALID'
  | 'DAILY_LIMIT'
  | 'COMMENT_TOO_LONG'
  | 'COMMENT_PERMISSION_MISSING';

export interface PostIssue {
  code: PostIssueCode;
  /** Caminho do campo: `caption`, `media`, `media[2]`, `options.title`, `format`, `schedule`. */
  field: string;
  /** pt-BR, pronta para exibir. */
  message: string;
}

/**
 * Mensagens de falha exibidas no destino (AGE-08.3). O publisher escolhe a chave; o texto cru
 * da rede nunca chega à interface.
 */
export const POST_FAILURE_MESSAGES = Object.freeze({
  VALIDATION_FAILED: 'O post não atende mais às regras da rede. Revise e agende de novo.',
  CONTENT_REJECTED: 'A rede recusou o conteúdo do post.',
  MEDIA_REJECTED: 'A rede recusou a mídia. Confira formato, tamanho e proporção.',
  PLATFORM_UNAVAILABLE: 'A rede ficou indisponível e as novas tentativas automáticas acabaram.',
  PUBLISH_UNCONFIRMED: 'Não foi possível confirmar se o post saiu. Confira na rede antes de tentar de novo.',
  CAPTION_REJECTED: 'A rede recusou a legenda. Revise o texto, as hashtags e as menções.',
  DUPLICATE_CONTENT: 'A rede recusou o post por ser igual a outro publicado há pouco.',
  SPAM_SUSPECTED: 'A rede recusou o post por suspeita de spam.',
  DAILY_LIMIT_REACHED: 'A conta atingiu o limite de publicações da rede nas últimas 24 horas.',
  MEDIA_DOWNLOAD_FAILED: 'A rede não conseguiu baixar a mídia. Tente de novo.',
  MEDIA_PROCESSING_FAILED: 'A rede não conseguiu processar a mídia.',
  MEDIA_FORMAT_UNSUPPORTED: 'A rede não aceita o formato desta mídia.',
  VIDEO_DURATION_UNSUPPORTED: 'A duração do vídeo não é aceita pela rede.',
  PRIVACY_NOT_ALLOWED: 'A privacidade escolhida não está disponível para esta conta.',
  QUOTA_EXCEEDED: 'A cota diária de publicações do app na rede acabou. Tente amanhã.',
  /** COL-02.2: a rede recusou um colaborador do post. */
  COLLABORATOR_REJECTED: COLLAB_MESSAGES.REJECTED,
} as const);
export type PostFailureMessageKey = keyof typeof POST_FAILURE_MESSAGES;

/** Por que o destino está retido (AGE-09). */
export const POST_HOLD_MESSAGES: Readonly<Record<PostHoldReason, string>> = Object.freeze({
  ACCOUNT_NEEDS_REAUTH: 'A conta precisa ser reconectada para publicar.',
  ACCOUNT_DISCONNECTED: 'A conta foi desconectada. Escolha outra conta ou reconecte.',
  OVERDUE: 'O horário passou há mais de 30 minutos. Publique agora, reagende ou cancele.',
  APPROVAL_PENDING: 'Aguardando aprovação. O post sai sozinho se for aprovado antes do horário.',
});

/** Rótulo curto do motivo da retenção, para selos e listas (APR-05.1). */
export const POST_HOLD_LABELS: Readonly<Record<PostHoldReason, string>> = Object.freeze({
  ACCOUNT_NEEDS_REAUTH: 'Reconectar conta',
  ACCOUNT_DISCONNECTED: 'Conta desconectada',
  OVERDUE: 'Horário passou',
  APPROVAL_PENDING: 'Aguardando aprovação',
});

const IN_FLIGHT: ReadonlySet<PostTargetStatus> = new Set(['QUEUED', 'PUBLISHING', 'RETRYING']);

/**
 * Status do post a partir dos destinos (AGE-01.5). Função de referência: o gatilho
 * `post_targets_refresh_post` aplica a mesma regra no banco, e os testes conferem os dois.
 * Sem destinos (só acontece no meio de uma troca da lista) → `DRAFT`.
 */
export function aggregatePostStatus(statuses: readonly PostTargetStatus[]): PostStatus {
  if (statuses.length === 0) return 'DRAFT';
  const live = statuses.filter((status) => status !== 'CANCELED');
  if (live.length === 0) return 'CANCELED';
  if (live.includes('DRAFT')) return 'DRAFT';
  if (live.some((status) => IN_FLIGHT.has(status))) return 'PUBLISHING';
  if (live.includes('ON_HOLD')) return 'ON_HOLD';
  if (live.includes('SCHEDULED')) return 'SCHEDULED';
  if (live.every((status) => status === 'PUBLISHED')) return 'PUBLISHED';
  if (live.every((status) => status === 'FAILED')) return 'FAILED';
  return 'PARTIALLY_FAILED';
}

/** Ciclo do primeiro comentário (CMP-11.3, design da spec 03). Não muda o status do destino. */
export const POST_COMMENT_STATUSES = ['PENDING', 'SENDING', 'RETRYING', 'PUBLISHED', 'FAILED'] as const;
export type PostCommentStatus = (typeof POST_COMMENT_STATUSES)[number];

/** Mensagens da falha do primeiro comentário (CMP-11.4), escolhidas pela chave; nunca o texto da rede. */
export const POST_COMMENT_MESSAGES = Object.freeze({
  PLATFORM_UNAVAILABLE: 'A rede ficou indisponível e o comentário não saiu.',
  CONTENT_REJECTED: 'A rede recusou o comentário. Revise o texto, as hashtags e as menções.',
  PERMISSION_MISSING: 'A conta não tem permissão para comentar. Reconecte a conta para publicar comentários.',
  NEEDS_REAUTH: 'A conta precisa ser reconectada.',
  POST_UNAVAILABLE: 'O post não está mais disponível na rede e o comentário não saiu.',
  UNCONFIRMED: 'Não confirmamos se o comentário saiu. Confira na rede.',
});
export type PostCommentMessageKey = keyof typeof POST_COMMENT_MESSAGES;

/** Janela do aviso de conflito entre posts da mesma conta, em minutos (CMP-02.5). */
export const POST_CONFLICT_WINDOW_MIN = 60;
/** Teto de posts de uma ação em massa (CMP-10.5). */
export const BULK_MAX_POSTS = 500;

/** Motivos por post no resultado de uma ação em massa (CMP-10.4). */
export const BULK_FAILURE_CODES = [
  'POST_LOCKED',
  'POST_NOT_FOUND',
  'POST_NOT_SCHEDULED',
  'POST_NOT_DELETABLE',
  'SCHEDULE_IN_PAST',
  'SCHEDULE_TOO_FAR',
  'ACCOUNT_NOT_ACTIVE',
  'POST_VALIDATION_FAILED',
  // Spec 12 (CAT-03.5): "Adicionar tags" deixaria o post com mais de 10.
  'POST_TAG_LIMIT',
  // Spec 15 (HIS-02.7): post importado da rede é somente leitura (só a marcação vale).
  'POST_NATIVE_READ_ONLY',
] as const;
export type BulkFailureCode = (typeof BULK_FAILURE_CODES)[number];

export const BULK_FAILURE_MESSAGES: Readonly<Record<BulkFailureCode, string>> = Object.freeze({
  POST_LOCKED: 'Já saiu para publicação e não pode mais mudar.',
  POST_NOT_FOUND: 'O post não existe mais.',
  POST_NOT_SCHEDULED: 'É um rascunho sem horário; não há o que adiar.',
  POST_NOT_DELETABLE: 'Tem destino agendado ou em publicação; cancele antes de apagar.',
  SCHEDULE_IN_PAST: 'O novo horário ficaria no passado.',
  SCHEDULE_TOO_FAR: 'O novo horário ficaria a mais de 365 dias.',
  ACCOUNT_NOT_ACTIVE: 'Alguma conta de destino precisa ser reconectada.',
  POST_VALIDATION_FAILED: 'O post não atende às regras de alguma rede.',
  POST_TAG_LIMIT: 'O post ficaria com mais de 10 tags.',
  POST_NATIVE_READ_ONLY: 'Foi publicado direto na rede e é somente leitura aqui.',
});
