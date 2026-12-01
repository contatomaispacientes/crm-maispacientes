import {
  type LoginInput,
  LoginSchema,
  type MeResponse,
  type RefreshResponse,
  type SessionResponse,
} from '@crmsociais/shared';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AccessTokenPayload } from '../../common/auth/access-token';
import { CurrentAuth } from '../../common/auth/current-auth.decorator';
import { Public } from '../../common/auth/public.decorator';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { RateLimit } from '../../common/throttling/rate-limit.decorator';
import { AuthService } from './auth.service';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from './refresh-cookie';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @RateLimit('auth')
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Entrar com e-mail e senha' })
  async login(
    @Body(new ZodValidationPipe(LoginSchema)) body: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const { refreshToken, ...session } = await this.auth.login(body);
    setRefreshCookie(res, refreshToken);
    return session;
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

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Usuário autenticado' })
  me(@CurrentAuth() auth: AccessTokenPayload): Promise<MeResponse> {
    return this.auth.me(auth);
  }
}
