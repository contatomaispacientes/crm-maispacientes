/** `put` e `copy` do storage contra o RustFS: fotos das contas e dos candidatos (CON-04.4). */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { parseEnv } from '../../src/config/env';
import { S3StorageAdapter } from '../../src/integrations/storage/s3-storage.adapter';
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
