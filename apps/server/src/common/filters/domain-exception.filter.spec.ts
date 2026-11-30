import {
  type ArgumentsHost,
  BadRequestException,
  HttpStatus,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DomainException, DomainExceptionFilter } from './domain-exception.filter';

function run(exception: unknown) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  new DomainExceptionFilter().catch(exception, host);
  return { status: res.status.mock.calls[0]?.[0] as number, body: res.json.mock.calls[0]?.[0] as unknown };
}

describe('formato único de erro { error: { code, message, details? } }', () => {
  it('DomainException usa código, mensagem, status e detalhes próprios', () => {
    const out = run(
      new DomainException('LOCATION_ARCHIVED', 'Sub-conta arquivada', HttpStatus.CONFLICT, { id: 1 }),
    );
    expect(out).toEqual({
      status: 409,
      body: { error: { code: 'LOCATION_ARCHIVED', message: 'Sub-conta arquivada', details: { id: 1 } } },
    });
  });

  it('HttpException já no formato é repassada como está', () => {
    const payload = { error: { code: 'VALIDATION_ERROR', message: 'Dados inválidos', details: [] } };
    expect(run(new BadRequestException(payload))).toEqual({ status: 400, body: payload });
  });

  it('HttpException genérica ganha código padrão pelo status', () => {
    expect(run(new NotFoundException())).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Recurso não encontrado' } },
    });
    expect(run(new PayloadTooLargeException()).body).toEqual({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Requisição grande demais (máximo de 1 MB)' },
    });
  });

  it('erro inesperado vira 500 INTERNAL_ERROR sem vazar a mensagem interna', () => {
    const logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const out = run(new Error('falha ao conectar em postgresql://crm_app:senha@db'));
    expect(logError).toHaveBeenCalledOnce();
    logError.mockRestore();
    expect(out.status).toBe(500);
    expect(out.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Erro interno. Tente novamente.' },
    });
  });
});
