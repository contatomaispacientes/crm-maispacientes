import type { Readable } from 'node:stream';

export interface PresignPutInput {
  key: string;
  mime: string;
  sizeBytes: number;
  expiresInSeconds: number;
}

/** AGE-NF6: link de leitura assinado vence em até 1 hora. */
export const MAX_READ_LINK_SECONDS = 60 * 60;

/** Sem `STORAGE_PUBLIC_ENDPOINT`, nenhuma rede consegue baixar do nosso storage. */
export class StoragePublicEndpointMissingError extends Error {
  constructor() {
    super('STORAGE_PUBLIC_ENDPOINT não configurado: sem link de leitura para as redes');
    this.name = 'StoragePublicEndpointMissingError';
  }
}

export interface StoredObject {
  sizeBytes: number;
  mime: string;
}

/** Storage de mídia (ADR-006). O domínio fala só com este contrato, nunca com o SDK. */
export abstract class StorageAdapter {
  /** URL de `PUT` com `Content-Type` e `Content-Length` assinados: outro envio é recusado. */
  abstract presignPut(input: PresignPutInput): Promise<string>;
  /** Gravação feita pelo servidor (fotos das contas sociais, CON-04.4). */
  abstract put(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  /** Copia conteúdo e tipo; a origem continua. Origem inexistente é erro. */
  abstract copy(from: string, to: string): Promise<void>;
  /** `null` quando o objeto não existe. Qualquer outra falha é erro. */
  abstract head(key: string): Promise<StoredObject | null>;
  /**
   * Até `length` bytes a partir de `offset` (leitura parcial, ADR-021). No fim do arquivo devolve
   * menos; depois dele, vazio. Objeto inexistente é erro.
   */
  abstract readRange(key: string, offset: number, length: number): Promise<Uint8Array>;
  /** O objeto inteiro como fluxo, sem carregar na memória (upload pelo servidor, AGE-07.6). */
  abstract openRead(key: string): Promise<Readable>;
  /**
   * Link de `GET` assinado no endereço público, para a rede baixar a mídia (AGE-07.6). Validade
   * de no máximo 1 hora (AGE-NF6). Sem endereço público: `StoragePublicEndpointMissingError`.
   */
  abstract presignGet(key: string, expiresInSeconds: number): Promise<string>;
  /** Idempotente: apagar o que não existe não é erro. */
  abstract delete(key: string): Promise<void>;
}
