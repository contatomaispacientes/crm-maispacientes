import { HISTORY_ERROR_MESSAGES, HISTORY_ERROR_STATUS, type HistoryErrorCode } from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

const historyError = (code: HistoryErrorCode) =>
  new DomainException(code, HISTORY_ERROR_MESSAGES[code], HISTORY_ERROR_STATUS[code]);

/** HIS-01.4 */
export const historyImportRunning = () => historyError('HISTORY_IMPORT_RUNNING');
/** HIS-05.2: inexistente ou de outra sub-conta, a mesma resposta. */
export const historyImportNotFound = () => historyError('HISTORY_IMPORT_NOT_FOUND');
/** HIS-01.1 */
export const accountNotActive = () => historyError('ACCOUNT_NOT_ACTIVE');

/** HIS-05.2: conta de outra sub-conta, a mesma resposta da inexistente. */
export const historyAccountNotFound = () =>
  new DomainException(
    'SOCIAL_ACCOUNT_NOT_FOUND',
    'Conta não encontrada nesta sub-conta',
    HttpStatus.NOT_FOUND,
  );
