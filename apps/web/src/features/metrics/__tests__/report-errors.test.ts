import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/http';
import { reportErrorMessage } from '../report-errors';

describe('[REL-02.4] mensagens de erro dos relatórios', () => {
  it('[REL-02.4] EXPORT_TOO_LARGE pede um período menor', () => {
    expect(reportErrorMessage(new ApiError(422, 'EXPORT_TOO_LARGE', 'x'))).toBe(
      'O período tem publicações demais para um arquivo. Escolha um período menor.',
    );
  });

  it('[REL-04.4] REPORT_NO_RECIPIENTS pede um e-mail de destino', () => {
    expect(reportErrorMessage(new ApiError(409, 'REPORT_NO_RECIPIENTS', 'x'))).toBe(
      'Cadastre ao menos um e-mail de destino antes de enviar o relatório.',
    );
  });

  it('[REL-05.3] outros códigos seguem a regra da agência', () => {
    expect(reportErrorMessage(new ApiError(429, 'RATE_LIMITED', 'x'))).toBe(
      'Muitas tentativas seguidas. Aguarde um instante.',
    );
    expect(reportErrorMessage(new Error('rede'))).toContain('Não foi possível falar com o servidor');
  });
});
