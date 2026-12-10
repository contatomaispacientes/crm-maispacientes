import { HttpStatus } from '@nestjs/common';
import { DEFAULT_ERRORS, DomainException } from '../../common/filters/domain-exception.filter';

/** FND-09.2 */
export const mediaTypeNotAllowed = () =>
  new DomainException(
    'MEDIA_TYPE_NOT_ALLOWED',
    'Tipo de arquivo não aceito. Envie JPEG, PNG, WebP, MP4, MOV ou PDF',
  );

/** FND-09.2 */
export const mediaTooLarge = () =>
  new DomainException(
    'MEDIA_TOO_LARGE',
    'Arquivo grande demais. Limites: imagem 30 MB, vídeo 1 GB, PDF 100 MB',
  );

/** FND-09.3 */
export const mediaUploadMismatch = () =>
  new DomainException(
    'MEDIA_UPLOAD_MISMATCH',
    'O arquivo enviado não confere com o informado. Envie novamente',
  );

/** Asset inexistente ou de outra sub-conta: a mesma resposta (FND-06.3). */
export const assetNotFound = () =>
  new DomainException(DEFAULT_ERRORS[404]!.code, DEFAULT_ERRORS[404]!.message, HttpStatus.NOT_FOUND);

/** ADR-021, spec 02: mídia de post ainda não encerrado não sai da biblioteca. */
export const assetInUse = () =>
  new DomainException(
    'ASSET_IN_USE',
    'Esta mídia está em um post que ainda não foi publicado. Tire-a do post ou apague o post antes',
    HttpStatus.CONFLICT,
  );
