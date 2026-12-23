import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client';
import { superClient } from '../db';

/**
 * Tabelas com agency_id/location_id que, por decisão registrada, ficam SEM RLS (classe Sistema
 * do data-model.md). Acrescentar uma tabela aqui exige justificativa no data-model.md.
 */
const SYSTEM_TABLES_WITHOUT_RLS: Record<string, string> = {
  users: 'o login precisa achar o usuário antes de saber a agência; services filtram por agency_id',
  // Spec 14: achados pelo HMAC antes de saber a agência; o agency_id (FK composta com a
  // autorização) só serve para o guard entrar no contexto da agência. Só o módulo mcp-auth lê.
  mcp_auth_codes: 'código do OAuth achado pelo HMAC na troca por token, antes de saber a agência',
  mcp_tokens: 'token do conector achado pelo HMAC em cada chamada, antes de saber a agência',
};

interface TableInfo {
  table: string;
  rls: boolean;
  forced: boolean;
  policies: number;
}

let su: PrismaClient;
let tables: TableInfo[];

beforeAll(async () => {
  su = superClient();
  tables = await su.$queryRaw<TableInfo[]>`
    SELECT c.relname AS "table",
           c.relrowsecurity AS rls,
           c.relforcerowsecurity AS forced,
           (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind = 'r'
       AND (c.relname = 'agencies' OR EXISTS (
             SELECT 1 FROM information_schema.columns col
              WHERE col.table_schema = 'public' AND col.table_name = c.relname
                AND col.column_name IN ('agency_id', 'location_id')))
     ORDER BY 1`;
});

afterAll(async () => {
  await su.$disconnect();
});

describe('[FND-06.4] toda tabela com tenant tem RLS forçado', () => {
  it('[FND-06.4] cada tabela com agency_id/location_id tem RLS + FORCE + política, ou está na lista justificada', () => {
    const missing = tables
      .filter((t) => !(t.table in SYSTEM_TABLES_WITHOUT_RLS))
      .filter((t) => !(t.rls && t.forced && t.policies > 0))
      .map((t) => t.table);
    expect(missing).toEqual([]);
  });

  it('[FND-06.4] as tabelas de tenant conhecidas estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(
      expect.arrayContaining(['agencies', 'assets', 'audit_logs', 'location_users', 'locations']),
    );
  });

  it('[CON-11.4] as tabelas de conexões estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(
      expect.arrayContaining([
        'social_account_claims',
        'social_account_notices',
        'social_accounts',
        'social_connect_invites',
        'social_grants',
      ]),
    );
  });

  it('[AGE-NF7] as tabelas do motor de agendamento estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['post_media', 'post_targets', 'posts']));
  });

  it('[CMP-NF4] a tabela do primeiro comentário está coberta', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toContain('post_comments');
  });

  it('[MET-08.2] as tabelas de métricas estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(
      expect.arrayContaining([
        'account_metrics_daily',
        'metric_syncs',
        'post_metric_snapshots',
        'post_metrics',
      ]),
    );
  });

  it('[LOP-05.2] as tabelas de séries e importações estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['post_imports', 'post_series']));
  });

  it('[REL-05.2] as tabelas de relatórios estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['report_deliveries', 'report_settings']));
  });

  it('[APR-06.2] as tabelas de aprovação estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['approval_links', 'post_approval_events']));
  });

  it('[NOT-05.2] as tabelas de notificações estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['notification_preferences', 'notifications']));
  });

  it('[FIL-05.2] as tabelas de filas estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['content_queue_items', 'content_queues']));
  });

  it('[CAT-06.2] as tabelas de categorias e tags estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['post_categories', 'post_tag_links', 'post_tags']));
  });

  it('[MTA-04.2] as tabelas de metas e alertas estão cobertas', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toEqual(expect.arrayContaining(['location_alert_settings', 'location_goals']));
  });

  it('[MCP-05.1] a autorização do conector está coberta', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toContain('mcp_authorizations');
  });

  it('[HIS-05.2] a tabela de importações do histórico está coberta', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toContain('history_imports');
  });

  it('[COL-06.3] a tabela de convites de colaboração está coberta', () => {
    const covered = tables.filter((t) => t.rls && t.forced && t.policies > 0).map((t) => t.table);
    expect(covered).toContain('post_collaborators');
  });

  it('[FND-06.4] a lista de exceções não esconde tabela que já tem RLS (lista sempre honesta)', () => {
    for (const name of Object.keys(SYSTEM_TABLES_WITHOUT_RLS)) {
      const info = tables.find((t) => t.table === name);
      expect(info, `${name} não existe mais: tire da lista`).toBeDefined();
      expect(info?.rls, `${name} já tem RLS: tire da lista`).toBe(false);
    }
  });
});
