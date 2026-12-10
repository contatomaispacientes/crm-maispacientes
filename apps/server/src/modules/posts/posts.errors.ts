import type { PostTargetStatus } from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';

/** AGE-11.3: inexistente, apagado ou de outra sub-conta, a mesma resposta. */
export const postNotFound = () =>
  new DomainException('POST_NOT_FOUND', 'Post não encontrado', HttpStatus.NOT_FOUND);

/** AGE-01.2 */
export const socialAccountNotFound = () =>
  new DomainException(
    'SOCIAL_ACCOUNT_NOT_FOUND',
    'Uma das contas escolhidas não existe nesta sub-conta',
    HttpStatus.NOT_FOUND,
  );

/** AGE-01.2 */
export const duplicateTarget = () =>
  new DomainException(
    'DUPLICATE_TARGET',
    'A mesma conta aparece mais de uma vez no post',
    HttpStatus.BAD_REQUEST,
  );

/** AGE-01.3 */
export const postAssetNotFound = () =>
  new DomainException(
    'ASSET_NOT_FOUND',
    'Uma das mídias escolhidas não existe nesta sub-conta',
    HttpStatus.NOT_FOUND,
  );

/** AGE-01.3 */
export const assetNotReady = () =>
  new DomainException(
    'ASSET_NOT_READY',
    'Uma das mídias ainda está sendo enviada. Aguarde o envio terminar',
    HttpStatus.CONFLICT,
  );

export const postVersionConflict = () =>
  new DomainException(
    'POST_VERSION_CONFLICT',
    'Outra pessoa alterou este post. Abra de novo para ver a versão atual',
    HttpStatus.CONFLICT,
  );

export interface LockedTarget {
  targetId: string;
  accountId: string;
  status: PostTargetStatus;
}

/** AGE-04.2: o destino já saiu para publicação. */
export const postLocked = (targets: LockedTarget[]) =>
  new DomainException(
    'POST_LOCKED',
    'Parte do post já saiu para publicação e não pode mais ser alterada',
    HttpStatus.CONFLICT,
    { targets },
  );

/** AGE-04.5 */
export const postNotDeletable = () =>
  new DomainException(
    'POST_NOT_DELETABLE',
    'Só dá para apagar rascunho, post cancelado ou já encerrado. Cancele o post antes',
    HttpStatus.CONFLICT,
  );

export const forbidden = () =>
  new DomainException(DEFAULT_ERRORS[403]!.code, DEFAULT_ERRORS[403]!.message, HttpStatus.FORBIDDEN);

export const validationError = (message: string, details?: unknown) =>
  new DomainException(DEFAULT_ERRORS[400]!.code, message, HttpStatus.BAD_REQUEST, details);
