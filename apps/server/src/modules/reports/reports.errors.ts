import { EXPORT_MAX_ROWS } from '@crmsociais/shared';
import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** REL-02.4: recorte acima de 10.000 linhas. */
export const exportTooLarge = (rows: number) =>
  new DomainException(
    'EXPORT_TOO_LARGE',
    `O período tem mais de ${EXPORT_MAX_ROWS.toLocaleString('pt-BR')} publicações. Escolha um período menor`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    { rows, maxRows: EXPORT_MAX_ROWS },
  );

/** REL-04.4: "Enviar agora" sem e-mails de destino configurados. */
export const reportNoRecipients = () =>
  new DomainException(
    'REPORT_NO_RECIPIENTS',
    'Cadastre ao menos um e-mail de destino antes de enviar o relatório',
    HttpStatus.CONFLICT,
  );
