import { BadRequestException } from '@nestjs/common';
import { LoginSchema } from '@crmsociais/shared';
import { describe, expect, it } from 'vitest';
import { ZodValidationPipe } from './zod-validation.pipe';

const pipe = new ZodValidationPipe(LoginSchema);
const metadata = { type: 'body' as const };

function errorBodyOf(value: unknown) {
  try {
    pipe.transform(value, metadata);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as {
      error: { code: string; message: string; details: { path: string; message: string }[] };
    };
  }
  throw new Error('esperava BadRequestException');
}

describe('[FND-08.1] ZodValidationPipe', () => {
  it('[FND-08.1] devolve o valor já normalizado pelo schema', () => {
    expect(pipe.transform({ email: ' Ana@Clinica.COM ', password: 'x' }, metadata)).toEqual({
      email: 'ana@clinica.com',
      password: 'x',
    });
  });

  it('[FND-08.1] entrada inválida → 400 VALIDATION_ERROR com campo e mensagem em pt-BR', () => {
    const body = errorBodyOf({ email: 'não-é-email', password: '' });
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toBe('Dados inválidos');
    expect(body.error.details.map((d) => d.path).sort()).toEqual(['email', 'password']);
    expect(body.error.details.every((d) => d.message.length > 0)).toBe(true);
  });

  it('[FND-08.1] chave desconhecida é apontada nos detalhes', () => {
    const body = errorBodyOf({ email: 'ana@clinica.com', password: 'x', isAdmin: true });
    expect(JSON.stringify(body.error.details)).toContain('isAdmin');
  });

  it('[FND-08.1] os detalhes não repetem o valor enviado', () => {
    const body = errorBodyOf({ email: 'segredo-que-nao-e-email', password: 'x' });
    expect(JSON.stringify(body)).not.toContain('segredo-que-nao-e-email');
  });
});
