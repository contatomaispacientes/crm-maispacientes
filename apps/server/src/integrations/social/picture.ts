/**
 * Download da foto de uma conta na rede, para copiar ao storage (CON-04.4, ADR-006): o front
 * nunca linka o CDN das redes. Falha de qualquer tipo é "sem foto", nunca erro do fluxo.
 */
import { Logger } from '@nestjs/common';

export const PICTURE_TIMEOUT_MS = 3_000;
/** Fotos de perfil têm dezenas de KB; o limite só barra resposta absurda. */
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
const PICTURE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

export interface Picture {
  bytes: Uint8Array;
  mime: string;
}

export interface PictureOptions {
  /** Só nos testes (servidor local); as redes servem fotos por https. */
  allowHttp?: boolean;
  timeoutMs?: number;
}

const logger = new Logger('SocialPicture');

export async function downloadPicture(url: string, options: PictureOptions = {}): Promise<Picture | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const protocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!protocols.includes(parsed.protocol)) return null;

  try {
    const response = await fetch(parsed, {
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? PICTURE_TIMEOUT_MS),
    });
    const mime = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (!response.ok || !PICTURE_MIMES.has(mime) || declared > PICTURE_MAX_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > PICTURE_MAX_BYTES) return null;
    return { bytes, mime };
  } catch (error) {
    // A URL do CDN pode trazer assinatura: só o tipo do erro vai para o log.
    logger.debug({ msg: 'social_picture_failed', kind: (error as Error | undefined)?.name });
    return null;
  }
}
