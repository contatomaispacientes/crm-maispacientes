import { describe, expect, it } from 'vitest';
import {
  approvalCommentRequired,
  approvalDisabled,
  approvalInvalidTransition,
  approvalLinkInvalid,
  approvalLinkNotFound,
  approvalTransitionError,
  postChanged,
} from './approvals.errors';

describe('[APR-03.7] erros da aprovação', () => {
  it('[APR-01.2] códigos e status HTTP da seção 3.7', () => {
    expect([approvalDisabled().code, approvalDisabled().httpStatus]).toEqual(['APPROVAL_DISABLED', 409]);
    expect([approvalInvalidTransition().code, approvalInvalidTransition().httpStatus]).toEqual([
      'APPROVAL_INVALID_TRANSITION',
      409,
    ]);
    expect([approvalCommentRequired().code, approvalCommentRequired().httpStatus]).toEqual([
      'APPROVAL_COMMENT_REQUIRED',
      400,
    ]);
    expect([approvalLinkNotFound().code, approvalLinkNotFound().httpStatus]).toEqual([
      'APPROVAL_LINK_NOT_FOUND',
      404,
    ]);
    expect(approvalTransitionError('APPROVAL_DISABLED').code).toBe('APPROVAL_DISABLED');
    expect(approvalTransitionError('APPROVAL_INVALID_TRANSITION').code).toBe('APPROVAL_INVALID_TRANSITION');
  });

  it('[APR-03.7] link inválido: 404 com a mensagem única', () => {
    const error = approvalLinkInvalid();
    expect([error.code, error.httpStatus]).toEqual(['APPROVAL_LINK_INVALID', 404]);
    expect(error.message).toBe('Este link não é mais válido. Peça um novo à agência.');
  });

  it('[APR-03.6] post mudou: reusa o conflito de versão do motor', () => {
    expect([postChanged().code, postChanged().httpStatus]).toEqual(['POST_VERSION_CONFLICT', 409]);
  });
});
