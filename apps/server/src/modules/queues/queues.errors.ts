import { QUEUE_ERROR_MESSAGES, type QueueErrorCode } from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import type { TargetIssues } from '../posts/posts.errors';

const error = (code: QueueErrorCode, status: HttpStatus, details?: unknown) =>
  new DomainException(code, QUEUE_ERROR_MESSAGES[code], status, details);

/** FIL-05.2: inexistente ou de outra sub-conta, a mesma resposta. */
export const queueNotFound = () => error('QUEUE_NOT_FOUND', HttpStatus.NOT_FOUND);
export const queueItemNotFound = () => error('QUEUE_ITEM_NOT_FOUND', HttpStatus.NOT_FOUND);
/** FIL-01.3 */
export const queueNameTaken = () => error('QUEUE_NAME_TAKEN', HttpStatus.CONFLICT);
export const queueLimitReached = () => error('QUEUE_LIMIT_REACHED', HttpStatus.CONFLICT);
/** FIL-02.6 */
export const queueItemLimitReached = () => error('QUEUE_ITEM_LIMIT_REACHED', HttpStatus.CONFLICT);
/** "Adicionar à fila" com `removeSource` só move rascunho. */
export const queueSourceNotDraft = () => error('QUEUE_SOURCE_NOT_DRAFT', HttpStatus.CONFLICT);

/**
 * FIL-02.3: os problemas por rede, no formato do 422 `POST_VALIDATION_FAILED` do agendar. Sem conta
 * conectada, `targets` vem vazio e `reason` diz por quê.
 */
export const queueItemInvalid = (targets: TargetIssues[], reason?: 'NO_CONNECTED_ACCOUNT') =>
  error('QUEUE_ITEM_INVALID', HttpStatus.UNPROCESSABLE_ENTITY, { targets, ...(reason && { reason }) });
