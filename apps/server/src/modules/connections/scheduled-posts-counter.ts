/**
 * Posts futuros agendados para uma conta, mostrados antes de desconectar (CON-08.1).
 * A implementação é da spec 02 (`posts/posts-counter.ts`, AGE-09.5).
 */
export abstract class ScheduledPostsCounter {
  abstract countFor(locationId: string, accountId: string): Promise<number>;
}
