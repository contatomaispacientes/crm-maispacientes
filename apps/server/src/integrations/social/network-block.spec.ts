import { describe, expect, it } from 'vitest';

describe('[CON-NF2] trava de rede nos testes', () => {
  it.each([
    'https://graph.facebook.com/me',
    'https://graph.instagram.com/me',
    'https://api.instagram.com/oauth/access_token',
    'https://open.tiktokapis.com/v2/user/info/',
    'https://oauth2.googleapis.com/token',
    'https://accounts.google.com/o/oauth2/v2/auth',
    'https://www.googleapis.com/youtube/v3/videos?part=statistics',
    'https://youtubeanalytics.googleapis.com/v2/reports',
  ])('[CON-NF2] fetch real para %s falha o teste', async (url) => {
    await expect(fetch(url)).rejects.toThrow(/bloqueado nos testes/);
    await expect(fetch(new URL(url))).rejects.toThrow(/bloqueado nos testes/);
    await expect(fetch(new Request(url))).rejects.toThrow(/bloqueado nos testes/);
  });
});
