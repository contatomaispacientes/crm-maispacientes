/** Medição da mídia por cabeçalhos (AGE-02.1, ADR-021), com amostras reais em test/fixtures/media. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IMAGE_HEAD_BYTES, probeAsset, type RangeReader } from './asset-probe';

const FIXTURES = join(__dirname, '../../../test/fixtures/media');
const fixture = (name: string) => readFileSync(join(FIXTURES, name));

/** Leitor por faixa sobre um buffer, contando bytes e pedidos. */
function reader(bytes: Uint8Array) {
  const stats = { bytes: 0, reads: 0 };
  const read: RangeReader = async (offset, length) => {
    stats.reads += 1;
    const piece = bytes.subarray(offset, offset + length);
    stats.bytes += piece.length;
    return piece;
  };
  return { read, stats };
}

const probe = (bytes: Uint8Array, mime: string) => {
  const { read, stats } = reader(bytes);
  return probeAsset(read, bytes.length, mime).then((measures) => ({ measures, stats }));
};

/** Caixa ISO de `size` bytes com o tipo dado (conteúdo zerado). */
function box(type: string, size: number): Uint8Array {
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(Buffer.from(type, 'ascii'), 4);
  return out;
}

const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

describe('[AGE-02.1] medidas de imagens', () => {
  it.each([
    ['progressive.jpg', 'image/jpeg', 64, 48],
    ['image.png', 'image/png', 40, 30],
    ['lossy.webp', 'image/webp', 50, 20],
    ['lossless.webp', 'image/webp', 51, 21],
    ['extended.webp', 'image/webp', 52, 22],
  ])('[AGE-02.1] %s → %i × %i, sem duração', async (name, mime, width, height) => {
    const { measures } = await probe(fixture(name), mime);
    expect(measures).toEqual({ width, height, durationMs: null });
  });

  it('[AGE-02.1] imagem grande: lê só o começo, nunca o arquivo inteiro', async () => {
    const big = concat(fixture('progressive.jpg'), new Uint8Array(8 * 1024 * 1024));
    const { measures, stats } = await probe(big, 'image/jpeg');
    expect(measures).toMatchObject({ width: 64, height: 48 });
    expect(stats.bytes).toBeLessThanOrEqual(IMAGE_HEAD_BYTES);
  });
});

describe('[AGE-02.1] medidas de vídeos', () => {
  it.each([
    ['moov-start.mp4', 'video/mp4', 64, 36, 2000],
    ['moov-end.mp4', 'video/mp4', 64, 36, 2000],
    ['clip.mov', 'video/quicktime', 48, 32, 1500],
    ['rotated.mp4', 'video/mp4', 36, 64, 2000],
  ])('[AGE-02.1] %s → %i × %i, %i ms', async (name, mime, width, height, durationMs) => {
    const { measures } = await probe(fixture(name), mime);
    expect(measures.width).toBe(width);
    expect(measures.height).toBe(height);
    expect(measures.durationMs).toBeGreaterThanOrEqual(durationMs);
    expect(measures.durationMs).toBeLessThan(durationMs + 100);
  });

  it('[AGE-02.1] mídia longa antes do moov: pula a caixa sem ler o conteúdo', async () => {
    const mp4 = fixture('moov-end.mp4');
    const ftypSize = new DataView(mp4.buffer, mp4.byteOffset).getUint32(0);
    const padded = concat(mp4.subarray(0, ftypSize), box('free', 32 * 1024 * 1024), mp4.subarray(ftypSize));
    const { measures, stats } = await probe(padded, 'video/mp4');
    expect(measures).toMatchObject({ width: 64, height: 36 });
    expect(stats.bytes).toBeLessThan(512 * 1024);
    expect(stats.bytes).toBeLessThan(padded.length / 10);
  });
});

describe('[AGE-02.1] formato desconhecido ou arquivo truncado deixa nulo, sem erro', () => {
  const nothing = { width: null, height: null, durationMs: null };

  it.each([
    ['progressive.jpg', 'image/jpeg', 100],
    ['image.png', 'image/png', 20],
    ['lossy.webp', 'image/webp', 26],
    ['moov-start.mp4', 'video/mp4', 200],
    ['moov-end.mp4', 'video/mp4', 6000],
  ])('[AGE-02.1] %s truncado em %i bytes', async (name, mime, cut) => {
    const { measures } = await probe(fixture(name).subarray(0, cut), mime);
    expect(measures).toEqual(nothing);
  });

  it.each([
    ['PNG declarado como JPEG', 'image.png', 'image/jpeg'],
    ['JPEG declarado como WebP', 'progressive.jpg', 'image/webp'],
    ['imagem declarada como vídeo', 'image.png', 'video/mp4'],
    ['PDF', 'image.png', 'application/pdf'],
  ])('[AGE-02.1] %s', async (_label, name, mime) => {
    const { measures } = await probe(fixture(name), mime);
    expect(measures).toEqual(nothing);
  });

  it('[AGE-02.1] bytes aleatórios e caixas incoerentes', async () => {
    const random = new Uint8Array(4096).map((_, i) => (i * 7919) % 251);
    for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime']) {
      expect((await probe(random, mime)).measures).toEqual(nothing);
    }
    // Tamanho de caixa maior que o arquivo, e caixa de tamanho menor que o cabeçalho.
    const liar = concat(box('ftyp', 16), box('moov', 8));
    new DataView(liar.buffer).setUint32(16, 1_000_000);
    expect((await probe(liar, 'video/mp4')).measures).toEqual(nothing);
    const tiny = box('ftyp', 16);
    new DataView(tiny.buffer).setUint32(0, 4);
    expect((await probe(tiny, 'video/mp4')).measures).toEqual(nothing);
  });

  it('[AGE-02.1] falha de leitura do storage sobe (o job tenta de novo)', async () => {
    const failing: RangeReader = () => Promise.reject(new Error('storage fora'));
    await expect(probeAsset(failing, 1000, 'video/mp4')).rejects.toThrow('storage fora');
  });
});
