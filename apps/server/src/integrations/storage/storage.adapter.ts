export interface PresignPutInput {
  key: string;
  mime: string;
  sizeBytes: number;
  expiresInSeconds: number;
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
  /** Idempotente: apagar o que não existe não é erro. */
  abstract delete(key: string): Promise<void>;
}
