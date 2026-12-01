import {
  type InviteAcceptInput,
  InviteAcceptSchema,
  type InviteInspectResponse,
  type InviteTokenInput,
  InviteTokenSchema,
} from '@crmsociais/shared';
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/auth/public.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { InvitesService } from './invites.service';

/** O token vai no corpo, nunca na URL: não fica em log de acesso. */
@ApiTags('invites')
@Controller('invites')
export class InvitesController {
  constructor(private readonly invites: InvitesService) {}

  @Public()
  @RateLimit('invite')
  @Post('inspect')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Conferir o link do convite' })
  inspect(
    @Body(new ZodValidationPipe(InviteTokenSchema)) body: InviteTokenInput,
  ): Promise<InviteInspectResponse> {
    return this.invites.inspect(body.token);
  }

  @Public()
  @RateLimit('invite')
  @Post('accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Aceitar o convite definindo a senha' })
  accept(@Body(new ZodValidationPipe(InviteAcceptSchema)) body: InviteAcceptInput): Promise<void> {
    return this.invites.accept(body);
  }
}
