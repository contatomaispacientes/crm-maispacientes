import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_EXCERPT_MAX,
  NOTIFICATION_GROUP_DESCRIPTIONS,
  NOTIFICATION_GROUP_LABELS,
  NOTIFICATION_GROUPS,
  NOTIFICATION_KINDS,
  type NotificationData,
  type NotificationKind,
  notificationDetail,
  notificationExcerpt,
  notificationGroupOf,
  notificationHref,
  notificationTitle,
  redactEmails,
} from './notifications.js';
import { NotificationDataSchemas, parseNotificationData } from './schemas/notifications.js';

const LOC = '11111111-1111-4111-8111-111111111111';
const POST = '22222222-2222-4222-8222-222222222222';
const ID = '33333333-3333-4333-8333-333333333333';

/** Um `data` válido de cada tipo. */
const SAMPLES: { [K in NotificationKind]: NotificationData<K> } = {
  APPROVAL_REQUESTED: { postId: POST, actorName: 'Ana' },
  APPROVAL_APPROVED: { postId: POST, actorName: 'Bruno' },
  APPROVAL_CHANGES_REQUESTED: { postId: POST, actorName: 'Carla', excerpt: 'Trocar a foto' },
  CLIENT_APPROVED: { postId: POST, linkId: ID, clientName: 'Dr. Davi' },
  CLIENT_CHANGES_REQUESTED: { postId: POST, linkId: ID, clientName: null, excerpt: 'Mudar a legenda' },
  APPROVAL_HELD: { postId: POST, targetId: ID },
  POST_FAILED: { postId: POST, targetId: ID, accountName: 'Clínica Sol' },
  ACCOUNT_NEEDS_REAUTH: { accountId: ID, accountName: 'Clínica Sol' },
  ACCOUNT_EXPIRING: { accountId: ID, accountName: 'Clínica Sol', days: 7 },
  INVITE_ACCOUNTS_CONNECTED: { inviteId: ID, count: 2 },
  REPORT_FAILED: { deliveryId: ID, month: '2026-11' },
  NO_POSTS_SCHEDULED: { days: 5 },
  ENGAGEMENT_DROP: { month: '2026-11', previousRate: 4.2, rate: 2.1, dropPct: 50 },
  GOALS_BEHIND: {
    month: '2026-12',
    goals: [
      { metric: 'POSTS', current: 3, target: 8 },
      { metric: 'ENGAGEMENT_RATE', current: 2.5, target: 3 },
    ],
  },
};

describe('[NOT-01.2] catálogo das notificações', () => {
  it('[NOT-01.2] os 11 tipos da seção 3.2 e os 3 alertas da spec 13', () => {
    expect(NOTIFICATION_KINDS).toHaveLength(14);
    expect(Object.keys(SAMPLES).sort()).toEqual([...NOTIFICATION_KINDS].sort());
  });

  it.each(NOTIFICATION_KINDS)('[NOT-01.2] %s tem grupo, título, href e data válido', (kind) => {
    const data = SAMPLES[kind];
    expect(NOTIFICATION_GROUPS).toContain(notificationGroupOf(kind));
    expect(notificationTitle(kind, data).length).toBeGreaterThan(5);
    expect(notificationHref(kind, LOC, data)).toMatch(new RegExp(`^/l/${LOC}/`));
    expect(NotificationDataSchemas[kind].safeParse(data).success).toBe(true);
  });

  it('[NOT-04.1] grupos de cada tipo, com rótulo e descrição', () => {
    expect(NOTIFICATION_GROUPS).toEqual(['APPROVAL', 'PUBLISHING', 'CONNECTIONS', 'REPORTS', 'ALERTS']);
    for (const group of NOTIFICATION_GROUPS) {
      expect(NOTIFICATION_GROUP_LABELS[group]).toBeTruthy();
      expect(NOTIFICATION_GROUP_DESCRIPTIONS[group]).toBeTruthy();
    }
    expect(NOTIFICATION_GROUP_LABELS.APPROVAL).toBe('Aprovação');
    expect(notificationGroupOf('CLIENT_CHANGES_REQUESTED')).toBe('APPROVAL');
    expect(notificationGroupOf('APPROVAL_HELD')).toBe('PUBLISHING');
    expect(notificationGroupOf('POST_FAILED')).toBe('PUBLISHING');
    expect(notificationGroupOf('INVITE_ACCOUNTS_CONNECTED')).toBe('CONNECTIONS');
    expect(notificationGroupOf('REPORT_FAILED')).toBe('REPORTS');
  });

  it('[NOT-01.3] destinos: composer do post, contas e estatísticas', () => {
    expect(notificationHref('APPROVAL_REQUESTED', LOC, SAMPLES.APPROVAL_REQUESTED)).toBe(
      `/l/${LOC}/posts/${POST}`,
    );
    expect(notificationHref('POST_FAILED', LOC, SAMPLES.POST_FAILED)).toBe(`/l/${LOC}/posts/${POST}`);
    expect(notificationHref('ACCOUNT_EXPIRING', LOC, SAMPLES.ACCOUNT_EXPIRING)).toBe(`/l/${LOC}/contas`);
    expect(notificationHref('REPORT_FAILED', LOC, SAMPLES.REPORT_FAILED)).toBe(`/l/${LOC}/estatisticas`);
  });

  it('[NOT-01.2] títulos em pt-BR', () => {
    expect(notificationTitle('APPROVAL_REQUESTED', SAMPLES.APPROVAL_REQUESTED)).toBe(
      'Ana enviou um post para aprovação',
    );
    expect(notificationTitle('CLIENT_APPROVED', SAMPLES.CLIENT_APPROVED)).toBe('Dr. Davi aprovou um post');
    expect(notificationTitle('CLIENT_CHANGES_REQUESTED', SAMPLES.CLIENT_CHANGES_REQUESTED)).toBe(
      'O cliente pediu ajuste num post',
    );
    expect(notificationTitle('ACCOUNT_EXPIRING', SAMPLES.ACCOUNT_EXPIRING)).toBe(
      'Clínica Sol vence em 7 dias',
    );
    expect(notificationTitle('ACCOUNT_EXPIRING', { ...SAMPLES.ACCOUNT_EXPIRING, days: 1 })).toBe(
      'Clínica Sol vence em 1 dia',
    );
    expect(notificationTitle('INVITE_ACCOUNTS_CONNECTED', { inviteId: ID, count: 1 })).toBe(
      'O cliente conectou 1 conta',
    );
    expect(notificationTitle('REPORT_FAILED', SAMPLES.REPORT_FAILED)).toBe(
      'O relatório de novembro de 2026 não foi enviado',
    );
  });

  it('[NOT-02.2] o trecho aparece só nos pedidos de ajuste', () => {
    expect(notificationDetail('APPROVAL_CHANGES_REQUESTED', SAMPLES.APPROVAL_CHANGES_REQUESTED)).toBe(
      'Trocar a foto',
    );
    expect(notificationDetail('CLIENT_CHANGES_REQUESTED', SAMPLES.CLIENT_CHANGES_REQUESTED)).toBe(
      'Mudar a legenda',
    );
    expect(notificationDetail('APPROVAL_APPROVED', SAMPLES.APPROVAL_APPROVED)).toBeNull();
  });

  it('[NOT-05.4] trecho com no máximo 140 caracteres, em uma linha', () => {
    const long = 'a'.repeat(300);
    const excerpt = notificationExcerpt(long)!;
    expect(excerpt.length).toBe(NOTIFICATION_EXCERPT_MAX);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(notificationExcerpt('  linha 1\n\nlinha 2 ')).toBe('linha 1 linha 2');
    expect(notificationExcerpt('   ')).toBeNull();
    expect(notificationExcerpt(null)).toBeNull();
  });

  it('[NOT-05.4] e-mail no comentário ou no nome vira [e-mail], antes do corte', () => {
    expect(redactEmails('Fale com ana.souza@clinica.com.br por favor')).toBe('Fale com [e-mail] por favor');
    expect(redactEmails('Ana')).toBe('Ana');
    const cut = notificationExcerpt(`${'a'.repeat(130)} joao@clinica.example`)!;
    expect(cut).not.toContain('@');
    expect(cut).toContain('[e-mail]');
    expect(
      parseNotificationData('CLIENT_CHANGES_REQUESTED', {
        postId: POST,
        linkId: ID,
        clientName: redactEmails('dr@clinica.example'),
        excerpt: notificationExcerpt('ligue para dr@clinica.example'),
      }),
    ).toMatchObject({ clientName: '[e-mail]', excerpt: 'ligue para [e-mail]' });
  });
});

describe('[MTA-03.4] notificações de alerta', () => {
  it('[MTA-03.4] os três alertas vão para o grupo ALERTS, com rótulo e descrição', () => {
    for (const kind of ['NO_POSTS_SCHEDULED', 'ENGAGEMENT_DROP', 'GOALS_BEHIND'] as const) {
      expect(notificationGroupOf(kind)).toBe('ALERTS');
    }
    expect(NOTIFICATION_GROUP_LABELS.ALERTS).toBe('Alertas');
    expect(NOTIFICATION_GROUP_DESCRIPTIONS.ALERTS).toBeTruthy();
  });

  it('[MTA-03.1] "Sem posts agendados" leva ao calendário', () => {
    expect(notificationHref('NO_POSTS_SCHEDULED', LOC, SAMPLES.NO_POSTS_SCHEDULED)).toBe(
      `/l/${LOC}/calendario`,
    );
    expect(notificationTitle('NO_POSTS_SCHEDULED', SAMPLES.NO_POSTS_SCHEDULED)).toBe(
      'Sem posts agendados para os próximos 5 dias',
    );
    expect(notificationTitle('NO_POSTS_SCHEDULED', { days: 1 })).toBe(
      'Sem posts agendados para as próximas 24 horas',
    );
    expect(notificationDetail('NO_POSTS_SCHEDULED', SAMPLES.NO_POSTS_SCHEDULED)).toBeNull();
    expect(NotificationDataSchemas.NO_POSTS_SCHEDULED.safeParse({ days: 0 }).success).toBe(false);
    expect(NotificationDataSchemas.NO_POSTS_SCHEDULED.safeParse({ days: 15 }).success).toBe(false);
  });

  it('[MTA-03.2] "Queda de engajamento" com as duas taxas, leva às Estatísticas', () => {
    expect(notificationHref('ENGAGEMENT_DROP', LOC, SAMPLES.ENGAGEMENT_DROP)).toBe(`/l/${LOC}/estatisticas`);
    expect(notificationTitle('ENGAGEMENT_DROP', SAMPLES.ENGAGEMENT_DROP)).toBe(
      'A taxa de engajamento caiu 50% em novembro de 2026',
    );
    expect(notificationDetail('ENGAGEMENT_DROP', SAMPLES.ENGAGEMENT_DROP)).toBe(
      'De 4,2% no mês anterior para 2,1%',
    );
    expect(
      NotificationDataSchemas.ENGAGEMENT_DROP.safeParse({ ...SAMPLES.ENGAGEMENT_DROP, dropPct: 120 }).success,
    ).toBe(false);
  });

  it('[MTA-03.3] "Metas abaixo do ritmo" lista atual e meta, leva às Estatísticas', () => {
    expect(notificationHref('GOALS_BEHIND', LOC, SAMPLES.GOALS_BEHIND)).toBe(`/l/${LOC}/estatisticas`);
    expect(notificationTitle('GOALS_BEHIND', SAMPLES.GOALS_BEHIND)).toBe(
      '2 metas abaixo do ritmo em dezembro de 2026',
    );
    expect(notificationDetail('GOALS_BEHIND', SAMPLES.GOALS_BEHIND)).toBe(
      'Posts publicados: 3 de 8 · Taxa de engajamento: 2,5% de 3%',
    );
    expect(
      notificationTitle('GOALS_BEHIND', {
        month: '2026-12',
        goals: [{ metric: 'REACH', current: 1200, target: 5000 }],
      }),
    ).toBe('1 meta abaixo do ritmo em dezembro de 2026');
    expect(NotificationDataSchemas.GOALS_BEHIND.safeParse({ month: '2026-12', goals: [] }).success).toBe(
      false,
    );
    expect(
      NotificationDataSchemas.GOALS_BEHIND.safeParse({
        month: '2026-12',
        goals: [{ metric: 'FOLLOWER_GROWTH', current: -4, target: 100 }],
      }).success,
    ).toBe(true);
  });
});
