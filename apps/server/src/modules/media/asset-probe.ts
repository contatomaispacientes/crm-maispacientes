/**
 * Medidas da mídia por leituras parciais, sem decodificar o arquivo (AGE-02.1, ADR-021).
 * Formato não reconhecido, truncado ou incoerente devolve nulo: a regra da rede que depende da
 * medida é pulada. Falha de leitura do storage, ao contrário, sobe (o job tenta de novo).
 */

export interface AssetMeasures {
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

/** Lê até `length` bytes a partir de `offset`; devolve menos no fim do arquivo. */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

const UNKNOWN: AssetMeasures = { width: null, height: null, durationMs: null };

/** Imagens: só o começo do arquivo (design, Regra 11). */
export const IMAGE_HEAD_BYTES = 64 * 1024;
/** Vídeos: bloco de leitura das caixas e teto de leituras, contra arquivo hostil. */
const VIDEO_CHUNK_BYTES = 64 * 1024;
const VIDEO_MAX_READS = 48;
/** Teto de caixas visitadas por nível (um `moov` real tem poucas dezenas). */
const MAX_BOXES = 512;
/** Medida plausível: nem zero, nem absurda. */
const MAX_DIMENSION = 100_000;

export async function probeAsset(read: RangeReader, sizeBytes: number, mime: string): Promise<AssetMeasures> {
  switch (mime) {
    case 'image/jpeg':
    case 'image/png':
    case 'image/webp': {
      const head = await read(0, Math.min(IMAGE_HEAD_BYTES, sizeBytes));
      const size =
        mime === 'image/jpeg' ? jpegSize(head) : mime === 'image/png' ? pngSize(head) : webpSize(head);
      return size ? { ...size, durationMs: null } : UNKNOWN;
    }
    case 'video/mp4':
    case 'video/quicktime':
      return probeIsoMedia(new ChunkedReader(read, sizeBytes), sizeBytes);
    default:
      return UNKNOWN;
  }
}

interface Size {
  width: number;
  height: number;
}

const plausible = (width: number, height: number): Size | null =>
  width > 0 && height > 0 && width <= MAX_DIMENSION && height <= MAX_DIMENSION ? { width, height } : null;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const ascii = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

// --- Imagens -------------------------------------------------------------------------------

/** Marcadores `SOFn` (0xC0–0xCF, menos DHT 0xC4, JPG 0xC8 e DAC 0xCC): altura e largura. */
function jpegSize(bytes: Uint8Array): Size | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const data = view(bytes);
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    // Preenchimento entre segmentos.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Marcadores sem comprimento: TEM, RSTn.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // Início dos dados ou fim da imagem antes do SOF: não há medida.
    if (marker === 0xda || marker === 0xd9) return null;
    const length = data.getUint16(at + 2);
    if (length < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      if (at + 9 > bytes.length) return null;
      return plausible(data.getUint16(at + 7), data.getUint16(at + 5));
    }
    at += 2 + length;
  }
  return null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** O `IHDR` é sempre o primeiro bloco. */
function pngSize(bytes: Uint8Array): Size | null {
  if (bytes.length < 24 || PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte)) return null;
  if (ascii(bytes, 12, 4) !== 'IHDR') return null;
  const data = view(bytes);
  return plausible(data.getUint32(16), data.getUint32(20));
}

function webpSize(bytes: Uint8Array): Size | null {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return null;
  const data = view(bytes);
  switch (ascii(bytes, 12, 4)) {
    case 'VP8 ': {
      // Quadro-chave: 3 bytes de cabeçalho, código 9D 01 2A, largura e altura de 14 bits.
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      return plausible(data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff);
    }
    case 'VP8L': {
      // Assinatura 0x2F e, em 28 bits, largura − 1 e altura − 1 (14 bits cada).
      if (bytes[20] !== 0x2f) return null;
      const bits = data.getUint32(21, true);
      return plausible((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    case 'VP8X': {
      // Tela: largura − 1 e altura − 1 em 24 bits.
      const u24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
      return plausible(u24(24) + 1, u24(27) + 1);
    }
    default:
      return null;
  }
}

// --- MP4 / MOV ----------------------------------------------------------------------------

/** Leituras em blocos com cache: as caixas pequenas do `moov` saem de poucos pedidos ao storage. */
class ChunkedReader {
  private readonly chunks = new Map<number, Uint8Array>();
  private reads = 0;

  constructor(
    private readonly read: RangeReader,
    readonly size: number,
  ) {}

  /** `null` se passar do fim do arquivo ou do teto de leituras. */
  async bytes(offset: number, length: number): Promise<Uint8Array | null> {
    if (offset < 0 || length < 0 || offset + length > this.size) return null;
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      const position = offset + filled;
      const index = Math.floor(position / VIDEO_CHUNK_BYTES);
      const chunk = await this.chunk(index);
      if (!chunk) return null;
      const from = position - index * VIDEO_CHUNK_BYTES;
      const piece = chunk.subarray(from, from + (length - filled));
      if (piece.length === 0) return null;
      out.set(piece, filled);
      filled += piece.length;
    }
    return out;
  }

  private async chunk(index: number): Promise<Uint8Array | null> {
    const cached = this.chunks.get(index);
    if (cached) return cached;
    if (this.reads >= VIDEO_MAX_READS) return null;
    this.reads += 1;
    const start = index * VIDEO_CHUNK_BYTES;
    const chunk = await this.read(start, Math.min(VIDEO_CHUNK_BYTES, this.size - start));
    this.chunks.set(index, chunk);
    return chunk;
  }
}

interface Box {
  type: string;
  /** Início do conteúdo (depois do cabeçalho). */
  start: number;
  end: number;
}

/** Caixas filhas entre `start` e `end`, na ordem. Caixa incoerente encerra a busca. */
async function* boxes(reader: ChunkedReader, start: number, end: number): AsyncGenerator<Box> {
  let at = start;
  for (let count = 0; count < MAX_BOXES && at + 8 <= end; count += 1) {
    const header = await reader.bytes(at, 8);
    if (!header) return;
    const data = view(header);
    let size = data.getUint32(0);
    const type = ascii(header, 4, 4);
    let headerSize = 8;
    if (size === 1) {
      const large = await reader.bytes(at + 8, 8);
      if (!large) return;
      size = Number(view(large).getBigUint64(0));
      headerSize = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < headerSize || at + size > end) return;
    yield { type, start: at + headerSize, end: at + size };
    at += size;
  }
}

async function child(reader: ChunkedReader, parent: Box, type: string): Promise<Box | null> {
  for await (const box of boxes(reader, parent.start, parent.end)) if (box.type === type) return box;
  return null;
}

async function probeIsoMedia(reader: ChunkedReader, sizeBytes: number): Promise<AssetMeasures> {
  let moov: Box | null = null;
  for await (const box of boxes(reader, 0, sizeBytes)) {
    if (box.type === 'moov') {
      moov = box;
      break;
    }
  }
  if (!moov) return UNKNOWN;

  let durationMs: number | null = null;
  let video: Size | null = null;
  let fallback: Size | null = null;
  for await (const box of boxes(reader, moov.start, moov.end)) {
    if (box.type === 'mvhd') durationMs = await movieDuration(reader, box);
    if (box.type !== 'trak' || video) continue;
    const tkhd = await child(reader, box, 'tkhd');
    const size = tkhd && (await trackSize(reader, tkhd));
    if (!size) continue;
    if (await isVideoTrack(reader, box)) video = size;
    else fallback ??= size;
  }
  const size = video ?? fallback;
  return { width: size?.width ?? null, height: size?.height ?? null, durationMs };
}

async function movieDuration(reader: ChunkedReader, mvhd: Box): Promise<number | null> {
  const head = await reader.bytes(mvhd.start, Math.min(32, mvhd.end - mvhd.start));
  if (!head || head.length < 20) return null;
  const data = view(head);
  const version = head[0];
  let timescale: number;
  let duration: number;
  if (version === 1) {
    if (head.length < 32) return null;
    timescale = data.getUint32(20);
    const raw = data.getBigUint64(24);
    if (raw === 0xffffffffffffffffn) return null;
    duration = Number(raw);
  } else {
    timescale = data.getUint32(12);
    duration = data.getUint32(16);
    // Duração desconhecida.
    if (duration === 0xffffffff) return null;
  }
  if (timescale === 0 || duration === 0) return null;
  const ms = Math.round((duration * 1000) / timescale);
  return Number.isSafeInteger(ms) && ms <= 0x7fffffff ? ms : null;
}

/** `hdlr` de `mdia` com tipo `vide`. */
async function isVideoTrack(reader: ChunkedReader, trak: Box): Promise<boolean> {
  const mdia = await child(reader, trak, 'mdia');
  const hdlr = mdia && (await child(reader, mdia, 'hdlr'));
  if (!hdlr) return false;
  const head = await reader.bytes(hdlr.start, Math.min(12, hdlr.end - hdlr.start));
  return !!head && head.length === 12 && ascii(head, 8, 4) === 'vide';
}

/**
 * Largura e altura do `tkhd` (16.16) com a matriz de exibição: girado 90° ou 270° troca os lados.
 * Faixa de áudio tem 0 × 0 e é descartada por `plausible`.
 */
async function trackSize(reader: ChunkedReader, tkhd: Box): Promise<Size | null> {
  const head = await reader.bytes(tkhd.start, Math.min(96, tkhd.end - tkhd.start));
  if (!head) return null;
  const v1 = head[0] === 1;
  const matrixAt = v1 ? 52 : 40;
  const sizeAt = v1 ? 88 : 76;
  if (head.length < sizeAt + 8) return null;
  const data = view(head);
  const width = Math.round(data.getUint32(sizeAt) / 65536);
  const height = Math.round(data.getUint32(sizeAt + 4) / 65536);
  const a = data.getInt32(matrixAt);
  const b = data.getInt32(matrixAt + 4);
  const c = data.getInt32(matrixAt + 12);
  const d = data.getInt32(matrixAt + 16);
  const quarterTurn = a === 0 && d === 0 && b !== 0 && c !== 0;
  return quarterTurn ? plausible(height, width) : plausible(width, height);
}
