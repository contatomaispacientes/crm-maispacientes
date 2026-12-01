import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';

/** FND-05.8 */
export const lastOwner = () =>
  new DomainException('LAST_OWNER', 'A agência precisa de pelo menos um dono ativo', HttpStatus.CONFLICT);

export const forbidden = () =>
  new DomainException(DEFAULT_ERRORS[403]!.code, DEFAULT_ERRORS[403]!.message, HttpStatus.FORBIDDEN);

/** Usuário inexistente ou de outra agência: a mesma resposta. */
export const userNotFound = () =>
  new DomainException(DEFAULT_ERRORS[404]!.code, DEFAULT_ERRORS[404]!.message, HttpStatus.NOT_FOUND);
