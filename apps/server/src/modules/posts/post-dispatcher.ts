import { Injectable } from '@nestjs/common';

/**
 * Despacho imediato dos destinos que vencem em até 10 min (Regra 2.6, AGE-06.3). O dispatcher do
 * scheduler continua pegando tudo no ciclo de 5 s; `kick` só adianta.
 */
export abstract class PostDispatcher {
  abstract kick(locationId: string, targetIds: string[]): Promise<void>;
}

/** Sem efeito até o dispatcher existir (tarefa 7): o ciclo do scheduler cobre os mesmos destinos. */
@Injectable()
export class NoopPostDispatcher extends PostDispatcher {
  kick(): Promise<void> {
    return Promise.resolve();
  }
}
