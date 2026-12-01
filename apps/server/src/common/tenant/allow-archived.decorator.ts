import { SetMetadata } from '@nestjs/common';

export const ALLOW_ARCHIVED_METADATA = 'crm:allow-archived';

/** A única escrita que uma sub-conta arquivada aceita é a que a reativa (FND-04.4). */
export const AllowArchived = () => SetMetadata(ALLOW_ARCHIVED_METADATA, true);
