import { MEDIA_RULES, MB, type AssetKind } from '@crmsociais/shared';
import { ApiError } from './http';
import { agencyErrorMessage } from './agency-errors';

const KIND_LABEL: Record<AssetKind, string> = { IMAGE: 'imagem', VIDEO: 'vídeo', DOCUMENT: 'PDF' };

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  IMAGE: 'Imagem',
  VIDEO: 'Vídeo',
  DOCUMENT: 'PDF',
};

/** Texto do bloqueio feito no cliente antes de pedir a URL (mesma regra do `shared`). */
export function uploadRejection(
  code: 'MEDIA_TYPE_NOT_ALLOWED' | 'MEDIA_TOO_LARGE' | 'VALIDATION_ERROR',
  mime: string,
) {
  if (code === 'MEDIA_TYPE_NOT_ALLOWED') return 'Tipo não aceito. Use JPG, PNG, WebP, MP4, MOV ou PDF.';
  if (code === 'MEDIA_TOO_LARGE') {
    const limits = (Object.keys(MEDIA_RULES) as AssetKind[])
      .map((kind) => `${KIND_LABEL[kind]} até ${MEDIA_RULES[kind].maxBytes / MB} MB`)
      .join(', ');
    return `Arquivo grande demais (${mime}). Limites: ${limits}.`;
  }
  return 'Arquivo vazio ou inválido.';
}

const MESSAGES: Record<string, string> = {
  MEDIA_TYPE_NOT_ALLOWED: 'Tipo de arquivo não aceito.',
  MEDIA_TOO_LARGE: 'Arquivo maior que o limite do tipo.',
  MEDIA_UPLOAD_MISMATCH: 'O arquivo enviado não confere com o pedido. Envie de novo.',
};

/** Erro de envio: da API (`ApiError`) ou do PUT no storage. */
export function uploadErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return MESSAGES[error.code] ?? agencyErrorMessage(error);
  return 'Não foi possível enviar o arquivo. Verifique a conexão e tente de novo.';
}
