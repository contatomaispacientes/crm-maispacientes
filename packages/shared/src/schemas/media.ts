import { z } from '../zod.js';
import { type AssetKind, AssetKindEnum, type AssetStatus } from '../enums.js';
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

/** Um item da biblioteca como a API devolve. */
export interface AssetDto {
  id: string;
  kind: AssetKind;
  fileName: string;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  status: AssetStatus;
  /** URL pública do bucket de mídia (FND-09.6). Só responde depois do envio. */
  publicUrl: string;
  createdBy: string;
  createdAt: string;
}

/** `POST .../assets/uploads`: para onde e como enviar o arquivo (FND-09.1). */
export interface AssetUploadDto {
  assetId: string;
  uploadUrl: string;
  /** Cabeçalhos que o PUT precisa mandar; o Content-Length quem põe é o próprio cliente HTTP. */
  requiredHeaders: Record<string, string>;
  expiresAt: string;
}
