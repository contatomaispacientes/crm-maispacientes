import type { ApprovalMode, LocationDetailDto } from '@crmsociais/shared';

/**
 * Modo de aprovação da sub-conta aberta (APR-01.1). O `LocationDetailDto` do shared ainda não
 * declara o campo: a api da tarefa 3 o devolve em `GET /locations/:id`. Sem o campo, vale `NONE`.
 */
export function locationApprovalMode(location: LocationDetailDto | null | undefined): ApprovalMode {
  return (
    (location as (LocationDetailDto & { approvalMode?: ApprovalMode }) | null | undefined)?.approvalMode ??
    'NONE'
  );
}
