import {
  type LoginInput,
  type LoginResponse,
  LoginSchema,
  type MeResponse,
  type RefreshResponse,
  type SessionResponse,
  type TotpCodeInput,
  TotpCodeSchema,
  type TotpLoginInput,
  TotpLoginSchema,
  type TotpSetupResponse,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { AllowTotpSetup } from '../../common/auth/allow-totp-setup.decorator';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { AuthService, type IssuedSession } from './auth.service';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './refresh-cookie';
import { TotpService } from './totp.service';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly totp: TotpService,
  ) {}

  @Public()
  @RateLimit('auth')
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Entrar com e-mail e senha' })
  async login(
    @Body(new ZodValidationPipe(LoginSchema)) body: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const result = await this.auth.login(body);
    return 'step' in result ? result : startSession(res, result);
  }

  @Public()
  @RateLimit('auth')
  @Post('login/totp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Segunda etapa do login: código do app autenticador' })
  async loginTotp(
    @Body(new ZodValidationPipe(TotpLoginSchema)) body: TotpLoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const user = await this.totp.completeLogin(body);
    return startSession(res, await this.auth.completeLogin(user));
  }

  /** Pública porque o access já pode ter expirado: quem autentica é o cookie. */
  @Public()
  @RateLimit('auth')
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Renovar o access token com o cookie de refresh' })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<RefreshResponse> {
    try {
      const { accessToken, refreshToken } = await this.auth.refresh(readRefreshCookie(req));
      setRefreshCookie(res, refreshToken);
      return { accessToken };
    } catch (error) {
      // Só quando a sessão foi recusada: uma falha do banco não pode deslogar ninguém.
      if (error instanceof DomainException && error.httpStatus === 401) clearRefreshCookie(res);
      throw error;
    }
  }

  @AllowTotpSetup()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Sair: revoga o refresh atual e limpa o cookie' })
  async logout(
    @CurrentAuth() auth: AccessTokenPayload,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(auth.sub, readRefreshCookie(req));
    clearRefreshCookie(res);
  }

  @AllowTotpSetup()
  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Usuário autenticado' })
  me(@CurrentAuth() auth: AccessTokenPayload): Promise<MeResponse> {
    return this.auth.me(auth);
  }

  @AllowTotpSetup()
  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Gerar o QR code do app autenticador' })
  setupTotp(@CurrentAuth() auth: AccessTokenPayload): Promise<TotpSetupResponse> {
    return this.totp.setup(auth.sub);
  }

  @AllowTotpSetup()
  @RateLimit('auth')
  @Post('totp/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Ativar as 2 etapas com o primeiro código; abre a sessão completa' })
  async confirmTotp(
    @CurrentAuth() auth: AccessTokenPayload,
    @Body(new ZodValidationPipe(TotpCodeSchema)) body: TotpCodeInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const user = await this.totp.confirm(auth.sub, body.code);
    // A sessão que ativou (se havia uma) dá lugar à nova.
    await this.auth.revokeRefresh(auth.sub, readRefreshCookie(req));
    // No escopo de configuração é aqui que o login termina; quem já estava dentro só renova a sessão.
    const session =
      auth.scope === 'totp_setup' ? await this.auth.completeLogin(user) : await this.auth.openSession(user);
    return startSession(res, session);
  }

  @RateLimit('auth')
  @Post('totp/disable')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Desativar as 2 etapas (não vale para OWNER e ADMIN)' })
  disableTotp(
    @CurrentAuth() auth: AccessTokenPayload,
    @Body(new ZodValidationPipe(TotpCodeSchema)) body: TotpCodeInput,
  ): Promise<void> {
    return this.totp.disable(auth.sub, body.code);
  }
}

/** O refresh só sai no cookie; o corpo leva o resto. */
function startSession(res: Response, { refreshToken, ...session }: IssuedSession): SessionResponse {
  setRefreshCookie(res, refreshToken);
  return session;
}
