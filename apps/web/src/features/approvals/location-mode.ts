import type { ApprovalMode, LocationDetailDto } from '@crmsociais/shared';

/** Modo de aprovação da sub-conta aberta (APR-01.1); sem sub-conta carregada, vale `NONE`. */
export function locationApprovalMode(location: LocationDetailDto | null | undefined): ApprovalMode {
  return location?.approvalMode ?? 'NONE';
}
