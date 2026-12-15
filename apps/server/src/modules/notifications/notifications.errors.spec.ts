import { describe, expect, it } from 'vitest';
import { notificationNotFound } from './notifications.errors';

describe('[NOT-05.1] erros das notificações', () => {
  it('[NOT-05.1] NOTIFICATION_NOT_FOUND responde 404 com mensagem em pt-BR', () => {
    const error = notificationNotFound();
    expect([error.code, error.httpStatus]).toEqual(['NOTIFICATION_NOT_FOUND', 404]);
    expect(error.message).toBe('Notificação não encontrada');
  });
});
