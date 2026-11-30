import { z } from '../zod.js';
import { AssetKindEnum } from '../enums.js';
import { paginationShape, safeText, SearchSchema } from './common.js';

/** Tipo e tamanho são conferidos por checkUpload (media-limits.ts) depois do schema. */
export const AssetUploadSchema = z.strictObject({
  fileName: safeText(1, 200),
  mime: z.string().max(100),
  sizeBytes: z.number().int().positive(),
});
export type AssetUploadInput = z.infer<typeof AssetUploadSchema>;

/** Ordenação só de lista fechada; o servidor traduz para um orderBy fixo (FND-08.2). */
export const AssetSortEnum = z.enum(['created_desc', 'created_asc', 'name_asc', 'size_desc']);
export type AssetSort = z.infer<typeof AssetSortEnum>;

export const AssetListQuerySchema = z.strictObject({
  ...paginationShape,
  kind: AssetKindEnum.optional(),
  search: SearchSchema,
  sort: AssetSortEnum.default('created_desc'),
});
export type AssetListQuery = z.infer<typeof AssetListQuerySchema>;
