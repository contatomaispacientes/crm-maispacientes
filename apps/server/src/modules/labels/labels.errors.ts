import {
  LABEL_ERROR_MESSAGES,
  LABEL_ERROR_STATUS,
  type LabelErrorCode,
  TAGS_PER_POST_MESSAGE,
} from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

const error = (code: LabelErrorCode) =>
  new DomainException(code, LABEL_ERROR_MESSAGES[code], LABEL_ERROR_STATUS[code]);

/** CAT-06.2: inexistente ou de outra sub-conta, a mesma resposta. */
export const categoryNotFound = () => error('CATEGORY_NOT_FOUND');
export const tagNotFound = () => error('TAG_NOT_FOUND');
/** CAT-01.4 */
export const categoryNameTaken = () => error('CATEGORY_NAME_TAKEN');
export const categoryLimitReached = () => error('CATEGORY_LIMIT_REACHED');
/** Seção 3.3: marcar um post com categoria arquivada. */
export const categoryArchived = () => error('CATEGORY_ARCHIVED');
/** CAT-02.3 */
export const tagNameTaken = () => error('TAG_NAME_TAKEN');
export const tagLimitReached = () => error('TAG_LIMIT_REACHED');

/**
 * "Adicionar tags" deixaria o post com mais de 10 (CAT-02.3): na ação em massa vira a linha
 * `POST_TAG_LIMIT` do resultado (CAT-03.5).
 */
export const postTagLimit = () =>
  new DomainException('POST_TAG_LIMIT', TAGS_PER_POST_MESSAGE, HttpStatus.UNPROCESSABLE_ENTITY);
