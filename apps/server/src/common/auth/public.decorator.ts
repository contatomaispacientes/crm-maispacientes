import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_METADATA = 'crm:public';

/**
 * Libera a rota de autenticação (FND-02.6). Só vale nas rotas da lista fechada do design
 * (Regra 12), conferida por test/security/public-routes.int-spec.ts.
 */
export const Public = () => SetMetadata(IS_PUBLIC_METADATA, true);
