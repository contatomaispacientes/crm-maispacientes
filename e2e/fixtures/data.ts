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
  /**
   * Sub-conta de categorias e tags (spec 12): dois posts agendados no mês A sem marcação (`marked`
   * recebe categoria e tag no composer; `other` fica de fora do filtro) e a categoria do post
   * publicado com métricas, que alimenta o "Desempenho por".
   */
  labels: {
    marked: { id: string; caption: string };
    other: { id: string; caption: string };
    publishedCategory: string;
  };
  /**
   * Sub-conta do histórico (spec 15): o Instagram com grant, o post já publicado pelo CRM (mesmo id
   * da rede de um nativo) e os posts nativos que o worker do E2E põe no adapter falso.
   */
  history: {
    accountId: string;
    accountName: string;
    systemCaption: string;
    natives: E2ENativePost[];
  };
  /**
   * Sub-conta da colaboração (spec 16): o Instagram com grant e o @ dele (recusado como colaborador),
   * a foto da biblioteca e o post agendado sem colaboradores.
   */
  collab: {
    accountName: string;
    username: string;
    assetName: string;
    plainCaption: string;
  };
}

/** Post nativo do adapter falso, em JSON (`publishedAt` em ISO). */
export interface E2ENativePost {
  externalId: string;
  publishedAt: string;
  caption: string;
  format: string;
  permalink: string | null;
  coverUrl: null;
  metrics: null;
}

export const readData = (): E2EData => JSON.parse(readFileSync(DATA_FILE, 'utf8')) as E2EData;
