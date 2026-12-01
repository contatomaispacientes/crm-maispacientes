import type { Permission } from '@crmsociais/shared';
import { SetMetadata } from '@nestjs/common';

export const PERMISSION_METADATA = 'crm:permission';

/** A permissão que a rota exige, conferida pelo PermissionsGuard (FND-05.6). */
export const Requires = (permission: Permission) => SetMetadata(PERMISSION_METADATA, permission);
