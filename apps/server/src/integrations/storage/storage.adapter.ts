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
  /** `null` quando o objeto não existe. Qualquer outra falha é erro. */
  abstract head(key: string): Promise<StoredObject | null>;
  /** Idempotente: apagar o que não existe não é erro. */
  abstract delete(key: string): Promise<void>;
}
