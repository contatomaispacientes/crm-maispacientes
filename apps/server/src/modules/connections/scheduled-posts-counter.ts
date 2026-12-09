import { Injectable } from '@nestjs/common';

/**
 * Posts futuros agendados para uma conta, mostrados antes de desconectar (CON-08.1).
 * A spec 02 (motor de agendamento) dá a implementação de verdade; até lá a contagem é 0.
 */
export abstract class ScheduledPostsCounter {
  abstract countFor(locationId: string, accountId: string): Promise<number>;
}

@Injectable()
export class NoScheduledPostsCounter extends ScheduledPostsCounter {
  async countFor(): Promise<number> {
    return 0;
  }
}
