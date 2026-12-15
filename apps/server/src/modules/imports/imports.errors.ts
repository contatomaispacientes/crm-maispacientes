import type { ImportPreviewRow } from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** LOP-05.2: inexistente ou de outra sub-conta, a mesma resposta. */
export const importNotFound = () =>
  new DomainException('IMPORT_NOT_FOUND', 'Importação não encontrada', HttpStatus.NOT_FOUND);

/** LOP-04.6 */
export const importAlreadyUndone = () =>
  new DomainException('IMPORT_ALREADY_UNDONE', 'Esta importação já foi desfeita', HttpStatus.CONFLICT);

/** LOP-04.4: a confirmação revalida; nenhuma linha inválida entra. */
export const importInvalidRows = (rows: ImportPreviewRow[]) =>
  new DomainException(
    'IMPORT_INVALID_ROWS',
    'Há linhas com erro. Corrija a planilha e envie de novo',
    HttpStatus.UNPROCESSABLE_ENTITY,
    { rows },
  );
