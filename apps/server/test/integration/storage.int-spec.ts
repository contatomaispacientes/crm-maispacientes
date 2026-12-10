/**
 * Storage contra o RustFS: `put` e `copy` (fotos das contas, CON-04.4), leituras parciais
 * (medição, ADR-021) e links de leitura assinados (AGE-07.6).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { parseEnv } from '../../src/config/env';
import { S3StorageAdapter } from '../../src/integrations/storage/s3-storage.adapter';
import { StoragePublicEndpointMissingError } from '../../src/integrations/storage/storage.adapter';
import { testEnv } from '../test-api';

let storage: S3StorageAdapter;

beforeAll(() => {
  storage = new S3StorageAdapter(parseEnv(testEnv()));
});

afterAll(() => storage.onModuleDestroy());

const download = async (key: string) => {
  const res = await fetch(`${inject('mediaPublicUrl')}/${key}`);
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
};

describe('storage: put e copy', () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const prefix = `locations/${randomUUID()}`;

  it('[CON-04.4] put grava o objeto com o tipo informado', async () => {
    const key = `${prefix}/oauth/${randomUUID()}/0`;
    await storage.put(key, bytes, 'image/png');
    await expect(storage.head(key)).resolves.toEqual({ sizeBytes: bytes.length, mime: 'image/png' });
    await expect(download(key)).resolves.toEqual({ status: 200, bytes });
  });

  it('[CON-04.4] copy duplica conteúdo e tipo e mantém a origem', async () => {
    const from = `${prefix}/oauth/${randomUUID()}/1`;
    const to = `${prefix}/social-accounts/${randomUUID()}/avatar`;
    await storage.put(from, bytes, 'image/jpeg');
    await storage.copy(from, to);
    await expect(storage.head(to)).resolves.toEqual({ sizeBytes: bytes.length, mime: 'image/jpeg' });
    await expect(storage.head(from)).resolves.not.toBeNull();
    await expect(download(to)).resolves.toEqual({ status: 200, bytes });
  });

  it('[CON-04.4] copy de objeto inexistente é erro', async () => {
    await expect(storage.copy(`${prefix}/nada`, `${prefix}/destino`)).rejects.toThrow();
  });
});

describe('storage: leituras parciais e links de leitura', () => {
  const bytes = new Uint8Array(Array.from({ length: 1000 }, (_, i) => i % 256));
  const key = `locations/${randomUUID()}/assets/${randomUUID()}`;

  beforeAll(() => storage.put(key, bytes, 'video/mp4'));

  it('[AGE-02.1] readRange devolve só a faixa pedida, menos no fim e vazio depois dele', async () => {
    await expect(storage.readRange(key, 10, 5)).resolves.toEqual(bytes.subarray(10, 15));
    await expect(storage.readRange(key, 990, 64)).resolves.toEqual(bytes.subarray(990));
    expect((await storage.readRange(key, 5000, 10)).length).toBe(0);
    expect((await storage.readRange(key, 0, 0)).length).toBe(0);
    await expect(storage.readRange(key, -1, 10)).rejects.toThrow(RangeError);
    await expect(storage.readRange(`${key}-nada`, 0, 10)).rejects.toThrow();
  });

  it('[AGE-07.6] openRead entrega o objeto inteiro como fluxo', async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of await storage.openRead(key)) chunks.push(chunk as Buffer);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
  });

  it('[AGE-NF6][AGE-07.6] presignGet usa o endereço público e vence em até 1 h', async () => {
    const publicStorage = new S3StorageAdapter(
      parseEnv(testEnv({ STORAGE_PUBLIC_ENDPOINT: 'https://media.exemplo.com.br' })),
    );
    try {
      const url = new URL(await publicStorage.presignGet(key, 3600));
      expect(url.origin).toBe('https://media.exemplo.com.br');
      expect(url.pathname).toBe(`/crm-media/${key}`);
      expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
      await expect(publicStorage.presignGet(key, 3601)).rejects.toThrow(RangeError);
      await expect(publicStorage.presignGet(key, 0)).rejects.toThrow(RangeError);
    } finally {
      publicStorage.onModuleDestroy();
    }
  });

  it('[AGE-07.6] o link assinado baixa a mídia sem credencial', async () => {
    const signed = new S3StorageAdapter(parseEnv(testEnv({ STORAGE_PUBLIC_ENDPOINT: inject('s3Endpoint') })));
    try {
      const res = await fetch(await signed.presignGet(key, 60));
      expect(res.status).toBe(200);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    } finally {
      signed.onModuleDestroy();
    }
  });

  it('[AGE-07.6] sem endereço público, presignGet recusa com erro claro', async () => {
    await expect(storage.presignGet(key, 60)).rejects.toThrow(StoragePublicEndpointMissingError);
  });
});
