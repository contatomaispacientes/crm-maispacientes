import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Queue } from 'bullmq';

/** Quanto o fechamento gracioso de uma fila pode esperar antes de forçar a desconexão. */
export const QUEUE_CLOSE_TIMEOUT_MS = 5_000;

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

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    for (const wrapper of this.discovery.getProviders()) {
      const queue = wrapper.instance as Closable | undefined;
      if (!(queue instanceof Queue) || typeof queue.onApplicationShutdown !== 'function') continue;
      const original = queue.onApplicationShutdown.bind(queue);
      queue.onApplicationShutdown = async (signal?: string) => {
        const closing = original(signal);
        if ((await settle(closing, QUEUE_CLOSE_TIMEOUT_MS)) === 'done') return closing;
        this.logger.warn({ msg: 'queue_close_timeout', queue: queue.name });
        await settle(queue.disconnect(), QUEUE_CLOSE_TIMEOUT_MS);
        await settle(closing, QUEUE_CLOSE_TIMEOUT_MS);
      };
    }
  }
}

@Module({ imports: [DiscoveryModule], providers: [QueueShutdownGuard] })
export class QueueShutdownModule {}
