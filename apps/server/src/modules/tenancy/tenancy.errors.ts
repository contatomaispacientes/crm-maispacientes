import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';

/** FND-04.2 */
export const locationNameTaken = () =>
  new DomainException(
    'LOCATION_NAME_TAKEN',
    'Já existe uma sub-conta ativa com este nome',
    HttpStatus.CONFLICT,
  );

/** FND-05.5: OWNER e ADMIN já alcançam todas as sub-contas. */
export const memberOnly = () =>
  new DomainException(
    'MEMBER_ONLY',
    'Só usuários com papel de membro são vinculados a uma sub-conta',
    HttpStatus.CONFLICT,
  );

/** Usuário ou vínculo inexistente, ou de outra agência ou sub-conta: a mesma resposta (FND-06.3). */
export const memberNotFound = () =>
  new DomainException(DEFAULT_ERRORS[404]!.code, DEFAULT_ERRORS[404]!.message, HttpStatus.NOT_FOUND);
