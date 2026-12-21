import { type McpEnviarMidiaArgsInput, MCP_MEDIA, type McpErrorCode } from '@crmsociais/shared';
import { Inject, Injectable } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import {
  detectMime,
  safeFetch,
  type SafeFetchDeps,
  SafeFetchError,
  type SafeFetchErrorCode,
} from '../../integrations/fetch/safe-fetch';
import { AssetsService } from '../media/assets.service';
import { McpToolFailure } from './mcp-errors';
import { McpMediaSlots } from './mcp-media-slots';

/** Transporte e resolvedor do download por link: os testes trocam por um servidor local. */
export const MCP_SAFE_FETCH_DEPS = Symbol('MCP_SAFE_FETCH_DEPS');

/** Só imagem e vídeo pelo conector (MCP-03.0), nos tipos que a biblioteca aceita. */
export const MCP_MEDIA_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'];

/** Extensão do nome → tipo; o nome com extensão de outro tipo é recusado (assinatura manda). */
const EXTENSION_MIMES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
};

const FETCH_ERRORS: Readonly<Record<SafeFetchErrorCode, McpErrorCode>> = {
  URL_NOT_ALLOWED: 'MCP_MEDIA_URL_NOT_ALLOWED',
  ADDRESS_NOT_ALLOWED: 'MCP_MEDIA_URL_NOT_ALLOWED',
  TOO_LARGE: 'MCP_MEDIA_TOO_LARGE',
  TIMEOUT: 'MCP_MEDIA_TIMEOUT',
  HTTP_ERROR: 'MCP_MEDIA_DOWNLOAD_FAILED',
  NETWORK: 'MCP_MEDIA_DOWNLOAD_FAILED',
  TOO_MANY_REDIRECTS: 'MCP_MEDIA_DOWNLOAD_FAILED',
  TYPE_NOT_ALLOWED: 'MCP_MEDIA_TYPE_NOT_ALLOWED',
};

/** `enviar_midia` (MCP-03.0): base64 ou link `https`, gravado pelo caminho do upload da tela. */
@Injectable()
export class McpMediaService {
  constructor(
    private readonly assets: AssetsService,
    @Inject(ENV) private readonly env: Env,
    @Inject(MCP_SAFE_FETCH_DEPS) private readonly fetchDeps: SafeFetchDeps,
    private readonly slots: McpMediaSlots,
  ) {}

  /** Com vaga (`McpMediaSlots`) do download ou decodificação até a gravação: os bytes ficam na memória. */
  upload(locationId: string, userId: string, args: McpEnviarMidiaArgsInput) {
    return this.slots.run(() => this.store(locationId, userId, args));
  }

  private async store(locationId: string, userId: string, args: McpEnviarMidiaArgsInput) {
    const { bytes, mime } = args.conteudo_base64
      ? this.decode(args.conteudo_base64)
      : await this.download(args.url!);
    const declared = declaredMime(args.nome);
    if (declared === null) throw McpToolFailure.of('MCP_MEDIA_TYPE_NOT_ALLOWED', 'nome');
    if (declared !== undefined && declared !== mime)
      throw McpToolFailure.of('MCP_MEDIA_TYPE_MISMATCH', 'nome');
    try {
      return await this.assets.createFromBytes(locationId, userId, { fileName: args.nome, mime, bytes });
    } catch (error) {
      // As regras de tamanho por tipo são as da tela (FND-09); a mensagem fala do conector.
      if (error instanceof DomainException && error.code === 'MEDIA_TOO_LARGE') {
        const campo = args.conteudo_base64 ? 'conteudo_base64' : 'url';
        throw new McpToolFailure({ codigo: 'MCP_MEDIA_TOO_LARGE', mensagem: error.message, campo });
      }
      throw error;
    }
  }

  private decode(base64: string): { bytes: Uint8Array; mime: string } {
    // `Buffer` aceita base64 padrão e base64url; o schema já recusou o resto e o tamanho.
    const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
    if (bytes.byteLength === 0) throw McpToolFailure.of('MCP_MEDIA_TYPE_NOT_ALLOWED', 'conteudo_base64');
    if (bytes.byteLength > MCP_MEDIA.base64MaxBytes)
      throw McpToolFailure.of('MCP_MEDIA_TOO_LARGE', 'conteudo_base64');
    const mime = detectMime(bytes);
    if (mime === null || !MCP_MEDIA_MIMES.includes(mime)) {
      throw McpToolFailure.of('MCP_MEDIA_TYPE_NOT_ALLOWED', 'conteudo_base64');
    }
    return { bytes, mime };
  }

  private async download(url: string): Promise<{ bytes: Uint8Array; mime: string }> {
    try {
      const result = await safeFetch(
        url,
        {
          maxBytes: MCP_MEDIA.urlMaxBytes,
          timeoutMs: MCP_MEDIA.fetchTimeoutMs,
          maxRedirects: MCP_MEDIA.maxRedirects,
          allowedMimes: MCP_MEDIA_MIMES,
          blockedAddresses: this.env.MCP_BLOCKED_ADDRESSES,
        },
        this.fetchDeps,
      );
      return { bytes: result.bytes, mime: result.mime };
    } catch (error) {
      if (error instanceof SafeFetchError) throw McpToolFailure.of(FETCH_ERRORS[error.code], 'url');
      throw McpToolFailure.of('MCP_MEDIA_DOWNLOAD_FAILED', 'url');
    }
  }
}

/** `undefined` sem extensão; `null` com extensão fora da lista. */
function declaredMime(name: string): string | null | undefined {
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(name.trim());
  if (!match) return undefined;
  return EXTENSION_MIMES[match[1]!.toLowerCase()] ?? null;
}
