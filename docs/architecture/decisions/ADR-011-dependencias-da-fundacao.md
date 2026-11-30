# ADR-011 — Dependências da fundação além da base do Financeiro

**Status:** Aceito · 30/11/2026 · Spec 00

## Contexto
A fundação reaproveita a stack do SisteminhaFinanceiro (NestJS, Prisma, BullMQ, zod, nestjs-pino, argon2, `@nestjs/throttler`, `qrcode`, React, TanStack Query, shadcn/ui). A tenancy, o storage S3 e o rate limit distribuído pedem bibliotecas que o Financeiro não usa.

## Decisão
| Pacote | Onde | Por quê |
| --- | --- | --- |
| `nestjs-cls` | server | Contexto por requisição/job (AsyncLocalStorage) para tenant, usuário e `requestId`; base do RLS |
| `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` | server | API S3 para R2 e RustFS (ADR-013); URL pré-assinada com `Content-Type` e `Content-Length` assinados |
| `@axe-core/playwright` ou `vitest-axe` | web (dev) | Teste de acessibilidade das telas (FND-11.8) |

- O storage do rate limit no Redis é **implementado no projeto** (`redis-throttler.storage.ts`, script Lua com `INCR` + `PEXPIRE`), em vez de um pacote de terceiros, porque precisamos de fail-closed nas rotas de auth (FND-07.4), que os pacotes prontos não oferecem.
- TOTP continua implementado no projeto (porte do ADR-017 do Financeiro), com `qrcode` para o QR.
- Versões: a última estável de cada pacote no scaffold, fixada no `package.json` e no lockfile.

## Consequências
- Qualquer outro pacote fora do `stack.md` e deste ADR exige ADR novo.
