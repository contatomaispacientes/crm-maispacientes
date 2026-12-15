import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** Erros da spec 09 (seção 3.6). Notificação de outra pessoa ou inexistente: 404 (NOT-05.1). */
export const notificationNotFound = () =>
  new DomainException('NOTIFICATION_NOT_FOUND', 'Notificação não encontrada', HttpStatus.NOT_FOUND);
