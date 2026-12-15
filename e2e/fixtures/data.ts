import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Saída do db-setup: meses usados, ids das contas da sub-conta principal e posts da aprovação. */
export const DATA_FILE = fileURLToPath(new URL('../.e2e-data.json', import.meta.url));

export interface E2EData {
  /** `AAAA-MM-01` do mês seguinte: criar, arrastar e volume. */
  monthA: string;
  /** `AAAA-MM-01` de daqui a dois meses: adiar em massa. */
  monthB: string;
  accounts: Record<'FACEBOOK' | 'INSTAGRAM' | 'TIKTOK' | 'YOUTUBE', string>;
  /** Posts agendados no mês A da sub-conta da aprovação, que o link leva ao cliente (spec 08). */
  approvalPosts: { approve: { id: string; caption: string }; changes: { id: string; caption: string } };
  /** Post agendado no mês B da sub-conta da aprovação, para o pedido de ajuste do cliente (spec 09). */
  notifyPost: { id: string; caption: string };
}

export const readData = (): E2EData => JSON.parse(readFileSync(DATA_FILE, 'utf8')) as E2EData;
