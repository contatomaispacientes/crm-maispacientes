import {
  MCP_MEMBER_FORBIDDEN_MESSAGE,
  MCP_OAUTH_ERROR_MESSAGES,
  type McpOAuthError,
} from '@crmsociais/shared';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { DomainException } from '../../common/filters/domain-exception.filter';

/**
 * Erro no formato do OAuth (`{ error, error_description }`, RFC 6749 seção 5.2), para as rotas
 * públicas do servidor de autorização. As rotas com sessão do CRM usam `DomainException`.
 */
export class McpOAuthException extends Error {
  constructor(
    public readonly error: McpOAuthError,
    public readonly status: number = HttpStatus.BAD_REQUEST,
  ) {
    super(error);
    this.name = 'McpOAuthException';
  }
}

export const oauthError = (error: McpOAuthError, status?: number) => new McpOAuthException(error, status);

/** Só pega `McpOAuthException`: limite (429) e o resto seguem no formato da API. */
@Catch(McpOAuthException)
export class McpOAuthExceptionFilter implements ExceptionFilter {
  catch(exception: McpOAuthException, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.status(exception.status).json({
      error: exception.error,
      error_description: MCP_OAUTH_ERROR_MESSAGES[exception.error],
    });
  }
}

/** MCP-01.3: MEMBER vê o aviso e nada é emitido. */
export const ownerOrAdminRequired = () =>
  new DomainException('MCP_OWNER_OR_ADMIN_REQUIRED', MCP_MEMBER_FORBIDDEN_MESSAGE, HttpStatus.FORBIDDEN);

/** Pedido do `authorize` vencido (10 min), já decidido ou inexistente: a mesma resposta. */
export const authRequestNotFound = () =>
  new DomainException(
    'MCP_REQUEST_NOT_FOUND',
    'Este pedido de conexão expirou ou já foi usado. Volte ao Claude e conecte de novo.',
    HttpStatus.NOT_FOUND,
  );

export const authorizationNotFound = () =>
  new DomainException(
    'MCP_AUTHORIZATION_NOT_FOUND',
    'Conexão do Claude não encontrada',
    HttpStatus.NOT_FOUND,
  );
