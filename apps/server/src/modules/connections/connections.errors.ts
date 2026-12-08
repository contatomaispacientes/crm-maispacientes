import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';

/** App da rede sem credenciais no ambiente (ex.: TikTok antes de o app existir). */
export const providerNotConfigured = () =>
  new DomainException(
    'PROVIDER_NOT_CONFIGURED',
    'Esta rede ainda não está disponível para conexão',
    HttpStatus.SERVICE_UNAVAILABLE,
  );
