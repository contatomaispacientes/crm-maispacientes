/** Catálogo das notificações (spec 09, seção 3.2; alertas da spec 13): tipos, grupos, rótulos, títulos e destinos. */
import { GOAL_METRIC_LABELS, type GoalMetric } from './goals.js';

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
  // Spec 13 (MTA-03): alertas.
  'NO_POSTS_SCHEDULED',
  'ENGAGEMENT_DROP',
  'GOALS_BEHIND',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Grupos de e-mail das preferências (NOT-04.1). O sino é sempre ligado. */
export const NOTIFICATION_GROUPS = ['APPROVAL', 'PUBLISHING', 'CONNECTIONS', 'REPORTS', 'ALERTS'] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

export const NOTIFICATION_GROUP_LABELS: Readonly<Record<NotificationGroup, string>> = Object.freeze({
  APPROVAL: 'Aprovação',
  PUBLISHING: 'Publicação',
  CONNECTIONS: 'Conexões',
  REPORTS: 'Relatórios',
  ALERTS: 'Alertas',
});

export const NOTIFICATION_GROUP_DESCRIPTIONS: Readonly<Record<NotificationGroup, string>> = Object.freeze({
  APPROVAL: 'Posts enviados para aprovação e decisões da equipe ou do cliente.',
  PUBLISHING: 'Falhas de publicação e posts retidos por falta de aprovação.',
  CONNECTIONS: 'Contas que precisam ser reconectadas, perto de vencer ou conectadas pelo cliente.',
  REPORTS: 'Falha no envio automático do relatório mensal.',
  ALERTS: 'Sub-conta sem posts agendados, queda de engajamento e metas abaixo do ritmo.',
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
  NO_POSTS_SCHEDULED: 'ALERTS',
  ENGAGEMENT_DROP: 'ALERTS',
  GOALS_BEHIND: 'ALERTS',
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
  /** N dias sem nada agendado à frente (MTA-03.1). */
  NO_POSTS_SCHEDULED: { days: number };
  /**
   * Mês que fechou (`AAAA-MM`), taxas em percentual (`3.1` = 3,1%) do mês anterior a ele e dele, e a
   * queda relativa em % (MTA-03.2).
   */
  ENGAGEMENT_DROP: { month: string; previousRate: number; rate: number; dropPct: number };
  /** Mês corrente (`AAAA-MM`) e as metas abaixo do ritmo, na unidade da meta (MTA-03.3). */
  GOALS_BEHIND: { month: string; goals: { metric: GoalMetric; current: number; target: number }[] };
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

const numberFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const pctLabel = (value: number) => `${numberFormat.format(value)}%`;

/** Valor de uma meta em pt-BR: taxa com `%`, os outros como número. */
export function goalValueLabel(metric: GoalMetric, value: number): string {
  return metric === 'ENGAGEMENT_RATE' ? pctLabel(value) : numberFormat.format(value);
}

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
  NO_POSTS_SCHEDULED: (d) =>
    d.days === 1
      ? 'Sem posts agendados para as próximas 24 horas'
      : `Sem posts agendados para os próximos ${d.days} dias`,
  ENGAGEMENT_DROP: (d) => `A taxa de engajamento caiu ${Math.round(d.dropPct)}% em ${monthLabel(d.month)}`,
  GOALS_BEHIND: (d) =>
    d.goals.length === 1
      ? `1 meta abaixo do ritmo em ${monthLabel(d.month)}`
      : `${d.goals.length} metas abaixo do ritmo em ${monthLabel(d.month)}`,
};

/** Título em pt-BR montado de `kind` + `data` (o banco não guarda texto pronto). */
export function notificationTitle<K extends NotificationKind>(kind: K, data: NotificationData<K>): string {
  return (TITLES[kind] as (value: NotificationData<K>) => string)(data);
}

/**
 * Linha de apoio sob o título: o trecho do pedido de ajuste, as duas taxas da queda de engajamento
 * ou as metas abaixo do ritmo (atual de meta); nulo nos outros tipos.
 */
export function notificationDetail<K extends NotificationKind>(
  kind: K,
  data: NotificationData<K>,
): string | null {
  switch (kind) {
    case 'APPROVAL_CHANGES_REQUESTED':
    case 'CLIENT_CHANGES_REQUESTED':
      return (data as { excerpt: string | null }).excerpt;
    case 'ENGAGEMENT_DROP': {
      const d = data as NotificationDataByKind['ENGAGEMENT_DROP'];
      return `De ${pctLabel(d.previousRate)} no mês anterior para ${pctLabel(d.rate)}`;
    }
    case 'GOALS_BEHIND':
      return (data as NotificationDataByKind['GOALS_BEHIND']).goals
        .map(
          (g) =>
            `${GOAL_METRIC_LABELS[g.metric]}: ${goalValueLabel(g.metric, g.current)} de ${goalValueLabel(g.metric, g.target)}`,
        )
        .join(' · ');
    default:
      return null;
  }
}

type HrefTarget = 'post' | 'accounts' | 'metrics' | 'calendar';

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
  NO_POSTS_SCHEDULED: 'calendar',
  ENGAGEMENT_DROP: 'metrics',
  GOALS_BEHIND: 'metrics',
});

/** Destino do clique (NOT-01.3): composer do post, contas, estatísticas ou calendário da sub-conta. */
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
    case 'calendar':
      return `${base}/calendario`;
  }
}
