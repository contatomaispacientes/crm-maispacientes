import { APPROVAL_LINK_INVALID_MESSAGE, type ApprovalErrorCode } from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/**
 * Erros da spec 08 (seção 3.7). O conflito de versão (APR-03.6, "POST_CHANGED" no design) reusa
 * o código do motor: `postVersionConflict` (`POST_VERSION_CONFLICT`, 409) de `posts.errors.ts`.
 */
export { postVersionConflict as postChanged } from '../posts/posts.errors';

/** Modo `NONE` na sub-conta (APR-01.2). */
export const approvalDisabled = () =>
  new DomainException(
    'APPROVAL_DISABLED',
    'A aprovação está desligada nesta sub-conta',
    HttpStatus.CONFLICT,
  );

/** Ação fora da tabela da seção 3.2 para o status, o modo ou o papel. */
export const approvalInvalidTransition = () =>
  new DomainException(
    'APPROVAL_INVALID_TRANSITION',
    'Esta ação de aprovação não vale para o post agora. Abra de novo para ver o status atual',
    HttpStatus.CONFLICT,
  );

/** Erro da função `approvalTransition` como exceção da api. */
export const approvalTransitionError = (code: ApprovalErrorCode) =>
  code === 'APPROVAL_DISABLED' ? approvalDisabled() : approvalInvalidTransition();

/** Pedido de ajuste sem comentário (APR-02.2, APR-03.5). */
export const approvalCommentRequired = () =>
  new DomainException(
    'APPROVAL_COMMENT_REQUIRED',
    'Escreva o que precisa ser ajustado',
    HttpStatus.BAD_REQUEST,
  );

/** APR-03.7: inexistente, vencido ou revogado têm a mesma resposta. */
export const approvalLinkInvalid = () =>
  new DomainException('APPROVAL_LINK_INVALID', APPROVAL_LINK_INVALID_MESSAGE, HttpStatus.NOT_FOUND);

/** Link de outra sub-conta ou inexistente nas rotas internas (APR-06.2). */
export const approvalLinkNotFound = () =>
  new DomainException('APPROVAL_LINK_NOT_FOUND', 'Link de aprovação não encontrado', HttpStatus.NOT_FOUND);
