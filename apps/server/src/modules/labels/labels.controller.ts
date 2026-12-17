import {
  CategoryBody,
  type CategoryDeleteResponse,
  type CategoryInput,
  type CategoryItem,
  type CategoryListResponse,
  CategoryUpdateBody,
  type CategoryUpdateInput,
  PostLabelsBody,
  type PostLabels,
  type PostLabelsInput,
  TagBody,
  type TagDeleteResponse,
  type TagInput,
  type TagItem,
  type TagListResponse,
  TagResolveBody,
  type TagResolveInput,
  type TagResolveResponse,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { LabelsService } from './labels.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Categorias, tags e a marcação dos posts (spec 12, seção 3.4; CAT-06.1). Ler exige `POSTS_VIEW`;
 * criar, renomear e marcar, `POSTS_EDIT`; arquivar e apagar, `POSTS_PUBLISH` (arquivar pelo
 * `PATCH`, conferido no service). Categoria, tag ou post de outra sub-conta responde 404.
 */
@ApiTags('labels')
@ApiBearerAuth()
@Controller('locations/:locationId')
export class LabelsController {
  constructor(private readonly labels: LabelsService) {}

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get('categories')
  @ApiOperation({ summary: 'Categorias da sub-conta, com o número de posts' })
  listCategories(@Param('locationId', uuid) locationId: string): Promise<CategoryListResponse> {
    return this.labels.listCategories(locationId);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Post('categories')
  @ApiOperation({ summary: 'Criar uma categoria' })
  createCategory(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(CategoryBody)) body: CategoryInput,
  ): Promise<CategoryItem> {
    return this.labels.createCategory(locationId, auth.sub, body);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Patch('categories/:categoryId')
  @ApiOperation({ summary: 'Renomear, trocar a cor, arquivar ou desarquivar' })
  updateCategory(
    @Param('locationId', uuid) locationId: string,
    @Param('categoryId', uuid) categoryId: string,
    @Body(new ZodValidationPipe(CategoryUpdateBody)) body: CategoryUpdateInput,
  ): Promise<CategoryItem> {
    return this.labels.updateCategory(locationId, categoryId, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Delete('categories/:categoryId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Apagar a categoria (os posts ficam "Sem categoria")' })
  deleteCategory(
    @Param('locationId', uuid) locationId: string,
    @Param('categoryId', uuid) categoryId: string,
  ): Promise<CategoryDeleteResponse> {
    return this.labels.deleteCategory(locationId, categoryId);
  }

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get('tags')
  @ApiOperation({ summary: 'Tags da sub-conta, com o número de posts' })
  listTags(@Param('locationId', uuid) locationId: string): Promise<TagListResponse> {
    return this.labels.listTags(locationId);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Post('tags')
  @ApiOperation({ summary: 'Criar uma tag (um nome que já existe reaproveita a tag)' })
  createTag(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(TagBody)) body: TagInput,
  ): Promise<TagItem> {
    return this.labels.createTag(locationId, body);
  }

  // A rota fixa vem antes de `:tagId`.
  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Post('tags/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tags dos nomes digitados, criando as que faltam' })
  resolveTags(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(TagResolveBody)) body: TagResolveInput,
  ): Promise<TagResolveResponse> {
    return this.labels.resolveTags(locationId, body);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Patch('tags/:tagId')
  @ApiOperation({ summary: 'Renomear a tag' })
  renameTag(
    @Param('locationId', uuid) locationId: string,
    @Param('tagId', uuid) tagId: string,
    @Body(new ZodValidationPipe(TagBody)) body: TagInput,
  ): Promise<TagItem> {
    return this.labels.renameTag(locationId, tagId, body);
  }

  @Requires('POSTS_PUBLISH')
  @RateLimit('posts_write')
  @Delete('tags/:tagId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Apagar a tag (sai de todos os posts)' })
  deleteTag(
    @Param('locationId', uuid) locationId: string,
    @Param('tagId', uuid) tagId: string,
  ): Promise<TagDeleteResponse> {
    return this.labels.deleteTag(locationId, tagId);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Put('posts/:postId/labels')
  @ApiOperation({ summary: 'Categoria e tags do post (não muda a versão nem a aprovação)' })
  setPostLabels(
    @Param('locationId', uuid) locationId: string,
    @Param('postId', uuid) postId: string,
    @Body(new ZodValidationPipe(PostLabelsBody)) body: PostLabelsInput,
  ): Promise<PostLabels> {
    return this.labels.setPostLabels(locationId, postId, body);
  }
}
