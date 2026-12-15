/** Catálogo das notificações (spec 09, seção 3.2): tipos, grupos, rótulos, títulos e destinos. */

export const NOTIFICATION_KINDS = [
  'APPROVAL_REQUESTED',
  'APPROVAL_APPROVED',
  'APPROVAL_CHANGES_REQUESTED',
  'CLIENT_APPROVED',
  'CLIENT_CHANGES_REQUESTED',
  'APPROVAL_HELD',
  'POST_FAILED',
  'ACCOUNT_NEEDS_REAUTH',
  'ACCOUNT_EXPIRING',
  'INVITE_ACCOUNTS_CONNECTED',
  'REPORT_FAILED',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Grupos de e-mail das preferências (NOT-04.1). O sino é sempre ligado. */
export const NOTIFICATION_GROUPS = ['APPROVAL', 'PUBLISHING', 'CONNECTIONS', 'REPORTS'] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

export const NOTIFICATION_GROUP_LABELS: Readonly<Record<NotificationGroup, string>> = Object.freeze({
  APPROVAL: 'Aprovação',
  PUBLISHING: 'Publicação',
  CONNECTIONS: 'Conexões',
  REPORTS: 'Relatórios',
});

export const NOTIFICATION_GROUP_DESCRIPTIONS: Readonly<Record<NotificationGroup, string>> = Object.freeze({
  APPROVAL: 'Posts enviados para aprovação e decisões da equipe ou do cliente.',
  PUBLISHING: 'Falhas de publicação e posts retidos por falta de aprovação.',
  CONNECTIONS: 'Contas que precisam ser reconectadas, perto de vencer ou conectadas pelo cliente.',
  REPORTS: 'Falha no envio automático do relatório mensal.',
});

const KIND_GROUP: Readonly<Record<NotificationKind, NotificationGroup>> = Object.freeze({
  APPROVAL_REQUESTED: 'APPROVAL',
  APPROVAL_APPROVED: 'APPROVAL',
  APPROVAL_CHANGES_REQUESTED: 'APPROVAL',
  CLIENT_APPROVED: 'APPROVAL',
  CLIENT_CHANGES_REQUESTED: 'APPROVAL',
  APPROVAL_HELD: 'PUBLISHING',
  POST_FAILED: 'PUBLISHING',
  ACCOUNT_NEEDS_REAUTH: 'CONNECTIONS',
  ACCOUNT_EXPIRING: 'CONNECTIONS',
  INVITE_ACCOUNTS_CONNECTED: 'CONNECTIONS',
  REPORT_FAILED: 'REPORTS',
});

export const notificationGroupOf = (kind: NotificationKind): NotificationGroup => KIND_GROUP[kind];

/** Tamanho máximo do trecho de comentário guardado na notificação (NOT-02.2, NOT-05.4). */
export const NOTIFICATION_EXCERPT_MAX = 140;

/** O que fica no lugar de um e-mail escrito num texto da notificação (NOT-05.4). */
export const REDACTED_EMAIL = '[e-mail]';

/**
 * Troca o que tiver cara de e-mail por `[e-mail]` (NOT-05.4). O schema de `data` recusa e-mail; sem
 * isto, um comentário ou nome com e-mail faria a notificação inteira se perder.
 */
export const redactEmails = (text: string): string =>
  text.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, REDACTED_EMAIL);

/**
 * Começo do comentário, em uma linha, com reticências quando cortado; `null` se vazio. Os e-mails
 * saem antes do corte: cortado no meio, um e-mail não seria mais reconhecido.
 */
export function notificationExcerpt(text: string | null | undefined): string | null {
  const flat = redactEmails(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return null;
  if (flat.length <= NOTIFICATION_EXCERPT_MAX) return flat;
  return `${flat.slice(0, NOTIFICATION_EXCERPT_MAX - 1).trimEnd()}…`;
}

/**
 * `data` de cada tipo (NOT-05.4): só ids, nomes de exibição, trecho (≤ 140) e números.
 * Nunca e-mails, tokens nem o comentário inteiro. O schema zod correspondente fica em
 * `schemas/notifications.ts` (`NotificationDataSchemas`).
 */
export interface NotificationDataByKind {
  APPROVAL_REQUESTED: { postId: string; actorName: string };
  APPROVAL_APPROVED: { postId: string; actorName: string };
  APPROVAL_CHANGES_REQUESTED: { postId: string; actorName: string; excerpt: string | null };
  /** `clientName` nulo: o cliente não informou o nome ("O cliente"). */
  CLIENT_APPROVED: { postId: string; linkId: string; clientName: string | null };
  CLIENT_CHANGES_REQUESTED: {
    postId: string;
    linkId: string;
    clientName: string | null;
    excerpt: string | null;
  };
  APPROVAL_HELD: { postId: string; targetId: string };
  POST_FAILED: { postId: string; targetId: string; accountName: string };
  ACCOUNT_NEEDS_REAUTH: { accountId: string; accountName: string };
  ACCOUNT_EXPIRING: { accountId: string; accountName: string; days: number };
  INVITE_ACCOUNTS_CONNECTED: { inviteId: string; count: number };
  /** `month` no formato `AAAA-MM`. */
  REPORT_FAILED: { deliveryId: string; month: string };
}
export type NotificationData<K extends NotificationKind = NotificationKind> = NotificationDataByKind[K];

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

/** `2026-12` → "dezembro de 2026"; formato inesperado volta como veio. */
function monthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  const name = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && name ? `${name} de ${match[1]}` : month;
}

const clientLabel = (name: string | null) => name?.trim() || 'O cliente';

type TitleBuilders = { [K in NotificationKind]: (data: NotificationDataByKind[K]) => string };

const TITLES: TitleBuilders = {
  APPROVAL_REQUESTED: (d) => `${d.actorName} enviou um post para aprovação`,
  APPROVAL_APPROVED: (d) => `${d.actorName} aprovou um post`,
  APPROVAL_CHANGES_REQUESTED: (d) => `${d.actorName} pediu ajuste num post`,
  CLIENT_APPROVED: (d) => `${clientLabel(d.clientName)} aprovou um post`,
  CLIENT_CHANGES_REQUESTED: (d) => `${clientLabel(d.clientName)} pediu ajuste num post`,
  APPROVAL_HELD: () => 'Post retido: aguardando aprovação',
  POST_FAILED: () => 'Falha ao publicar um post',
  ACCOUNT_NEEDS_REAUTH: (d) => `${d.accountName} precisa ser reconectada`,
  ACCOUNT_EXPIRING: (d) => `${d.accountName} vence em ${d.days} ${d.days === 1 ? 'dia' : 'dias'}`,
  INVITE_ACCOUNTS_CONNECTED: (d) => `O cliente conectou ${d.count} ${d.count === 1 ? 'conta' : 'contas'}`,
  REPORT_FAILED: (d) => `O relatório de ${monthLabel(d.month)} não foi enviado`,
};

/** Título em pt-BR montado de `kind` + `data` (o banco não guarda texto pronto). */
export function notificationTitle<K extends NotificationKind>(kind: K, data: NotificationData<K>): string {
  return (TITLES[kind] as (value: NotificationData<K>) => string)(data);
}

/** Linha de apoio sob o título: o trecho do pedido de ajuste, quando houver. */
export function notificationDetail<K extends NotificationKind>(
  kind: K,
  data: NotificationData<K>,
): string | null {
  if (kind !== 'APPROVAL_CHANGES_REQUESTED' && kind !== 'CLIENT_CHANGES_REQUESTED') return null;
  return (data as { excerpt: string | null }).excerpt;
}

type HrefTarget = 'post' | 'accounts' | 'metrics';

const KIND_TARGET: Readonly<Record<NotificationKind, HrefTarget>> = Object.freeze({
  APPROVAL_REQUESTED: 'post',
  APPROVAL_APPROVED: 'post',
  APPROVAL_CHANGES_REQUESTED: 'post',
  CLIENT_APPROVED: 'post',
  CLIENT_CHANGES_REQUESTED: 'post',
  APPROVAL_HELD: 'post',
  POST_FAILED: 'post',
  ACCOUNT_NEEDS_REAUTH: 'accounts',
  ACCOUNT_EXPIRING: 'accounts',
  INVITE_ACCOUNTS_CONNECTED: 'accounts',
  REPORT_FAILED: 'metrics',
});

/** Destino do clique (NOT-01.3): composer do post, contas ou estatísticas da sub-conta. */
export function notificationHref<K extends NotificationKind>(
  kind: K,
  locationId: string,
  data: NotificationData<K>,
): string {
  const base = `/l/${encodeURIComponent(locationId)}`;
  switch (KIND_TARGET[kind]) {
    case 'post':
      return `${base}/posts/${encodeURIComponent((data as { postId: string }).postId)}`;
    case 'accounts':
      return `${base}/contas`;
    case 'metrics':
      return `${base}/estatisticas`;
  }
}
