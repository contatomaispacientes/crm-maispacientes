import { SetMetadata } from '@nestjs/common';

export const IS_TOTP_SETUP_ALLOWED_METADATA = 'crm:allow-totp-setup';

/**
 * Libera a rota para o escopo `totp_setup` (FND-03.3). Só vale nas rotas da lista fechada do
 * design (Regra 1), conferida por test/security/public-routes.int-spec.ts.
 */
export const AllowTotpSetup = () => SetMetadata(IS_TOTP_SETUP_ALLOWED_METADATA, true);
