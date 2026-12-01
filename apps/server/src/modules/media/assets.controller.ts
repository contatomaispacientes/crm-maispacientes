import {
  type AssetDto,
  type AssetListQuery,
  AssetListQuerySchema,
  type AssetUploadDto,
  type AssetUploadInput,
  AssetUploadSchema,
  type Paginated,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { AssetsService } from './assets.service';

const uuid = new ZodValidationPipe(UuidSchema);

@ApiTags('assets')
@ApiBearerAuth()
@Controller('locations/:locationId/assets')
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Requires('MEDIA_UPLOAD')
  @RateLimit('upload')
  @Post('uploads')
  @ApiOperation({ summary: 'Pedir a URL pré-assinada de envio (15 min)' })
  createUpload(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Body(new ZodValidationPipe(AssetUploadSchema)) body: AssetUploadInput,
  ): Promise<AssetUploadDto> {
    return this.assets.createUpload(locationId, auth.sub, body);
  }

  @Requires('MEDIA_UPLOAD')
  @Post(':assetId/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirmar o envio (confere o objeto no storage)' })
  complete(
    @Param('locationId', uuid) locationId: string,
    @Param('assetId', uuid) assetId: string,
  ): Promise<AssetDto> {
    return this.assets.complete(locationId, assetId);
  }

  @Requires('MEDIA_VIEW')
  @Get()
  @ApiOperation({ summary: 'Listar a mídia confirmada' })
  list(
    @Param('locationId', uuid) locationId: string,
    @Query(new ZodValidationPipe(AssetListQuerySchema)) query: AssetListQuery,
  ): Promise<Paginated<AssetDto>> {
    return this.assets.list(locationId, query);
  }

  @Requires('MEDIA_VIEW')
  @Get(':assetId')
  @ApiOperation({ summary: 'Um arquivo' })
  get(
    @Param('locationId', uuid) locationId: string,
    @Param('assetId', uuid) assetId: string,
  ): Promise<AssetDto> {
    return this.assets.get(locationId, assetId);
  }

  @Requires('MEDIA_DELETE')
  @Delete(':assetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Excluir o arquivo' })
  remove(
    @Param('locationId', uuid) locationId: string,
    @Param('assetId', uuid) assetId: string,
  ): Promise<void> {
    return this.assets.remove(locationId, assetId);
  }
}
