import {
  type Paginated,
  type UserDto,
  type UserInviteInput,
  UserInviteSchema,
  type UserListQuery,
  UserListQuerySchema,
  type UserUpdateInput,
  UserUpdateSchema,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Requires } from '../../common/auth/requires.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { UsersService } from './users.service';

const userId = new ZodValidationPipe(UuidSchema);

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Requires('USERS_MANAGE')
  @Get()
  @ApiOperation({ summary: 'Usuários da agência (busca, papel, situação e ordenação)' })
  list(
    @CurrentAuth() auth: AccessTokenPayload,
    @Query(new ZodValidationPipe(UserListQuerySchema)) query: UserListQuery,
  ): Promise<Paginated<UserDto>> {
    return this.users.list(auth.agencyId, query);
  }

  /** Convidar um OWNER exige também USERS_MANAGE_OWNERS; o service confere. */
  @Requires('USERS_MANAGE')
  @Post('invite')
  @ApiOperation({ summary: 'Convidar por e-mail' })
  invite(
    @CurrentAuth() auth: AccessTokenPayload,
    @Body(new ZodValidationPipe(UserInviteSchema)) body: UserInviteInput,
  ): Promise<UserDto> {
    return this.users.invite(auth, body);
  }

  @Requires('USERS_MANAGE')
  @Post(':id/resend-invite')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Reenviar o convite (o anterior deixa de valer)' })
  resendInvite(@CurrentAuth() auth: AccessTokenPayload, @Param('id', userId) id: string): Promise<void> {
    return this.users.resendInvite(auth, id);
  }

  @Requires('USERS_MANAGE')
  @Patch(':id')
  @ApiOperation({ summary: 'Alterar nome ou papel' })
  update(
    @CurrentAuth() auth: AccessTokenPayload,
    @Param('id', userId) id: string,
    @Body(new ZodValidationPipe(UserUpdateSchema)) body: UserUpdateInput,
  ): Promise<UserDto> {
    return this.users.update(auth, id, body);
  }

  @Requires('USERS_MANAGE')
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Desativar: encerra as sessões do usuário' })
  deactivate(@CurrentAuth() auth: AccessTokenPayload, @Param('id', userId) id: string): Promise<UserDto> {
    return this.users.setActive(auth, id, false);
  }

  @Requires('USERS_MANAGE')
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reativar' })
  activate(@CurrentAuth() auth: AccessTokenPayload, @Param('id', userId) id: string): Promise<UserDto> {
    return this.users.setActive(auth, id, true);
  }

  @Requires('USERS_RESET_TOTP')
  @Post(':id/reset-totp')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Redefinir as 2 etapas de outro usuário' })
  resetTotp(@CurrentAuth() auth: AccessTokenPayload, @Param('id', userId) id: string): Promise<void> {
    return this.users.resetTotp(auth, id);
  }
}
