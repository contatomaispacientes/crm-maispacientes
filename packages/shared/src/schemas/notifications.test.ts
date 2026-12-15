import { describe, expect, it } from 'vitest';
import {
  NotificationListQuery,
  NotificationPreferencesBody,
  parseNotificationData,
  NotificationDataSchemas,
} from './notifications.js';

const POST = '22222222-2222-4222-8222-222222222222';

describe('[NOT-05.3] schemas das notificações', () => {
  it('[NOT-05.3] lista: padrão de 20, limite de 1 a 50 e unread como texto', () => {
    expect(NotificationListQuery.parse({})).toEqual({ limit: 20, unread: false });
    expect(NotificationListQuery.parse({ limit: '50', unread: 'true', cursor: 'abc_-1' })).toEqual({
      limit: 50,
      unread: true,
      cursor: 'abc_-1',
    });
    expect(NotificationListQuery.safeParse({ limit: '0' }).success).toBe(false);
    expect(NotificationListQuery.safeParse({ limit: '51' }).success).toBe(false);
    expect(NotificationListQuery.safeParse({ unread: '1' }).success).toBe(false);
    expect(NotificationListQuery.safeParse({ cursor: "x' OR 1=1" }).success).toBe(false);
    expect(NotificationListQuery.safeParse({ page: '2' }).success).toBe(false);
  });

  it('[NOT-04.1] preferências: grupos válidos, sem repetição e sem campo extra', () => {
    expect(NotificationPreferencesBody.parse({ emailDisabled: [] })).toEqual({ emailDisabled: [] });
    expect(NotificationPreferencesBody.parse({ emailDisabled: ['APPROVAL', 'REPORTS'] })).toEqual({
      emailDisabled: ['APPROVAL', 'REPORTS'],
    });
    expect(NotificationPreferencesBody.safeParse({ emailDisabled: ['APPROVAL', 'APPROVAL'] }).success).toBe(
      false,
    );
    expect(NotificationPreferencesBody.safeParse({ emailDisabled: ['SMS'] }).success).toBe(false);
    expect(NotificationPreferencesBody.safeParse({ emailDisabled: [], bell: false }).success).toBe(false);
    expect(NotificationPreferencesBody.safeParse({}).success).toBe(false);
  });

  it('[NOT-05.4] data recusa e-mail, campo extra e trecho acima de 140', () => {
    expect(() =>
      parseNotificationData('APPROVAL_REQUESTED', { postId: POST, actorName: 'ana@clinica.com.br' }),
    ).toThrow();
    expect(() =>
      parseNotificationData('APPROVAL_REQUESTED', { postId: POST, actorName: 'Ana', token: 'segredo' }),
    ).toThrow();
    expect(() =>
      parseNotificationData('APPROVAL_CHANGES_REQUESTED', {
        postId: POST,
        actorName: 'Ana',
        excerpt: 'x'.repeat(141),
      }),
    ).toThrow();
    expect(() => parseNotificationData('APPROVAL_HELD', { postId: 'nao-e-uuid', targetId: POST })).toThrow();
    expect(parseNotificationData('APPROVAL_REQUESTED', { postId: POST, actorName: ' Ana ' })).toEqual({
      postId: POST,
      actorName: 'Ana',
    });
    expect(
      NotificationDataSchemas.POST_FAILED.safeParse({ postId: POST, targetId: POST, accountName: '@clinica' })
        .success,
    ).toBe(true);
  });
});
