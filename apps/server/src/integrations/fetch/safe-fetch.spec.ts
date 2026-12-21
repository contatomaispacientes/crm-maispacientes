import { describe, expect, it, vi } from 'vitest';
import {
  detectMime,
  isPublicAddress,
  pinnedLookup,
  safeFetch,
  SafeFetchError,
  type ResolvedAddress,
  type SafeFetchErrorCode,
  type SafeFetchLookup,
  type SafeFetchRequest,
  type TransportResponse,
} from './safe-fetch';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const PUBLIC: ResolvedAddress = { address: '93.184.216.34', family: 4 };
const OPTIONS = { maxBytes: 1024, timeoutMs: 1000, allowedMimes: ['image/jpeg', 'video/mp4'] };

function lookupOf(table: Record<string, ResolvedAddress[]>): SafeFetchLookup {
  return (host) => Promise.resolve(table[host] ?? []);
}

function response(
  status: number,
  body: Uint8Array[] = [],
  headers: Record<string, string> = {},
): TransportResponse {
  return {
    status,
    headers,
    body: (async function* () {
      for (const chunk of body) yield chunk;
    })(),
    destroy: vi.fn(),
  };
}

async function codeOf(promise: Promise<unknown>): Promise<SafeFetchErrorCode> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof SafeFetchError) return err.code;
    throw err;
  }
  throw new Error('esperava SafeFetchError');
}

describe('safeFetch', () => {
  it('[MCP-03.0] baixa um JPEG de host público e detecta o tipo pela assinatura', async () => {
    const request = vi.fn<SafeFetchRequest>(() => Promise.resolve(response(200, [JPEG])));
    const result = await safeFetch('https://cdn.exemplo.com/foto.jpg?token=x', OPTIONS, {
      lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
      request,
    });
    expect(result.mime).toBe('image/jpeg');
    expect(result.bytes).toEqual(JPEG);
    expect(result.finalUrl).toBe('https://cdn.exemplo.com/foto.jpg?token=x');
    // A conexão usa o IP já conferido, com o nome original na URL (SNI e Host).
    expect(request.mock.calls[0]?.[0].address).toEqual(PUBLIC);
    expect(request.mock.calls[0]?.[0].url.hostname).toBe('cdn.exemplo.com');
  });

  it.each([
    ['IP privado', 'https://interno.exemplo.com/a.jpg', [{ address: '10.0.0.5', family: 4 }]],
    ['192.168', 'https://interno.exemplo.com/a.jpg', [{ address: '192.168.1.1', family: 4 }]],
    ['localhost', 'https://localhost/a.jpg', [{ address: '127.0.0.1', family: 4 }]],
    ['::1', 'https://interno.exemplo.com/a.jpg', [{ address: '::1', family: 6 }]],
    ['::ffff:127.0.0.1', 'https://interno.exemplo.com/a.jpg', [{ address: '::ffff:127.0.0.1', family: 6 }]],
    [
      'metadados 169.254.169.254',
      'https://interno.exemplo.com/a.jpg',
      [{ address: '169.254.169.254', family: 4 }],
    ],
    ['CGNAT 100.64', 'https://interno.exemplo.com/a.jpg', [{ address: '100.64.1.2', family: 4 }]],
    ['ULA fd00::', 'https://interno.exemplo.com/a.jpg', [{ address: 'fd00::1', family: 6 }]],
    ['link-local fe80::', 'https://interno.exemplo.com/a.jpg', [{ address: 'fe80::1', family: 6 }]],
    [
      'um público e um privado',
      'https://interno.exemplo.com/a.jpg',
      [PUBLIC, { address: '172.16.0.1', family: 4 }],
    ],
  ] as const)('[MCP-03.0] recusa host que resolve para %s', async (_name, url, addresses) => {
    const request = vi.fn<SafeFetchRequest>();
    const host = new URL(url).hostname;
    const code = await codeOf(
      safeFetch(url, OPTIONS, { lookup: lookupOf({ [host]: [...addresses] }), request }),
    );
    expect(code).toBe('ADDRESS_NOT_ALLOWED');
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'https://127.0.0.1/a.jpg',
    'https://[::1]/a.jpg',
    'https://[::ffff:127.0.0.1]/a.jpg',
    'https://169.254.169.254/latest/meta-data',
    'https://2130706433/a.jpg',
  ])('[MCP-03.0] recusa IP literal interno %s sem resolver', async (url) => {
    const lookup = vi.fn<SafeFetchLookup>();
    const request = vi.fn<SafeFetchRequest>();
    expect(await codeOf(safeFetch(url, OPTIONS, { lookup, request }))).toBe('ADDRESS_NOT_ALLOWED');
    expect(lookup).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'http://cdn.exemplo.com/a.jpg',
    'https://cdn.exemplo.com:8443/a.jpg',
    'https://user:senha@cdn.exemplo.com/a.jpg',
    'ftp://cdn.exemplo.com/a.jpg',
    'file:///etc/passwd',
    'não é url',
  ])('[MCP-03.0] recusa URL fora da regra: %s', async (url) => {
    const request = vi.fn<SafeFetchRequest>();
    const code = await codeOf(
      safeFetch(url, OPTIONS, { lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }), request }),
    );
    expect(code).toBe('URL_NOT_ALLOWED');
    expect(request).not.toHaveBeenCalled();
  });

  it('[MCP-03.0] recusa o IP público do próprio servidor (blockedAddresses), inclusive mapeado em IPv6', async () => {
    const request = vi.fn<SafeFetchRequest>();
    const options = { ...OPTIONS, blockedAddresses: ['93.184.216.34', '2606:4700::1'] };
    for (const addresses of [
      [PUBLIC],
      [{ address: '::ffff:93.184.216.34', family: 6 } as const],
      [{ address: '2606:4700:0:0:0:0:0:1', family: 6 } as const],
    ]) {
      const code = await codeOf(
        safeFetch('https://vps.exemplo.com/a.jpg', options, {
          lookup: lookupOf({ 'vps.exemplo.com': addresses }),
          request,
        }),
      );
      expect(code).toBe('ADDRESS_NOT_ALLOWED');
    }
    expect(request).not.toHaveBeenCalled();
    const other = await safeFetch('https://cdn.exemplo.com/a.jpg', options, {
      lookup: lookupOf({ 'cdn.exemplo.com': [{ address: '93.184.216.35', family: 4 }] }),
      request: () => Promise.resolve(response(200, [JPEG])),
    });
    expect(other.mime).toBe('image/jpeg');
  });

  it('[MCP-03.0] aceita a porta 443 explícita', async () => {
    const result = await safeFetch('https://cdn.exemplo.com:443/a.jpg', OPTIONS, {
      lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
      request: () => Promise.resolve(response(200, [JPEG])),
    });
    expect(result.mime).toBe('image/jpeg');
  });

  it('[MCP-03.0] recusa redirecionamento para endereço interno, conferido de novo', async () => {
    const request = vi.fn<SafeFetchRequest>(() =>
      Promise.resolve(response(302, [], { location: 'https://interno.exemplo.com/x' })),
    );
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a.jpg', OPTIONS, {
        lookup: lookupOf({
          'cdn.exemplo.com': [PUBLIC],
          'interno.exemplo.com': [{ address: '10.1.2.3', family: 4 }],
        }),
        request,
      }),
    );
    expect(code).toBe('ADDRESS_NOT_ALLOWED');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('[MCP-03.0] recusa redirecionamento para http', async () => {
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a.jpg', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
        request: () => Promise.resolve(response(301, [], { location: 'http://cdn.exemplo.com/a.jpg' })),
      }),
    );
    expect(code).toBe('URL_NOT_ALLOWED');
  });

  it('[MCP-03.0] segue até 3 redirecionamentos e recusa o quarto', async () => {
    const lookup = lookupOf({ 'cdn.exemplo.com': [PUBLIC] });
    let hops = 0;
    const redirectsThenJpeg =
      (redirects: number): SafeFetchRequest =>
      () =>
        Promise.resolve(
          hops++ < redirects ? response(307, [], { location: `/r${hops}` }) : response(200, [JPEG]),
        );

    const ok = await safeFetch('https://cdn.exemplo.com/a', OPTIONS, {
      lookup,
      request: redirectsThenJpeg(3),
    });
    expect(ok.finalUrl).toBe('https://cdn.exemplo.com/r3');

    hops = 0;
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a', OPTIONS, { lookup, request: redirectsThenJpeg(4) }),
    );
    expect(code).toBe('TOO_MANY_REDIRECTS');
  });

  it('[MCP-03.0] recusa Content-Length maior que o limite antes de ler', async () => {
    const res = response(200, [JPEG], { 'content-length': '5000' });
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a.jpg', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
        request: () => Promise.resolve(res),
      }),
    );
    expect(code).toBe('TOO_LARGE');
    expect(res.destroy).toHaveBeenCalled();
  });

  it('[MCP-03.0] corta a leitura quando o corpo sem Content-Length passa do limite', async () => {
    const chunk = new Uint8Array(400);
    chunk.set(JPEG);
    let yielded = 0;
    const res: TransportResponse = {
      status: 200,
      headers: {},
      body: (async function* () {
        for (;;) {
          yielded++;
          yield chunk;
        }
      })(),
      destroy: vi.fn(),
    };
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a.jpg', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
        request: () => Promise.resolve(res),
      }),
    );
    expect(code).toBe('TOO_LARGE');
    expect(yielded).toBe(3);
    expect(res.destroy).toHaveBeenCalled();
  });

  it('[MCP-03.0] respeita o tempo total e aborta a conexão', async () => {
    let seenSignal: AbortSignal | undefined;
    const request: SafeFetchRequest = ({ signal }) => {
      seenSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    };
    const code = await codeOf(
      safeFetch(
        'https://cdn.exemplo.com/a.jpg',
        { ...OPTIONS, timeoutMs: 30 },
        { lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }), request },
      ),
    );
    expect(code).toBe('TIMEOUT');
    expect(seenSignal?.aborted).toBe(true);
  });

  it('[MCP-03.0] conta a resolução do nome no tempo total', async () => {
    const code = await codeOf(
      safeFetch(
        'https://cdn.exemplo.com/a.jpg',
        { ...OPTIONS, timeoutMs: 30 },
        { lookup: () => new Promise(() => undefined), request: vi.fn<SafeFetchRequest>() },
      ),
    );
    expect(code).toBe('TIMEOUT');
  });

  it('[MCP-03.0] recusa texto com nome .jpg e Content-Type de imagem', async () => {
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/foto.jpg', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
        request: () =>
          Promise.resolve(
            response(200, [new TextEncoder().encode('<html>oi</html>')], {
              'content-type': 'image/jpeg',
            }),
          ),
      }),
    );
    expect(code).toBe('TYPE_NOT_ALLOWED');
  });

  it('[MCP-03.0] recusa tipo reconhecido fora da lista permitida', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a.png', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
        request: () => Promise.resolve(response(200, [png])),
      }),
    );
    expect(code).toBe('TYPE_NOT_ALLOWED');
  });

  it.each([404, 500, 304])('[MCP-03.0] status %i vira HTTP_ERROR', async (status) => {
    const code = await codeOf(
      safeFetch('https://cdn.exemplo.com/a.jpg', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
        request: () => Promise.resolve(response(status)),
      }),
    );
    expect(code).toBe('HTTP_ERROR');
  });

  it('[MCP-03.0] falha de DNS ou de conexão vira NETWORK', async () => {
    expect(
      await codeOf(
        safeFetch('https://nao-existe.exemplo.com/a.jpg', OPTIONS, {
          lookup: () => Promise.reject(new Error('ENOTFOUND')),
        }),
      ),
    ).toBe('NETWORK');
    expect(
      await codeOf(
        safeFetch('https://cdn.exemplo.com/a.jpg', OPTIONS, {
          lookup: lookupOf({ 'cdn.exemplo.com': [PUBLIC] }),
          request: () => Promise.reject(new Error('ECONNRESET')),
        }),
      ),
    ).toBe('NETWORK');
  });

  it('[MCP-03.0] a mensagem do erro não carrega a URL', async () => {
    try {
      await safeFetch('https://cdn.exemplo.com/a.jpg?token=segredo', OPTIONS, {
        lookup: lookupOf({ 'cdn.exemplo.com': [{ address: '10.0.0.1', family: 4 }] }),
      });
    } catch (err) {
      expect(String(err)).not.toContain('segredo');
      expect(String(err)).not.toContain('cdn.exemplo.com');
    }
  });
});

describe('isPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '0.1.2.3',
    '255.255.255.255',
    '224.0.0.1',
    '192.0.2.10',
    '198.18.0.1',
    '::',
    'ff02::1',
    'fc00::1',
    '2001:db8::1',
    '::ffff:10.0.0.1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::7f00:1',
    'não é ip',
  ])('[MCP-03.0] %s não é público', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    '[MCP-03.0] %s é público',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe('pinnedLookup', () => {
  it('[MCP-03.0] devolve sempre o IP conferido, com e sem all', () => {
    const lookup = pinnedLookup(PUBLIC);
    const single = vi.fn();
    lookup('outro.host', {}, single);
    expect(single).toHaveBeenCalledWith(null, PUBLIC.address, 4);
    const all = vi.fn();
    lookup('outro.host', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [PUBLIC]);
  });
});

describe('detectMime', () => {
  const ftyp = (brand: string) =>
    new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode(`ftyp${brand}`), 0, 0, 0, 0]);
  const riff = (form: string) => new TextEncoder().encode(`RIFF\0\0\0\0${form}`);

  it.each([
    [JPEG, 'image/jpeg'],
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'],
    [new TextEncoder().encode('GIF89a...'), 'image/gif'],
    [riff('WEBP'), 'image/webp'],
    [ftyp('isom'), 'video/mp4'],
    [ftyp('mp42'), 'video/mp4'],
    [ftyp('qt  '), 'video/quicktime'],
    [ftyp('heic'), 'image/heic'],
    [ftyp('avif'), 'image/avif'],
    [new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new TextEncoder().encode('....webm')]), 'video/webm'],
    [new TextEncoder().encode('texto qualquer'), null],
    [new Uint8Array([]), null],
  ] as const)('[MCP-03.0] detecta %#', (bytes, mime) => {
    expect(detectMime(bytes)).toBe(mime);
  });
});
