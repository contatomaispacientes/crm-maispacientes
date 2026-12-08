import { Writable } from 'node:stream';
import express from 'express';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildPinoHttpOptions } from './logger';

/** Monta um app Express com o mesmo pino-http da API, gravando as linhas de log em memória. */
function appWithCapturedLogs() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const options = buildPinoHttpOptions({ NODE_ENV: 'production', LOG_LEVEL: 'info' });
  const app = express();
  app.use(pinoHttp(options, stream));
  app.post('/eco', express.json(), (req, res) => {
    // Simula um service que loga dados sensíveis por engano.
    req.log.info(
      {
        user: { email: 'ana@clinica.com', password: 'senha-super-secreta' },
        token: 'tok-123',
        oauth: { accessToken: 'acesso-oauth', refreshToken: 'refresh-oauth', state: 'state-oauth' },
      },
      'evento',
    );
    res.json({ ok: true });
  });
  app.get('/api/v1/oauth/meta-facebook/callback', (_req, res) => {
    res.redirect(302, '/conexao/retorno?grant=x');
  });
  app.get('/api/v1/locations/abc/assets', (_req, res) => {
    res.json({ ok: true });
  });
  return { app, lines };
}

describe('[FND-13.3] logs estruturados sem dados sensíveis', () => {
  it('[FND-13.3] logs são JSON e trazem o requestId', async () => {
    const { app, lines } = appWithCapturedLogs();
    const res = await request(app).post('/eco').send({});
    const requestId = res.headers['x-request-id'];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const entries = lines.map((l) => JSON.parse(l) as { req?: { id?: string } });
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((e) => e.req?.id === requestId)).toBe(true);
  });

  it('[FND-13.3] Authorization, cookie, senha, token e e-mail não aparecem no log', async () => {
    const { app, lines } = appWithCapturedLogs();
    await request(app)
      .post('/eco')
      .set('Authorization', 'Bearer jwt-secreto-abc')
      .set('Cookie', 'refresh_token=refresh-secreto-def')
      .send({ email: 'ana@clinica.com', password: 'senha-super-secreta', code: '123456' });
    const output = lines.join('\n');
    for (const secret of [
      'jwt-secreto-abc',
      'refresh-secreto-def',
      'senha-super-secreta',
      'tok-123',
      'ana@clinica.com',
      '123456',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[REDACTED]');
  });

  it('[CON-11.5] tokens das redes e state do OAuth não aparecem no log', async () => {
    const { app, lines } = appWithCapturedLogs();
    await request(app).post('/eco').send({});
    const output = lines.join('\n');
    for (const secret of ['acesso-oauth', 'refresh-oauth', 'state-oauth']) {
      expect(output).not.toContain(secret);
    }
  });

  it('[CON-11.5] o retorno do OAuth é logado sem query: code e state não aparecem', async () => {
    const { app, lines } = appWithCapturedLogs();
    await request(app).get(
      '/api/v1/oauth/meta-facebook/callback?code=codigo-secreto-xyz&state=state-secreto-abc',
    );
    const output = lines.join('\n');
    expect(output).toContain('/api/v1/oauth/meta-facebook/callback');
    for (const secret of ['codigo-secreto-xyz', 'state-secreto-abc']) {
      expect(output).not.toContain(secret);
    }
  });

  it('[CON-11.5] fora do OAuth a URL continua inteira no log', async () => {
    const { app, lines } = appWithCapturedLogs();
    await request(app).get('/api/v1/locations/abc/assets?page=2');
    expect(lines.join('\n')).toContain('/api/v1/locations/abc/assets?page=2');
  });

  it('[FND-13.3] x-request-id recebido é reaproveitado só se for seguro', async () => {
    const { app } = appWithCapturedLogs();
    const ok = await request(app).post('/eco').set('x-request-id', 'abc12345-trace').send({});
    expect(ok.headers['x-request-id']).toBe('abc12345-trace');
    // Quebra de linha o próprio Node recusa no cabeçalho; aqui ficam os valores que chegam ao servidor.
    for (const unsafe of ['id com "aspas" e espaço', 'curto', 'x'.repeat(65)]) {
      const res = await request(app).post('/eco').set('x-request-id', unsafe).send({});
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
