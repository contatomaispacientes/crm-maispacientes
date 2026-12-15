import { agencyErrorMessage } from '@/lib/agency-errors';
import { ApiError } from '@/lib/http';

/** Códigos da spec 07 (seção 3.7), em pt-BR para a tela. */
const MESSAGES: Record<string, string> = {
  EXPORT_TOO_LARGE: 'O período tem publicações demais para um arquivo. Escolha um período menor.',
  REPORT_NO_RECIPIENTS: 'Cadastre ao menos um e-mail de destino antes de enviar o relatório.',
};

/** Texto de um erro das rotas de exportação e relatório. Sem entrada própria, vale a regra da agência. */
export function reportErrorMessage(error: unknown): string {
  if (error instanceof ApiError && MESSAGES[error.code]) return MESSAGES[error.code]!;
  return agencyErrorMessage(error);
}
