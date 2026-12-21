import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import https from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { BlockList, isIP } from 'node:net';

/**
 * Download de mídia por link para o `enviar_midia` (MCP-03.0, spec 14 seção 3.4), contra SSRF:
 * só `https` na 443, todos os endereços do host conferidos, conexão presa ao IP conferido,
 * redirecionamentos conferidos de novo, tempo total, corte de tamanho e tipo pela assinatura.
 * Nunca registra a URL: no máximo o host (a query pode ter token).
 */

export interface SafeFetchOptions {
  maxBytes: number;
  timeoutMs: number;
  /** Padrão 3. */
  maxRedirects?: number;
  /** Tipos aceitos (detectados pela assinatura). Sem a lista, vale qualquer tipo reconhecido. */
  allowedMimes?: readonly string[];
  /**
   * Endereços públicos recusados além dos privados (o IP público do próprio servidor, por
   * exemplo: `MCP_BLOCKED_ADDRESSES`). IPv4 ou IPv6 literais.
   */
  blockedAddresses?: readonly string[];
}

export interface SafeFetchResult {
  bytes: Uint8Array;
  /** Detectado pelos primeiros bytes, nunca pelo `Content-Type`. */
  mime: string;
  finalUrl: string;
}

export type SafeFetchErrorCode =
  | 'URL_NOT_ALLOWED'
  | 'ADDRESS_NOT_ALLOWED'
  | 'TOO_LARGE'
  | 'TIMEOUT'
  | 'HTTP_ERROR'
  | 'TYPE_NOT_ALLOWED'
  | 'TOO_MANY_REDIRECTS'
  | 'NETWORK';

export class SafeFetchError extends Error {
  constructor(public readonly code: SafeFetchErrorCode) {
    super(`safe-fetch: ${code}`);
    this.name = 'SafeFetchError';
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Resolve todos os endereços do host (IPv4 e IPv6). */
export type SafeFetchLookup = (hostname: string) => Promise<ResolvedAddress[]>;

export interface TransportRequest {
  url: URL;
  /** IP já conferido: a conexão vai nele, sem nova resolução; SNI e Host seguem o nome da URL. */
  address: ResolvedAddress;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array>;
  /** Fecha a conexão sem ler o resto do corpo. */
  destroy(): void;
}

export type SafeFetchRequest = (req: TransportRequest) => Promise<TransportResponse>;

export interface SafeFetchDeps {
  lookup?: SafeFetchLookup;
  request?: SafeFetchRequest;
}

const DEFAULT_MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// ---------------------------------------------------------------------------------------------
// Endereços

const blockedV4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "esta rede" / não especificado
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local (metadados de nuvem)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24], // atribuições do IETF
  ['192.0.2.0', 24], // documentação
  ['192.88.99.0', 24], // relay 6to4
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // testes de desempenho
  ['198.51.100.0', 24], // documentação
  ['203.0.113.0', 24], // documentação
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reservado + broadcast
] as const) {
  blockedV4.addSubnet(net, prefix, 'ipv4');
}

/** IPv6 público é só `2000::/3`; dentro dele, estes blocos especiais também ficam de fora. */
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
for (const [net, prefix] of [
  ['2001::', 23], // atribuições do IETF (Teredo, ORCHID, …)
  ['2001:db8::', 32], // documentação
  ['2002::', 16], // 6to4 (embute IPv4 arbitrário)
  ['3fff::', 20], // documentação
] as const) {
  blockedV6.addSubnet(net, prefix, 'ipv6');
}

/** IPv4 embutido em `::ffff:a.b.c.d` (ou `::ffff:XXXX:XXXX`), ou `null`. */
function mappedV4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted) return dotted[1] ?? null;
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const hi = Number.parseInt(hex[1] ?? '', 16);
    const lo = Number.parseInt(hex[2] ?? '', 16);
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return null;
}

/** `true` só para endereço público de unicast. Qualquer coisa estranha é recusada. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family !== 6) return false;
  const v4 = mappedV4(address);
  if (v4 !== null) return isIP(v4) === 4 && !blockedV4.check(v4, 'ipv4');
  return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
}

// ---------------------------------------------------------------------------------------------
// URL

function parseAllowedUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError('URL_NOT_ALLOWED');
  }
  // `new URL` normaliza `:443` para vazio em https: qualquer porta explícita restante é outra.
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    throw new SafeFetchError('URL_NOT_ALLOWED');
  }
  if (hostOf(url) === '') throw new SafeFetchError('URL_NOT_ALLOWED');
  return url;
}

/** Hostname sem os colchetes do IPv6 literal. */
function hostOf(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, '$1');
}

const defaultLookup: SafeFetchLookup = async (hostname) => {
  const found = await dnsLookup(hostname, { all: true, order: 'verbatim' });
  return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
};

/** Lista extra de endereços recusados, comparados na forma canônica do `BlockList`. */
function extraBlockList(addresses: readonly string[] | undefined): BlockList | null {
  if (!addresses || addresses.length === 0) return null;
  const list = new BlockList();
  for (const address of addresses) {
    const family = isIP(address);
    if (family === 4) list.addAddress(address, 'ipv4');
    else if (family === 6) list.addAddress(address, 'ipv6');
  }
  return list;
}

function isBlockedExtra(address: string, list: BlockList | null): boolean {
  if (!list) return false;
  const family = isIP(address);
  if (family === 4) return list.check(address, 'ipv4');
  if (family !== 6) return true;
  const v4 = mappedV4(address);
  if (v4 !== null) return list.check(v4, 'ipv4');
  return list.check(address, 'ipv6');
}

async function resolveChecked(
  url: URL,
  lookup: SafeFetchLookup,
  extra: BlockList | null = null,
): Promise<ResolvedAddress> {
  const host = hostOf(url);
  const literal = isIP(host);
  let addresses: ResolvedAddress[];
  if (literal !== 0) {
    addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await lookup(host);
    } catch {
      throw new SafeFetchError('NETWORK');
    }
  }
  if (addresses.length === 0) throw new SafeFetchError('NETWORK');
  // Um endereço proibido basta para recusar o host inteiro (evita escolha do resolvedor).
  if (addresses.some((a) => !isPublicAddress(a.address) || isBlockedExtra(a.address, extra))) {
    throw new SafeFetchError('ADDRESS_NOT_ALLOWED');
  }
  const first = addresses[0];
  if (!first) throw new SafeFetchError('NETWORK');
  return first;
}

// ---------------------------------------------------------------------------------------------
// Transporte padrão (node:https)

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** `lookup` da conexão que sempre devolve o IP já conferido (sem nova resolução). */
export function pinnedLookup(address: ResolvedAddress) {
  return (_hostname: string, options: { all?: boolean }, callback: LookupCallback): void => {
    if (options.all) callback(null, [{ address: address.address, family: address.family }]);
    else callback(null, address.address, address.family);
  };
}

const httpsRequest: SafeFetchRequest = ({ url, address, signal }) =>
  new Promise<TransportResponse>((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'GET',
        // Agente próprio: nenhum socket reaproveitado de outra resolução.
        agent: false,
        lookup: pinnedLookup(address) as unknown as https.RequestOptions['lookup'],
        signal,
        headers: { accept: 'image/*,video/*', 'user-agent': 'crmsociais-media-fetch' },
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          destroy: () => res.destroy(),
        });
      },
    );
    req.on('error', reject);
    req.end();
  });

// ---------------------------------------------------------------------------------------------
// Tipo pela assinatura

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((b, i) => bytes[offset + i] === b);
}

/** Tipo de imagem ou vídeo pelos primeiros bytes, ou `null` se não reconhecido. */
export function detectMime(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF') {
    const form = ascii(bytes, 8, 12);
    if (form === 'WEBP') return 'image/webp';
    if (form === 'AVI ') return 'video/x-msvideo';
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return ascii(bytes, 0, Math.min(bytes.length, 64)).includes('webm') ? 'video/webm' : 'video/x-matroska';
  }
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (brand === 'qt  ') return 'video/quicktime';
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'image/heic';
    if (brand.startsWith('3gp') || brand.startsWith('3g2')) return 'video/3gpp';
    if (
      ['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'dash', 'M4V ', 'MSNV'].includes(brand)
    ) {
      return 'video/mp4';
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// safeFetch

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

async function readLimited(res: TransportResponse, maxBytes: number): Promise<Uint8Array> {
  const declared = headerValue(res.headers, 'content-length');
  if (declared !== undefined && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    res.destroy();
    throw new SafeFetchError('TOO_LARGE');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      res.destroy();
      throw new SafeFetchError('TOO_LARGE');
    }
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchChain(
  start: string,
  options: SafeFetchOptions,
  lookup: SafeFetchLookup,
  request: SafeFetchRequest,
  signal: AbortSignal,
): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const extra = extraBlockList(options.blockedAddresses);
  let url = parseAllowedUrl(start);
  for (let hop = 0; ; hop++) {
    const address = await resolveChecked(url, lookup, extra);
    signal.throwIfAborted();
    let res: TransportResponse;
    try {
      res = await request({ url, address, signal });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new SafeFetchError('NETWORK');
    }
    if (REDIRECT_STATUSES.has(res.status)) {
      res.destroy();
      const location = headerValue(res.headers, 'location');
      if (!location) throw new SafeFetchError('HTTP_ERROR');
      if (hop >= maxRedirects) throw new SafeFetchError('TOO_MANY_REDIRECTS');
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new SafeFetchError('URL_NOT_ALLOWED');
      }
      url = parseAllowedUrl(next);
      continue;
    }
    if (res.status < 200 || res.status > 299) {
      res.destroy();
      throw new SafeFetchError('HTTP_ERROR');
    }
    const bytes = await readLimited(res, options.maxBytes);
    const mime = detectMime(bytes);
    if (mime === null || (options.allowedMimes && !options.allowedMimes.includes(mime))) {
      throw new SafeFetchError('TYPE_NOT_ALLOWED');
    }
    return { bytes, mime, finalUrl: url.toString() };
  }
}

/** Baixa `url` com as defesas contra SSRF da spec 14 (seção 3.4). Falhas são `SafeFetchError`. */
export async function safeFetch(
  url: string,
  options: SafeFetchOptions,
  deps: SafeFetchDeps = {},
): Promise<SafeFetchResult> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new SafeFetchError('TIMEOUT'));
    }, options.timeoutMs);
  });
  const work = fetchChain(
    url,
    options,
    deps.lookup ?? defaultLookup,
    deps.request ?? httpsRequest,
    controller.signal,
  );
  // O trabalho abortado ainda rejeita depois; a rejeição não pode ficar sem tratamento.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, timeout]);
  } catch (err) {
    if (err instanceof SafeFetchError) throw err;
    if (controller.signal.aborted) throw new SafeFetchError('TIMEOUT');
    throw new SafeFetchError('NETWORK');
  } finally {
    clearTimeout(timer);
  }
}
