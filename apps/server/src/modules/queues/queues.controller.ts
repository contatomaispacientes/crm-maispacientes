import {
  type PostDetail,
  PostLabelsBody,
  type PostLabels,
  type PostLabelsInput,
  type QueueDetail,
  QueueItemCreateBody,
  type QueueItemCreateInput,
  type QueueItemSummary,
  QueueItemUpdateBody,
  type QueueItemUpdateInput,
  QueueOrderBody,
  type QueueOrderInput,
  type QueuePlanResponse,
  QueueSettingsBody,
  type QueueSettingsInput,
  QueueSettingsUpdateBody,
  type QueueSettingsUpdateInput,
  type QueueSummary,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { QueuesService } from './queues.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Filas evergreen (spec 11, seção 3.5; FIL-01, FIL-02, FIL-04.1, FIL-05). Ler exige `POSTS_VIEW`;
 * mudar, `POSTS_PUBLISH`. Fila ou item de outra sub-conta responde 404.
 */
@ApiTags('queues')
@ApiBearerAuth()
@Controller('locations/:locationId/queues')
export class QueuesController {
  constructor(private readonly queues: QueuesService) {}

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get()
  @ApiOperation({ summary: 'Listar as filas da sub-conta' })
  list(@Param('locationId', uuid) locationId: string): Promise<{ items: QueueSummary[] }> {
    return this.queues.list(locationId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post()
  @ApiOperation({ summary: 'Criar uma fila' })
  create(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(QueueSettingsBody)) body: QueueSettingsInput,
  ): Promise<QueueDetail> {
    return this.queues.create(locationId, auth.sub, body);
  }

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get(':queueId')
  @ApiOperation({ summary: 'Configuração e itens da fila' })
  get(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
  ): Promise<QueueDetail> {
    return this.queues.get(locationId, queueId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Patch(':queueId')
  @ApiOperation({ summary: 'Mudar a configuração (replaneja)' })
  update(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Body(new ZodValidationPipe(QueueSettingsUpdateBody)) body: QueueSettingsUpdateInput,
  ): Promise<QueueDetail> {
    return this.queues.update(locationId, queueId, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Delete(':queueId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Apagar a fila (os posts publicados e mexidos ficam)' })
  remove(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
  ): Promise<void> {
    return this.queues.remove(locationId, queueId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':queueId/pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pausar a fila' })
  pause(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
  ): Promise<QueueDetail> {
    return this.queues.pause(locationId, queueId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':queueId/resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retomar a fila' })
  resume(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
  ): Promise<QueueDetail> {
    return this.queues.resume(locationId, queueId);
  }

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get(':queueId/plan')
  @ApiOperation({ summary: 'Horários das próximas 4 semanas' })
  plan(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
  ): Promise<QueuePlanResponse> {
    return this.queues.plan(locationId, queueId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':queueId/items')
  @ApiOperation({ summary: 'Copiar um post para o fim da fila' })
  addItem(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Body(new ZodValidationPipe(QueueItemCreateBody)) body: QueueItemCreateInput,
  ): Promise<QueueItemSummary> {
    return this.queues.addItem(locationId, queueId, auth.sub, body);
  }

  // A rota fixa vem antes de `:itemId`.
  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Put(':queueId/items/order')
  @ApiOperation({ summary: 'Reordenar os itens (a lista inteira)' })
  reorder(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Body(new ZodValidationPipe(QueueOrderBody)) body: QueueOrderInput,
  ): Promise<QueueDetail> {
    return this.queues.reorder(locationId, queueId, body);
  }

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get(':queueId/items/:itemId')
  @ApiOperation({ summary: 'Conteúdo do item, no formato do post' })
  getItem(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Param('itemId', uuid) itemId: string,
  ): Promise<PostDetail> {
    return this.queues.getItem(locationId, queueId, itemId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Put(':queueId/items/:itemId')
  @ApiOperation({ summary: 'Editar o conteúdo do item (com a versão lida; replaneja)' })
  updateItem(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Param('itemId', uuid) itemId: string,
    @Body(new ZodValidationPipe(QueueItemUpdateBody)) body: QueueItemUpdateInput,
  ): Promise<PostDetail> {
    return this.queues.updateItem(locationId, queueId, itemId, auth.sub, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Put(':queueId/items/:itemId/labels')
  @ApiOperation({ summary: 'Categoria e tags do item (valem para os posts dele que ainda vão sair)' })
  setItemLabels(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Param('itemId', uuid) itemId: string,
    @Body(new ZodValidationPipe(PostLabelsBody)) body: PostLabelsInput,
  ): Promise<PostLabels> {
    return this.queues.setItemLabels(locationId, queueId, itemId, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Delete(':queueId/items/:itemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remover o item (replaneja)' })
  removeItem(
    @Param('locationId', uuid) locationId: string,
    @Param('queueId', uuid) queueId: string,
    @Param('itemId', uuid) itemId: string,
  ): Promise<void> {
    return this.queues.removeItem(locationId, queueId, itemId);
  }
}
