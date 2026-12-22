/**
 * Limites de entrada nomeados (ADR-003, FND-07.1). A API registra um throttler por nome;
 * `key` documenta o rastreador que cada um usa (implementado em common/throttling/trackers.ts).
 */
export const RATE_LIMITS = deepFreeze({
  anonymous: { limit: 60, ttlMs: 60_000, key: 'ip' },
  authenticated: { limit: 300, ttlMs: 60_000, key: 'user' },
  auth: { limit: 5, ttlMs: 60_000, key: 'ip+email' },
  invite: { limit: 5, ttlMs: 900_000, key: 'ip+token' },
  upload: { limit: 60, ttlMs: 60_000, key: 'user+location' },
  oauth: { limit: 20, ttlMs: 60_000, key: 'ip+user' },
  connect_invite: { limit: 30, ttlMs: 900_000, key: 'ip' },
  posts_write: { limit: 120, ttlMs: 60_000, key: 'user+location' },
  posts_bulk: { limit: 10, ttlMs: 60_000, key: 'user+location' },
  metrics_read: { limit: 120, ttlMs: 60_000, key: 'user+location' },
  imports: { limit: 10, ttlMs: 60_000, key: 'user+location' },
  agency_overview: { limit: 30, ttlMs: 60_000, key: 'user' },
  exports: { limit: 10, ttlMs: 60_000, key: 'user+location' },
  reports: { limit: 10, ttlMs: 60_000, key: 'user+location' },
  approval_public: { limit: 60, ttlMs: 60_000, key: 'ip+token' },
  notifications_read: { limit: 120, ttlMs: 60_000, key: 'user' },
  notifications_write: { limit: 60, ttlMs: 60_000, key: 'user' },
  // Spec 14 (MCP-05.3): `authorization` = id da autorização do conector (CLS do McpTokenGuard).
  mcp_tools: { limit: 60, ttlMs: 60_000, key: 'authorization' },
  mcp_media: { limit: 30, ttlMs: 3_600_000, key: 'authorization' },
  mcp_token: { limit: 30, ttlMs: 60_000, key: 'ip' },
  mcp_register: { limit: 10, ttlMs: 3_600_000, key: 'ip' },
  mcp_authorize: { limit: 30, ttlMs: 60_000, key: 'ip' },
  // Spec 15 (HIS-05.4): "Importar todas" conta 1.
  history_import: { limit: 10, ttlMs: 3_600_000, key: 'user' },
} as const);

export type RateLimitName = keyof typeof RATE_LIMITS;

function deepFreeze<T extends Record<string, object>>(value: T): T {
  for (const entry of Object.values(value)) Object.freeze(entry);
  return Object.freeze(value);
}
