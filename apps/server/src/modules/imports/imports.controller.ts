import {
  ImportCommitBody,
  type ImportCommitInput,
  type ImportCommitResponse,
  type ImportListResponse,
  ImportPreviewBody,
  type ImportPreviewInput,
  type ImportPreviewResponse,
  type ImportUndoResponse,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { ImportsService } from './imports.service';

const uuid = new ZodValidationPipe(UuidSchema);

/**
 * Importação de posts por CSV (spec 06, seção 3.5; LOP-04, LOP-05). O commit sobe para
 * POSTS_PUBLISH no modo "Agendar os prontos" (no service).
 */
@ApiTags('imports')
@ApiBearerAuth()
@Controller('locations/:locationId/imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Requires('POSTS_EDIT')
  @RateLimit('imports')
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Validar as linhas do CSV, com o erro de cada campo' })
  preview(
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ImportPreviewBody)) body: ImportPreviewInput,
  ): Promise<ImportPreviewResponse> {
    return this.imports.preview(locationId, body.rows);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('imports')
  @Post()
  @ApiOperation({ summary: 'Criar um post por linha (rascunhos ou agendando os prontos)' })
  commit(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(ImportCommitBody)) body: ImportCommitInput,
  ): Promise<ImportCommitResponse> {
    return this.imports.commit(locationId, auth.sub, body);
  }

  @Requires('POSTS_VIEW')
  @RateLimit('metrics_read')
  @Get()
  @ApiOperation({ summary: 'As importações mais recentes' })
  list(@Param('locationId', uuid) locationId: string): Promise<ImportListResponse> {
    return this.imports.list(locationId);
  }

  @Requires('POSTS_EDIT')
  @RateLimit('posts_write')
  @Post(':importId/undo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Desfazer a importação: apaga os posts que ainda não saíram' })
  undo(
    @Param('locationId', uuid) locationId: string,
    @Param('importId', uuid) importId: string,
  ): Promise<ImportUndoResponse> {
    return this.imports.undo(locationId, importId);
  }
}
