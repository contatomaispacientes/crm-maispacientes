import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Saída do db-setup: meses usados e ids das contas da sub-conta principal. */
export const DATA_FILE = fileURLToPath(new URL('../.e2e-data.json', import.meta.url));

export interface E2EData {
  /** `AAAA-MM-01` do mês seguinte: criar, arrastar e volume. */
  monthA: string;
  /** `AAAA-MM-01` de daqui a dois meses: adiar em massa. */
  monthB: string;
  accounts: Record<'FACEBOOK' | 'INSTAGRAM' | 'TIKTOK' | 'YOUTUBE', string>;
}

export const readData = (): E2EData => JSON.parse(readFileSync(DATA_FILE, 'utf8')) as E2EData;
