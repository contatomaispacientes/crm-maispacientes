import { type ArgumentMetadata, BadRequestException, type PipeTransform } from '@nestjs/common';
import type { ZodError, ZodType } from 'zod';

/**
 * Valida parâmetros, query ou corpo com um schema do `@crmsociais/shared` (FND-08.1).
 * Uso: `@Body(new ZodValidationPipe(LocationCreateSchema))`. Os detalhes trazem o campo e a
 * mensagem, nunca o valor enviado.
 */
export class ZodValidationPipe<T extends ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}

  transform(value: unknown, _metadata: ArgumentMetadata): ReturnType<T['parse']> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data as ReturnType<T['parse']>;
    throw new BadRequestException({
      error: { code: 'VALIDATION_ERROR', message: 'Dados inválidos', details: formatIssues(result.error) },
    });
  }
}

function formatIssues(error: ZodError) {
  return error.issues.map((issue) => {
    const keys = 'keys' in issue && Array.isArray(issue.keys) ? issue.keys.map(String) : [];
    const path = [...issue.path.map(String), ...(keys.length === 1 ? keys : [])].join('.');
    return { path, message: keys.length > 1 ? `${issue.message}: ${keys.join(', ')}` : issue.message };
  });
}
