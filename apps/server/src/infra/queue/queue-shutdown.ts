import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Queue } from 'bullmq';

/**
 * Quanto o fechamento gracioso das filas pode esperar, contado da primeira fila a fechar, antes de
 * forçar a desconexão. O prazo é um só para todas: o Nest fecha os módulos em sequência, e um prazo
 * por fila somaria vários com o Redis fora.
 */
export const QUEUE_CLOSE_TIMEOUT_MS = 5_000;
/** Depois de forçar, quanto ainda se espera a desconexão e o fechamento original terminarem. */
export const QUEUE_FORCE_WAIT_MS = 1_000;

type Closable = Queue & { onApplicationShutdown?: (signal?: string) => Promise<unknown> };

const settle = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise.then(
      () => 'done' as const,
      () => 'done' as const,
    ),
    new Promise<'timeout'>((resolve) => setTimeout(resolve, ms, 'timeout').unref()),
  ]);

/**
 * Prazo para o fechamento das filas do BullMQ. Com o Redis fora, o `quit()` que o `Queue.close()`
 * manda entra na fila offline do ioredis atrás de algum comando pendente e espera para sempre por
 * uma reconexão: o processo não termina. Passado o prazo, desconecta à força (os comandos
 * pendentes são rejeitados, e quem enfileirou já trata a falha).
 */
@Injectable()
export class QueueShutdownGuard implements OnApplicationBootstrap {
  private readonly logger = new Logger('QueueShutdown');
  /** Fim do prazo comum, fixado quando a primeira fila começa a fechar. */
  private deadline: number | null = null;

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    for (const wrapper of this.discovery.getProviders()) {
      const queue = wrapper.instance as Closable | undefined;
      if (!(queue instanceof Queue) || typeof queue.onApplicationShutdown !== 'function') continue;
      const original = queue.onApplicationShutdown.bind(queue);
      queue.onApplicationShutdown = async (signal?: string) => {
        this.deadline ??= Date.now() + QUEUE_CLOSE_TIMEOUT_MS;
        const closing = original(signal);
        const left = Math.max(0, this.deadline - Date.now());
        if ((await settle(closing, left)) === 'done') return closing;
        this.logger.warn({ msg: 'queue_close_timeout', queue: queue.name });
        await settle(queue.disconnect(), QUEUE_FORCE_WAIT_MS);
        await settle(closing, QUEUE_FORCE_WAIT_MS);
      };
    }
  }
}

@Module({ imports: [DiscoveryModule], providers: [QueueShutdownGuard] })
export class QueueShutdownModule {}
