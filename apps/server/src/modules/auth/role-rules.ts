import type { AgencyRole } from '@crmsociais/shared';

/** Quem alcança todos os clientes precisa do segundo fator (FND-03.3). */
export const requiresTotp = (role: AgencyRole) => role !== 'MEMBER';
