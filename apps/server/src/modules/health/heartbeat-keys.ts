/** Heartbeat do worker no Redis; `GET /health/worker` lê (mesmas regras do scheduler, FND-12.2). */
export const WORKER_HEARTBEAT_KEY = 'worker:heartbeat';
export const WORKER_HEARTBEAT_INTERVAL_MS = 15_000;
/** Mais velho que isso derruba o `/health/worker`. */
export const WORKER_HEARTBEAT_MAX_AGE_MS = 120_000;
