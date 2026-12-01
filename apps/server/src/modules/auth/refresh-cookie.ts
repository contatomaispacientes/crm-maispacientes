import type { CookieOptions, Request, Response } from 'express';

export const REFRESH_COOKIE = 'refresh_token';
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** FND-02.1 e FND-NF4. Sem `Domain`: o cookie vale só para o host do app. */
const OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/api/v1/auth',
};

export function setRefreshCookie(res: Response, token: string) {
  res.cookie(REFRESH_COOKIE, token, { ...OPTIONS, maxAge: REFRESH_TTL_MS });
}

export function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, OPTIONS);
}

/** O token é base64url: nada a decodificar, e um cookie malformado vira só um token desconhecido. */
export function readRefreshCookie(req: Pick<Request, 'headers'>): string | undefined {
  for (const part of req.headers.cookie?.split(';') ?? []) {
    const [name, ...rest] = part.trim().split('=');
    if (name === REFRESH_COOKIE) return rest.join('=') || undefined;
  }
  return undefined;
}
