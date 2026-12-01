import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../filters/domain-exception.filter';

export const unauthorized = () =>
  new DomainException(DEFAULT_ERRORS[401]!.code, DEFAULT_ERRORS[401]!.message, HttpStatus.UNAUTHORIZED);

/** FND-03.3: a sessão de configuração não alcança o resto da api. */
export const totpSetupRequired = () =>
  new DomainException(
    'TOTP_SETUP_REQUIRED',
    'Configure a verificação em duas etapas para continuar',
    HttpStatus.FORBIDDEN,
  );
