import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** FND-02.2: a mesma resposta para senha errada, conta inexistente, inativa ou convite pendente. */
export const invalidCredentials = () =>
  new DomainException('INVALID_CREDENTIALS', 'E-mail ou senha inválidos', HttpStatus.UNAUTHORIZED);

/** FND-02.5 */
export const accountLocked = (retryAfterMinutes: number) =>
  new DomainException(
    'ACCOUNT_LOCKED',
    `Muitas tentativas erradas. Tente de novo em ${retryAfterMinutes} ${retryAfterMinutes === 1 ? 'minuto' : 'minutos'}.`,
    HttpStatus.TOO_MANY_REQUESTS,
    { retryAfterMinutes },
  );

/** FND-03.2 e FND-03.4: errado, fora da janela ou já usado. */
export const totpInvalid = () =>
  new DomainException('TOTP_INVALID', 'Código inválido ou já usado', HttpStatus.UNAUTHORIZED);

const totpConflict = (code: string, message: string) =>
  new DomainException(code, message, HttpStatus.CONFLICT);

export const totpAlreadyEnabled = () =>
  totpConflict('TOTP_ALREADY_ENABLED', 'A verificação em duas etapas já está ativa');

export const totpSetupMissing = () =>
  totpConflict('TOTP_SETUP_MISSING', 'Comece a configuração de novo para gerar o QR code');

export const totpNotEnabled = () =>
  totpConflict('TOTP_NOT_ENABLED', 'A verificação em duas etapas não está ativa');

/** FND-03.3 */
export const totpRequiredForRole = () =>
  totpConflict('TOTP_REQUIRED_FOR_ROLE', 'Para o seu papel a verificação em duas etapas é obrigatória');
