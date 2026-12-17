/** Chaves do scheduler no Redis (design, Regra 9). O `/health/scheduler` lê o heartbeat. */
export const LOCK_KEY = 'scheduler:lock';
export const HEARTBEAT_KEY = 'scheduler:heartbeat';
export const cleanupDoneKey = (day: string) => `scheduler:cleanup:${day}`;
/** Varredura das conexões a cada 10 min (design da spec 01, "Jobs e eventos"). */
export const socialSweepKey = (bucket: number) => `scheduler:social-sweep:${bucket}`;
/** Verificação diária das contas conectadas. */
export const socialHealthKey = (day: string) => `scheduler:social-health:${day}`;
/** Varredura das coletas de métricas a cada 5 min (spec 04, 4.5). */
export const metricsSweepKey = (bucket: number) => `scheduler:metrics-sweep:${bucket}`;
/** Varredura das séries uma vez por hora (spec 06, 3.4); `hour` = horas desde a época, em UTC. */
export const seriesSweepKey = (hour: number) => `scheduler:series-sweep:${hour}`;
/** Varredura das filas evergreen uma vez por hora (spec 11, 3.4); `hour` como acima. */
export const queuesSweepKey = (hour: number) => `scheduler:queues-sweep:${hour}`;
/** Varredura do envio mensal dos relatórios uma vez por hora (spec 07, 3.6); `hour` como acima. */
export const reportsSweepKey = (hour: number) => `scheduler:reports-sweep:${hour}`;
/** Varredura dos alertas uma vez por hora (spec 13, 3.5); `hour` como acima. */
export const alertsSweepKey = (hour: number) => `scheduler:alerts-sweep:${hour}`;
/** Limpeza diária das notificações com mais de 90 dias (spec 09, 3.4). */
export const notificationsCleanupKey = (day: string) => `scheduler:notifications-cleanup:${day}`;

export const LOCK_TTL_MS = 60_000;
/** Com a trava: renova e grava o heartbeat (FND-12.3 pede no máximo 30 s). */
export const HEARTBEAT_INTERVAL_MS = 15_000;
/** Sem a trava: tenta de novo. */
export const STANDBY_INTERVAL_MS = 30_000;
/** Heartbeat mais velho que isso derruba o health (FND-12.2). */
export const HEARTBEAT_MAX_AGE_MS = 120_000;
