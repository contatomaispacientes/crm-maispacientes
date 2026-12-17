import {
  BulkBody,
  type BulkBodyInput,
  type BulkResult,
  CalendarQuery,
  type CalendarQueryInput,
  type CalendarResponse,
  ConflictsQuery,
  type ConflictsQueryInput,
  CreatePostBody,
  type CreatePostInput,
  ListPostsQuery,
  type ListPostsQueryInput,
  type Paginated,
  type PostConflict,
  type PostDetail,
  type PostIdsResponse,
  type PostSummary,
  ResolveOverdueBody,
  type ResolveOverdueInput,
  ScheduleBody,
  type ScheduleBodyInput,
  UpdatePostBody,
  type UpdatePostInput,
  UuidSchema,
} from '@crmsociais/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { BulkService } from './bulk.service';
import { CalendarService } from './calendar.service';
import { PostsService } from './posts.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Posts da sub-conta (AGE-01, AGE-03, AGE-04, AGE-08.5, AGE-09.4, AGE-11, CMP-10). As rotas de escrita exigem o mínimo do papel; o
 * service sobe para POSTS_PUBLISH quando o post já não é rascunho.
 */
@ApiTags('posts')
@ApiBearerAuth()
@Controller('locations/:locationId/posts')
export class PostsController {
  constructor(
    private readonly posts: PostsService,
    private readonly calendar: CalendarService,
    private readonly bulkActions: BulkService,
  ) {}

  @Requires('POSTS_VIEW')
  @Get()
  @ApiOperation({ summary: 'Listar os posts por intervalo de datas, status, conta e rede' })
  list(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(ListPostsQuery)) query: ListPostsQueryInput,
  ): Promise<Paginated<PostSummary>> {
    return this.posts.list(locationId, query);
  }

  // As rotas fixas vêm antes de `:postId`, senão o Nest as trata como id.
  @Requires('POSTS_VIEW')
  @Get('calendar')
  @ApiOperation({ summary: 'Posts do intervalo no fuso da sub-conta, contagem por dia e conflitos' })
  calendarQuery(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(CalendarQuery)) query: CalendarQueryInput,
  ): Promise<CalendarResponse> {
    return this.calendar.query(locationId, query);
  }

  @Requires('POSTS_VIEW')
  @Get('conflicts')
  @ApiOperation({ summary: 'Posts das contas a menos de 60 min do horário escolhido' })
  conflicts(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(ConflictsQuery)) query: ConflictsQueryInput,
  ): Promise<PostConflict[]> {
    return this.calendar.conflicts(locationId, query);
  }

  @Requires('POSTS_VIEW')
  @Get('ids')
  @ApiOperation({ summary: 'Ids dos posts que atendem aos filtros da lista (seleção em massa)' })
  ids(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(ListPostsQuery)) query: ListPostsQueryInput,
  ): Promise<PostIdsResponse> {
    return this.posts.ids(locationId, query);
  }

  // POSTS_EDIT basta para marcar (CAT-06.1); o service exige POSTS_PUBLISH para adiar, cancelar e apagar.
  @Requires('POSTS_EDIT')
  @RateLimit('posts_bulk')
  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Adiar, cancelar, apagar, definir categoria ou adicionar tags em vários posts, cada um de forma independente',
  })
  bulk(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(BulkBody)) body: BulkBodyInput,
  ): Promise<BulkResult> {
    return this.bulkActions.apply(locationId, body);
  }

  @Requires('POSTS_VIEW')
  @Get(':postId')
  @ApiOperation({ summary: 'Um post com os destinos' })
  get(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
  ): Promise<PostDetail> {
    return this.posts.get(locationId, postId);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Post()
  @ApiOperation({ summary: 'Criar o post como rascunho, ou já agendado (com POSTS_PUBLISH)' })
  create(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(CreatePostBody)) body: CreatePostInput,
  ): Promise<PostDetail> {
    return this.posts.create(locationId, auth.sub, body);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Patch(':postId')
  @ApiOperation({ summary: 'Editar conteúdo e destinos (com a versão lida)' })
  update(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
    @Body(new ZodValidationPipe(UpdatePostBody)) body: UpdatePostInput,
  ): Promise<PostDetail> {
    return this.posts.update(locationId, postId, auth.sub, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':postId/schedule')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Agendar ou publicar agora os destinos que ainda não saíram' })
  schedule(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
    @Body(new ZodValidationPipe(ScheduleBody)) body: ScheduleBodyInput,
  ): Promise<PostDetail> {
    return this.posts.schedule(locationId, postId, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':postId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancelar os destinos que ainda não saíram' })
  cancel(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
  ): Promise<PostDetail> {
    return this.posts.cancel(locationId, postId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':postId/targets/:targetId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tentar de novo, agora, um destino que falhou' })
  retry(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
    @Param('targetId', uuid) targetId: string,
  ): Promise<PostDetail> {
    return this.posts.retry(locationId, postId, targetId);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Post(':postId/targets/:targetId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decidir sobre um destino retido com o horário vencido' })
  resolve(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
    @Param('targetId', uuid) targetId: string,
    @Body(new ZodValidationPipe(ResolveOverdueBody)) body: ResolveOverdueInput,
  ): Promise<PostDetail> {
    return this.posts.resolve(locationId, postId, targetId, body);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Delete(':postId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Apagar o post (some das listas; não sai da rede)' })
  remove(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
  ): Promise<void> {
    return this.posts.remove(locationId, postId);
  }
}
