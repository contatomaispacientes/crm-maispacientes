# ADR-003 — Rate limit de entrada com @nestjs/throttler e Redis

**Status:** Aceito · 30/11/2026

## Contexto
Login, convites e URLs de upload são alvos de abuso. A api pode ter mais de uma réplica, então contadores em memória não servem. O Caddy padrão não tem rate limit sem plugin.

## Decisão
- `@nestjs/throttler` global com storage no Redis.
- Limites nomeados em `packages/shared/rate-limits.ts`:

| Nome | Limite | Chave |
| --- | --- | --- |
| `anonymous` | 60 req/min | IP |
| `authenticated` | 300 req/min | usuário |
| `auth` (login, refresh, TOTP) | 5 req/min | IP + e-mail (hash) |
| `invite` (aceitar convite / definir senha) | 5 req/15 min | IP + token (hash) |
| `upload` (URL pré-assinada) | 60 req/min | usuário + sub-conta |

- Excedeu: **429 `RATE_LIMITED`** com cabeçalho `Retry-After` e evento no log (sem dados pessoais).
- O IP real vem do cabeçalho do Caddy (`trust proxy` só para a rede interna).
- O Caddy limita o tamanho do corpo das requisições à api (o upload de mídia vai direto ao storage).
- Rate limit de **saída** para as APIs das redes é outro mecanismo (limiter do BullMQ por plataforma e conta), definido na spec 02.

## Consequências
- Redis entra no caminho do login: se ele cair, as rotas de autenticação respondem 503 em vez de ficarem sem limite (fail closed). As demais rotas seguem com o Redis fora, e o `/health` acusa a falha.
- Ajustar limites é mudar uma constante versionada.
