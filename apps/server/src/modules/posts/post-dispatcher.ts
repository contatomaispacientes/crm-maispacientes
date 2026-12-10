import { Injectable } from '@nestjs/common';
import { tenantContext } from '../../common/tenant/tenant-context';
import { DispatchService } from './dispatch.service';

/**
 * Despacho imediato dos destinos que vencem em até 10 min (Regra 2.6, AGE-06.3). O dispatcher do
 * scheduler continua pegando tudo no ciclo de 5 s; `kick` só adianta.
 */
export abstract class PostDispatcher {
  abstract kick(locationId: string, targetIds: string[]): Promise<void>;
}

/**
 * Na api, no contexto da requisição: reserva e enfileira já o que vence em até 60 s (publicar
 * agora). A preparação aos 10 min entra com o job `prepare` (tarefa 8).
 */
@Injectable()
export class ApiPostDispatcher extends PostDispatcher {
  constructor(private readonly dispatch: DispatchService) {
    super();
  }

  async kick(locationId: string, targetIds: string[]): Promise<void> {
    if (tenantContext.get().locationId !== locationId) {
      throw new Error('kick fora do contexto da sub-conta');
    }
    await this.dispatch.reserve(targetIds);
  }
}
