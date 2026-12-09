import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** App da rede sem credenciais no ambiente (ex.: TikTok antes de o app existir). */
export const providerNotConfigured = () =>
  new DomainException(
    'PROVIDER_NOT_CONFIGURED',
    'Esta rede ainda não está disponível para conexão',
    HttpStatus.SERVICE_UNAVAILABLE,
  );

/** CON-10.4, CON-10.5: a mesma mensagem para inexistente, vencido, revogado e sub-conta arquivada. */
export const inviteInvalid = () =>
  new DomainException(
    'INVITE_INVALID',
    'Este link não é válido. Peça um novo link à agência.',
    HttpStatus.BAD_REQUEST,
  );

/** CON-10.2: provedor que não atende nenhuma rede liberada no convite. */
export const platformNotInInvite = () =>
  new DomainException(
    'PLATFORM_NOT_IN_INVITE',
    'Esta rede não está liberada neste convite',
    HttpStatus.BAD_REQUEST,
  );
