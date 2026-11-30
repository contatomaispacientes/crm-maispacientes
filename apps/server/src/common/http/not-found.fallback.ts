import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { DEFAULT_ERRORS } from '../filters/domain-exception.filter';

/**
 * O 404 do Nest só cobre o prefixo global (/api/v1). Qualquer outro caminho cairia no HTML
 * padrão do Express; este fallback, registrado depois das rotas do Nest, responde no formato
 * da API. Roda no bootstrap porque precisa ficar depois de tudo que o Nest registra no init().
 */
@Injectable()
export class NotFoundFallback implements OnApplicationBootstrap {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  onApplicationBootstrap() {
    const express = this.adapterHost.httpAdapter.getInstance<{
      use: (handler: (req: Request, res: Response) => void) => void;
    }>();
    express.use((_req: Request, res: Response) => {
      res.status(404).json({ error: DEFAULT_ERRORS[404] });
    });
  }
}
