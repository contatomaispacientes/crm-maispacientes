import { z } from '../zod.js';

/** O Postgres não aceita o byte nulo em colunas de texto: recusar na borda evita erro de banco (FND-08.4). */
const hasNoNullByte = (value: string) => !value.includes('\u0000');
const NULL_BYTE_ERROR = { error: 'Contém um caractere inválido' };

/** Texto livre com trim, tamanho limitado e sem byte nulo. */
export const safeText = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine(hasNoNullByte, NULL_BYTE_ERROR);

export const EmailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const UuidSchema = z.uuid();
export const PersonNameSchema = safeText(2, 120);

/** Busca é sempre tratada como texto literal pelo servidor; nunca vira identificador (FND-08.2). */
export const SearchSchema = z.string().trim().max(100).refine(hasNoNullByte, NULL_BYTE_ERROR).optional();

export const paginationShape = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
export const PaginationSchema = z.strictObject(paginationShape);
export type Pagination = z.infer<typeof PaginationSchema>;

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/** Para PATCH: pelo menos um campo com valor. */
export const hasSomeValue = (value: Record<string, unknown>) =>
  Object.values(value).some((field) => field !== undefined);
export const EMPTY_UPDATE_ERROR = { error: 'Informe ao menos um campo para alterar' };
