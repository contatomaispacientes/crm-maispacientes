import { MCP_MEDIA } from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import { McpToolFailure } from './mcp-errors';

/**
 * Vagas de `enviar_midia` por processo (MCP-03.0): no máximo `MCP_MEDIA.maxConcurrent` downloads
 * ou decodificações ao mesmo tempo, cada um com até 100 MB na memória. Quem chega com as vagas
 * ocupadas espera na fila (por ordem de chegada) até `MCP_MEDIA.queueWaitMs`; depois recebe
 * `MCP_MEDIA_BUSY`. A vaga é liberada em `finally`, dê certo ou não.
 */
@Injectable()
export class McpMediaSlots {
  /** Ajustáveis só pelos testes. */
  limit: number = MCP_MEDIA.maxConcurrent;
  waitMs: number = MCP_MEDIA.queueWaitMs;

  private active = 0;
  private readonly queue: (() => void)[] = [];

  /** Vagas ocupadas agora. */
  get inUse(): number {
    return this.active;
  }

  /** Pedidos esperando vaga agora. */
  get waiting(): number {
    return this.queue.length;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const index = this.queue.indexOf(grant);
        if (index >= 0) this.queue.splice(index, 1);
        reject(McpToolFailure.of('MCP_MEDIA_BUSY'));
      }, this.waitMs);
      timer.unref();
      this.queue.push(grant);
    });
  }

  /** A vaga passa direto ao próximo da fila (sem ninguém furar entre a liberação e o aviso). */
  private release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }
}
