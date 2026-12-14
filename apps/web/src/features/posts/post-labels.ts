import type { PostStatus, PostTargetStatus } from '@crmsociais/shared';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** Status do post em pt-BR, com o tom da etiqueta (o texto sempre aparece: cor não é a única pista). */
export const POST_STATUS_LABEL: Readonly<Record<PostStatus, { label: string; tone: StatusTone }>> = {
  DRAFT: { label: 'Rascunho', tone: 'neutral' },
  SCHEDULED: { label: 'Agendado', tone: 'info' },
  PUBLISHING: { label: 'Publicando', tone: 'info' },
  PUBLISHED: { label: 'Publicado', tone: 'success' },
  PARTIALLY_FAILED: { label: 'Falhou em parte', tone: 'danger' },
  FAILED: { label: 'Falhou', tone: 'danger' },
  ON_HOLD: { label: 'Retido', tone: 'warning' },
  CANCELED: { label: 'Cancelado', tone: 'neutral' },
};

/** Status de cada destino em pt-BR (CMP-02.1, CMP-07.1). */
export const TARGET_STATUS_LABEL: Readonly<Record<PostTargetStatus, string>> = {
  DRAFT: 'Rascunho',
  SCHEDULED: 'Agendado',
  QUEUED: 'Na fila',
  PUBLISHING: 'Publicando',
  RETRYING: 'Tentando de novo',
  PUBLISHED: 'Publicado',
  FAILED: 'Falhou',
  ON_HOLD: 'Retido',
  CANCELED: 'Cancelado',
};

export const STATUS_TONE_CLASS: Readonly<Record<StatusTone, string>> = {
  neutral: 'bg-secondary text-secondary-foreground',
  info: 'bg-accent text-primary',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-[oklch(0.95_0.03_25)] text-destructive',
};
