import {
  type LocationCreateInput,
  LocationCreateSchema,
  type LocationDetailDto,
  type LocationDto,
  type LocationListQuery,
  LocationListQuerySchema,
  type LocationUpdateInput,
  LocationUpdateSchema,
  type MemberDto,
  type MemberUpsertInput,
  MemberUpsertSchema,
  type Paginated,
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
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AllowArchived } from '../../common/tenant/allow-archived.decorator';
import { tenantContext } from '../../common/tenant/tenant-context';
import { LocationsService } from './locations.service';
import { MembersService } from './members.service';

const uuid = new ZodValidationPipe(UuidSchema);

/** Em toda rota com `:locationId`, o LocationGuard já validou o id e o acesso (FND-06.2). */
@ApiTags('locations')
@ApiBearerAuth()
@Controller('locations')
export class LocationsController {
  constructor(
    private readonly locations: LocationsService,
    private readonly members: MembersService,
  ) {}

  /** Sem permissão específica: cada um vê as que alcança. */
  @Get()
  @ApiOperation({ summary: 'Sub-contas acessíveis (sem status, só as ativas)' })
  list(
    @CurrentAuth() auth: AccessTokenPayload,
    @Query(new ZodValidationPipe(LocationListQuerySchema)) query: LocationListQuery,
  ): Promise<Paginated<LocationDto>> {
    return this.locations.list(auth, query);
  }

  @Requires('LOCATIONS_MANAGE')
  @Post()
  @ApiOperation({ summary: 'Criar sub-conta' })
  create(
    @CurrentAuth() auth: AccessTokenPayload,
    @Body(new ZodValidationPipe(LocationCreateSchema)) body: LocationCreateInput,
  ): Promise<LocationDto> {
    return this.locations.create(auth.agencyId, body);
  }

  @Requires('LOCATION_VIEW')
  @Get(':locationId')
  @ApiOperation({ summary: 'Uma sub-conta, com o papel de quem pede' })
  async get(@Param('locationId', uuid) id: string): Promise<LocationDetailDto> {
    const { approvalMode, ...location } = await this.locations.getDetail(id);
    return { ...location, approvalMode, myRole: tenantContext.get().locationRole! };
  }

  @Requires('LOCATIONS_MANAGE')
  @Patch(':locationId')
  @ApiOperation({ summary: 'Alterar nome ou fuso' })
  update(
    @Param('locationId', uuid) id: string,
    @Body(new ZodValidationPipe(LocationUpdateSchema)) body: LocationUpdateInput,
  ): Promise<LocationDto> {
    return this.locations.update(id, body);
  }

  @Requires('LOCATIONS_MANAGE')
  @Post(':locationId/archive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Arquivar (os dados são mantidos)' })
  archive(@Param('locationId', uuid) id: string): Promise<LocationDto> {
    return this.locations.setStatus(id, 'ARCHIVED');
  }

  @Requires('LOCATIONS_MANAGE')
  @AllowArchived()
  @Post(':locationId/unarchive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reativar' })
  unarchive(@Param('locationId', uuid) id: string): Promise<LocationDto> {
    return this.locations.setStatus(id, 'ACTIVE');
  }

  @Requires('LOCATION_VIEW')
  @Get(':locationId/members')
  @ApiOperation({ summary: 'Membros vinculados' })
  listMembers(@Param('locationId', uuid) locationId: string): Promise<MemberDto[]> {
    return this.members.list(locationId);
  }

  @Requires('USERS_MANAGE')
  @Put(':locationId/members/:userId')
  @ApiOperation({ summary: 'Vincular um membro ou trocar o papel' })
  upsertMember(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('userId', uuid) userId: string,
    @Body(new ZodValidationPipe(MemberUpsertSchema)) body: MemberUpsertInput,
  ): Promise<MemberDto> {
    return this.members.upsert(auth.agencyId, locationId, userId, body.role);
  }

  @Requires('USERS_MANAGE')
  @Delete(':locationId/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remover o vínculo' })
  removeMember(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('locationId', uuid) locationId: string,
    @Param('userId', uuid) userId: string,
  ): Promise<void> {
    return this.members.remove(auth.agencyId, locationId, userId);
  }
}
