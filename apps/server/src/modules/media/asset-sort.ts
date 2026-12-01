import type { AssetSort } from '@crmsociais/shared';
import type { Prisma } from '../../generated/prisma/client';

/** Cada valor do enum vira um orderBy fixo; nada do cliente vira nome de coluna (FND-08.2). */
export const ASSET_ORDER_BY: Record<AssetSort, Prisma.AssetOrderByWithRelationInput[]> = {
  created_desc: [{ createdAt: 'desc' }, { id: 'desc' }],
  created_asc: [{ createdAt: 'asc' }, { id: 'asc' }],
  name_asc: [{ fileName: 'asc' }, { id: 'asc' }],
  size_desc: [{ sizeBytes: 'desc' }, { id: 'desc' }],
};
