import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../filters/domain-exception.filter';

/** FND-06.2: a mesma resposta para inexistente e sem acesso; não revela que a sub-conta existe. */
export const locationNotFound = () =>
  new DomainException('LOCATION_NOT_FOUND', 'Sub-conta não encontrada', HttpStatus.NOT_FOUND);

/** FND-04.4 */
export const locationArchived = () =>
  new DomainException(
    'LOCATION_ARCHIVED',
    'Esta sub-conta está arquivada. Reative-a para fazer alterações.',
    HttpStatus.CONFLICT,
  );
