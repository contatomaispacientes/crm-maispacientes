import {
  NotificationListQuery,
  type NotificationListQueryParsed,
  type NotificationListResponse,
  NotificationPreferencesBody,
  type NotificationPreferencesBodyInput,
  type NotificationPreferencesDto,
  type UnreadCountResponse,
  UuidSchema,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { MyNotificationsService } from './my-notifications.service';

const notificationId = new ZodValidationPipe(UuidSchema);

/**
 * Sino e preferências (spec 09, 3.4). Sem `:locationId`: toda pessoa logada usa (seção 3.6); a
 * pessoa vem da sessão e o service aplica o acesso atual às sub-contas (NOT-01.6).
 */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller('me')
export class MyNotificationsController {
  constructor(private readonly service: MyNotificationsService) {}

  @RateLimit('notifications_read')
  @Get('notifications')
  @ApiOperation({ summary: 'Notificações da pessoa (cursor, só não lidas)' })
  list(
    @CurrentAuth() auth: AccessTokenPayload,
    @Query(new ZodValidationPipe(NotificationListQuery)) query: NotificationListQueryParsed,
  ): Promise<NotificationListResponse> {
    return this.service.list(auth, query);
  }

  @RateLimit('notifications_read')
  @Get('notifications/unread-count')
  @ApiOperation({ summary: 'Quantidade de notificações não lidas' })
  unreadCount(@CurrentAuth() auth: AccessTokenPayload): Promise<UnreadCountResponse> {
    return this.service.unreadCount(auth);
  }

  @RateLimit('notifications_write')
  @Post('notifications/read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Marcar todas como lidas' })
  readAll(@CurrentAuth() auth: AccessTokenPayload): Promise<void> {
    return this.service.markAllRead(auth);
  }

  @RateLimit('notifications_write')
  @Post('notifications/:id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Marcar uma notificação como lida' })
  read(@CurrentAuth() auth: AccessTokenPayload, @Param('id', notificationId) id: string): Promise<void> {
    return this.service.markRead(auth, id);
  }

  @RateLimit('notifications_write')
  @Get('notification-preferences')
  @ApiOperation({ summary: 'Grupos com o e-mail desligado' })
  preferences(@CurrentAuth() auth: AccessTokenPayload): Promise<NotificationPreferencesDto> {
    return this.service.preferences(auth);
  }

  @RateLimit('notifications_write')
  @Put('notification-preferences')
  @ApiOperation({ summary: 'Ligar ou desligar o e-mail de cada grupo' })
  updatePreferences(
    @CurrentAuth() auth: AccessTokenPayload,
    @Body(new ZodValidationPipe(NotificationPreferencesBody)) body: NotificationPreferencesBodyInput,
  ): Promise<NotificationPreferencesDto> {
    return this.service.updatePreferences(auth, body);
  }
}
