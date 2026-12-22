import { HISTORY_ERROR_MESSAGES, type PostIssue, type PostTargetStatus } from '@crmsociais/shared';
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

/**
 * HIS-02.7 (spec 15, ADR-031): post importado da rede é somente leitura; só categoria e tags mudam.
 */
export const postNativeReadOnly = () =>
  new DomainException(
    'POST_NATIVE_READ_ONLY',
    HISTORY_ERROR_MESSAGES.POST_NATIVE_READ_ONLY,
    HttpStatus.CONFLICT,
  );

/**
 * HIS-02.7 (ADR-031): ponto único da regra. O `lockPost` do `PostsService` (toda escrita de conteúdo
 * e agenda), a aprovação, a fila ("Reaproveitar na fila") e o conector MCP chamam este helper.
 */
export function assertNotNative(post: { native: boolean }): void {
  if (post.native) throw postNativeReadOnly();
}

/** AGE-04.5 */
export const postNotDeletable = () =>
  new DomainException(
    'POST_NOT_DELETABLE',
    'Só dá para apagar rascunho, post cancelado ou já encerrado. Cancele o post antes',
    HttpStatus.CONFLICT,
  );

/** AGE-08.5: nova tentativa só de destino que falhou. */
export const notRetryable = () =>
  new DomainException(
    'POST_NOT_RETRYABLE',
    'Só dá para tentar de novo um destino que falhou',
    HttpStatus.CONFLICT,
  );

/** AGE-09.4: a decisão vale só para destino retido com o horário vencido. */
export const notOverdue = () =>
  new DomainException(
    'POST_NOT_RETRYABLE',
    'Este destino não está aguardando decisão sobre o horário vencido',
    HttpStatus.CONFLICT,
  );

export const forbidden = () =>
  new DomainException(DEFAULT_ERRORS[403]!.code, DEFAULT_ERRORS[403]!.message, HttpStatus.FORBIDDEN);

export const validationError = (message: string, details?: unknown) =>
  new DomainException(DEFAULT_ERRORS[400]!.code, message, HttpStatus.BAD_REQUEST, details);

/** AGE-03.2 */
export const scheduleInPast = () =>
  new DomainException(
    'SCHEDULE_IN_PAST',
    'Esse horário já passou. Escolha um horário futuro',
    HttpStatus.UNPROCESSABLE_ENTITY,
  );

/** AGE-03.2 */
export const scheduleTooFar = () =>
  new DomainException(
    'SCHEDULE_TOO_FAR',
    'Só dá para agendar até 365 dias à frente',
    HttpStatus.UNPROCESSABLE_ENTITY,
  );

export interface InactiveAccount {
  accountId: string;
  name: string;
  status: string;
}

/** AGE-03.3: quais contas precisam reconectar. */
export const accountNotActive = (accounts: InactiveAccount[]) =>
  new DomainException(
    'ACCOUNT_NOT_ACTIVE',
    'Reconecte as contas indicadas antes de agendar',
    HttpStatus.CONFLICT,
    { accounts },
  );

export interface TargetIssues {
  accountId: string;
  targetId?: string;
  issues: PostIssue[];
}

/** AGE-02.2: problemas por destino; nenhum destino foi agendado. */
export const postValidationFailed = (targets: TargetIssues[]) =>
  new DomainException(
    'POST_VALIDATION_FAILED',
    'O post não cabe em alguma das redes. Corrija os pontos indicados',
    HttpStatus.UNPROCESSABLE_ENTITY,
    { targets },
  );

/** CMP-10.4: "Adiar" num post sem horário (só rascunho); sai como linha de `BulkResult.failed`. */
export const postNotScheduled = () =>
  new DomainException(
    'POST_NOT_SCHEDULED',
    'Este post é um rascunho sem horário; não há o que adiar',
    HttpStatus.CONFLICT,
  );

/** CMP-10.5: nada muda. */
export const bulkTooLarge = (max: number) =>
  new DomainException(
    'BULK_TOO_LARGE',
    `Selecione no máximo ${max} posts por vez`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    { max },
  );

/** LOP-02.5: o post já é uma ocorrência de série. */
export const postAlreadyInSeries = () =>
  new DomainException(
    'POST_ALREADY_IN_SERIES',
    'Este post já faz parte de uma repetição',
    HttpStatus.CONFLICT,
  );

/** LOP-05.2: inexistente ou de outra sub-conta, a mesma resposta. */
export const seriesNotFound = () =>
  new DomainException('SERIES_NOT_FOUND', 'Repetição não encontrada', HttpStatus.NOT_FOUND);
