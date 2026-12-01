import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';

/** FND-05.3: a mesma resposta para inexistente, expirado e usado. */
export const inviteInvalid = () =>
  new DomainException('INVITE_INVALID', 'Convite inválido ou expirado', HttpStatus.BAD_REQUEST);

/** FND-05.10 */
export const passwordPolicy = (reasons: string[], message: string) =>
  new DomainException('PASSWORD_POLICY', message, HttpStatus.BAD_REQUEST, { reasons });

export const emailInUse = () =>
  new DomainException('EMAIL_IN_USE', 'Já existe um usuário com este e-mail', HttpStatus.CONFLICT);

export const inviteNotPending = () =>
  new DomainException('INVITE_NOT_PENDING', 'Este usuário não tem convite pendente', HttpStatus.CONFLICT);

/** O usuário foi gravado, mas o e-mail não entrou na fila: o reenvio resolve. */
export const inviteNotQueued = () =>
  new DomainException(
    DEFAULT_ERRORS[503]!.code,
    'O convite foi salvo, mas o e-mail não saiu. Use "Reenviar convite".',
    HttpStatus.SERVICE_UNAVAILABLE,
  );

/** FND-05.8 */
export const lastOwner = () =>
  new DomainException('LAST_OWNER', 'A agência precisa de pelo menos um dono ativo', HttpStatus.CONFLICT);

export const forbidden = () =>
  new DomainException(DEFAULT_ERRORS[403]!.code, DEFAULT_ERRORS[403]!.message, HttpStatus.FORBIDDEN);

/** Usuário inexistente ou de outra agência: a mesma resposta. */
export const userNotFound = () =>
  new DomainException(DEFAULT_ERRORS[404]!.code, DEFAULT_ERRORS[404]!.message, HttpStatus.NOT_FOUND);
