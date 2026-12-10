import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import {
  MAX_READ_LINK_SECONDS,
  type PresignPutInput,
  StorageAdapter,
  StoragePublicEndpointMissingError,
  type StoredObject,
} from './storage.adapter';

/** Só S3 puro: o mesmo código atende o R2 e o RustFS (ADR-013). */
@Injectable()
export class S3StorageAdapter extends StorageAdapter implements OnModuleDestroy {
  private readonly client: S3Client;
  /** Só assina links de leitura: o host entra na assinatura, então é o endereço que a rede usa. */
  private readonly publicClient: S3Client | null;
  private readonly bucket: string;

  constructor(@Inject(ENV) env: Env) {
    super();
    this.bucket = env.S3_BUCKET_MEDIA;
    const client = (endpoint: string) =>
      new S3Client({
        endpoint,
        region: env.S3_REGION,
        forcePathStyle: true,
        credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
        // Sem isto o SDK assina um checksum do corpo vazio na URL, e o envio do navegador é recusado.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    this.client = client(env.S3_ENDPOINT);
    this.publicClient = env.STORAGE_PUBLIC_ENDPOINT ? client(env.STORAGE_PUBLIC_ENDPOINT) : null;
  }

  presignPut({ key, mime, sizeBytes, expiresInSeconds }: PresignPutInput): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: mime,
      ContentLength: sizeBytes,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: expiresInSeconds,
      // Por padrão o presigner deixa o Content-Type fora da assinatura.
      signableHeaders: new Set(['content-type', 'content-length']),
    });
  }

  async put(key: string, bytes: Uint8Array, mime: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: mime }),
    );
  }

  async copy(from: string, to: string): Promise<void> {
    // O CopySource vai num cabeçalho: precisa de codificação de URL.
    const source = encodeURI(`${this.bucket}/${from}`);
    await this.client.send(new CopyObjectCommand({ Bucket: this.bucket, CopySource: source, Key: to }));
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { sizeBytes: result.ContentLength ?? -1, mime: result.ContentType ?? '' };
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return null;
      throw error;
    }
  }

  async readRange(key: string, offset: number, length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0)
      throw new RangeError('faixa de leitura inválida');
    if (length === 0) return new Uint8Array();
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: `bytes=${offset}-${offset + length - 1}`,
        }),
      );
      const bytes = await result.Body!.transformToByteArray();
      // Servidor que ignora o Range devolveria o arquivo inteiro: corta para o pedido.
      return result.ContentRange ? bytes.subarray(0, length) : bytes.subarray(offset, offset + length);
    } catch (error) {
      // Começo depois do fim do arquivo.
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 416)
        return new Uint8Array();
      throw error;
    }
  }

  async openRead(key: string): Promise<Readable> {
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!(result.Body instanceof Readable)) throw new Error('corpo do objeto não é um fluxo');
    return result.Body;
  }

  async presignGet(key: string, expiresInSeconds: number): Promise<string> {
    if (
      !Number.isInteger(expiresInSeconds) ||
      expiresInSeconds < 1 ||
      expiresInSeconds > MAX_READ_LINK_SECONDS
    )
      throw new RangeError(`validade do link de leitura deve ficar entre 1 e ${MAX_READ_LINK_SECONDS} s`);
    if (!this.publicClient) throw new StoragePublicEndpointMissingError();
    return getSignedUrl(this.publicClient, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: expiresInSeconds,
    });
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  onModuleDestroy() {
    this.client.destroy();
    this.publicClient?.destroy();
  }
}
