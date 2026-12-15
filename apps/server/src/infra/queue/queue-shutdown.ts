import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { Queue } from 'bullmq';

/**
 * Quanto o fechamento gracioso das filas pode esperar antes de forçar a desconexão. O prazo é um só
 * para todas: as filas fecham em paralelo, então o tempo total não cresce com o número de filas.
 */
export const QUEUE_CLOSE_TIMEOUT_MS = 5_000;
/** Depois de forçar, quanto ainda se espera a desconexão e o fechamento original terminarem. */
export const QUEUE_FORCE_WAIT_MS = 1_000;

type ShutdownHook = (signal?: string) => Promise<unknown>;
type Closable = Queue & { onApplicationShutdown?: ShutdownHook };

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
 *
 * O Nest chama o `onApplicationShutdown` de cada módulo em sequência; cada fila registrada num
 * módulo é uma instância (e uma conexão) própria. Fechar uma por vez somaria a espera da força
 * (`QUEUE_FORCE_WAIT_MS`) por fila: com uma dúzia de filas, mais de 15 s. Por isso a primeira
 * chamada fecha todas em paralelo, e as seguintes só esperam esse mesmo fechamento: o total fica
 * em `QUEUE_CLOSE_TIMEOUT_MS + 2 * QUEUE_FORCE_WAIT_MS`, qualquer que seja o número de filas.
 */
@Injectable()
export class QueueShutdownGuard implements OnApplicationBootstrap {
  private readonly logger = new Logger('QueueShutdown');
  private readonly originals = new Map<Closable, ShutdownHook>();
  private closing: Promise<void> | null = null;

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    for (const wrapper of this.discovery.getProviders()) {
      const queue = wrapper.instance as Closable | undefined;
      if (!(queue instanceof Queue) || typeof queue.onApplicationShutdown !== 'function') continue;
      if (this.originals.has(queue)) continue;
      this.originals.set(queue, queue.onApplicationShutdown.bind(queue));
      queue.onApplicationShutdown = (signal?: string) => this.closeAll(signal);
    }
  }

  /** Fecha todas as filas uma vez só, em paralelo, sob o mesmo prazo. */
  closeAll(signal?: string): Promise<void> {
    this.closing ??= Promise.all(
      [...this.originals].map(([queue, original]) => this.closeOne(queue, original, signal)),
    ).then(() => undefined);
    return this.closing;
  }

  private async closeOne(queue: Closable, original: ShutdownHook, signal?: string): Promise<void> {
    const closing = original(signal);
    if ((await settle(closing, QUEUE_CLOSE_TIMEOUT_MS)) === 'done') return;
    this.logger.warn({ msg: 'queue_close_timeout', queue: queue.name });
    await settle(queue.disconnect(), QUEUE_FORCE_WAIT_MS);
    await settle(closing, QUEUE_FORCE_WAIT_MS);
  }
}

@Module({ imports: [DiscoveryModule], providers: [QueueShutdownGuard] })
export class QueueShutdownModule {}
