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
