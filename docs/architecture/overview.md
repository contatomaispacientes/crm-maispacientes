# Arquitetura — visão geral

> Status: **Aprovado** · 30/11/2026

## Topologia (VPS compartilhada com o SisteminhaFinanceiro — ADR-010)

```
                              Internet
                                 │ 443/80
                   ┌─────────────▼──────────────┐
                   │  Caddy de borda (/opt/edge) │  único com 80/443 · HTTPS automático
                   │  roteia por subdomínio       │  rede Docker externa "edge"
                   └──────┬───────────────┬───────┘
          app.<dominio>   │               │   financeiro.<dominio>
     ┌────────────────────▼───┐      ┌────▼──────────────────────┐
     │ crmsociais (Compose)   │      │ SisteminhaFinanceiro       │
     │  web  (SPA estático)   │      │  (Compose próprio, banco   │
     │  api  ← /api /ws /oauth│      │   e Redis próprios)        │
     │  worker · scheduler    │      └────────────────────────────┘
     │  PostgreSQL · Redis    │  ← só na rede interna do projeto
     └────────────────────────┘
  web e api entram na rede "edge"; nenhum serviço do projeto publica portas.
  api, worker e scheduler: mesma imagem, comandos diferentes (ADR-005).
  Externos: Cloudflare R2 (mídia e backups) · SMTP Hostinger · Sentry · APIs das redes
```

| Processo | Réplicas | Responsabilidade |
| --- | --- | --- |
| `api` | 1 (2 quando crescer) | REST, autenticação, URLs pré-assinadas, callbacks OAuth, WebSocket |
| `worker` | 1, concorrência por fila | Jobs: e-mails, limpeza de mídia; depois publicação, prepare de mídia, coleta de métricas |
| `scheduler` | **sempre 1** | Heartbeat; depois dispatcher de posts, materialização de recorrências, agenda de coletas |

## Hierarquia de tenancy

```
agency (a Mais Pacientes)
 └── location  = sub-conta = um cliente (médico/clínica)
      └── tudo do cliente: contas sociais, posts, mídia, métricas
user ── pertence à agency; acesso a locations por location_users (ou a todas, se OWNER/ADMIN)
```

## Fluxo de uma requisição autenticada

1. O Caddy de borda encaminha `app.<dominio>/api/*` para a `api` pela rede `edge` (em dev, o Vite faz esse proxy).
2. `AuthIdentityGuard` valida o access token e põe `userId`, `agencyId` e `agencyRole` no contexto (CLS), sem recusar ninguém.
3. `ThrottlerGuard` aplica o limite da rota (ADR-003), inclusive a quem vai ser recusado a seguir.
4. `JwtAuthGuard` responde 401 `UNAUTHORIZED` sem sessão, menos nas rotas `@Public()`.
5. Em rotas `/api/v1/locations/:locationId/...`, o `LocationGuard`:
   - confere se o usuário tem acesso à sub-conta (OWNER/ADMIN sempre; MEMBER só com linha em `location_users`);
   - se não tiver acesso ou a sub-conta não existir, responde **404 `LOCATION_NOT_FOUND`** (não revela existência);
   - grava `locationId` e o papel efetivo no contexto.
6. `PermissionsGuard` aplica a matriz de `packages/shared/permissions.ts` ao papel efetivo e responde 403 `FORBIDDEN` quando falta permissão.
7. `ZodValidationPipe` valida parâmetros, query e corpo com schemas `strict()`.
8. O service usa o **cliente Prisma do app**, que executa cada operação numa transação com `set_config('app.agency_id', …, true)` e `set_config('app.location_id', …, true)` lidos do contexto. O RLS do Postgres filtra as linhas (ADR-002).

## Fluxo de um job

1. Quem enfileira coloca `locationId` (e `agencyId`) no payload. Nunca se enfileira job de tenant sem eles.
2. O processor abre um contexto CLS com esses valores antes de qualquer acesso ao banco.
3. O mesmo cliente Prisma do app aplica o RLS. Um job sem tenant não enxerga nenhuma linha.

## Operações de sistema (entre tenants)

Somente o `scheduler` precisa ver várias sub-contas de uma vez (ex.: "todos os posts que vencem no próximo minuto"). Ele usa o **cliente Prisma de sistema** (role `crm_system`, `BYPASSRLS`), que:
- só pode ser importado em `modules/scheduling` e `modules/health` (regra de lint);
- só lê o mínimo necessário (ids e horários) e enfileira jobs com `locationId`, cujo processamento volta ao cliente do app com RLS.

## Upload de mídia

```
web ── POST /locations/:id/assets/uploads {fileName, mime, size} ─► api
api ── valida tipo/tamanho, cria asset(status=pending, storage_key gerada no servidor) ─► URL pré-assinada (PUT, 15 min)
web ── PUT arquivo ─────────────────────────────────────────────► R2 / RustFS (dev)
web ── POST /locations/:id/assets/:assetId/complete ─────────────► api
api ── HEAD no objeto: confere tamanho e content-type ─► asset(status=ready)
worker ── job diário remove assets pending com mais de 24 h (e o objeto, se existir)
```

## Defesas em camadas

| Ameaça | Camadas |
| --- | --- |
| Vazamento entre clientes | LocationGuard → RLS no banco (fail closed) → suíte de testes de isolamento em todas as rotas |
| SQL injection | Só queries parametrizadas → `Unsafe` proibido por lint → campos dinâmicos por whitelist zod → role sem DDL → RLS limita a um tenant |
| Força bruta / abuso | Rate limit por IP, usuário e rota (Redis) → bloqueio por tentativas no login → TOTP obrigatório para OWNER/ADMIN |
| Roubo de sessão | Access token curto em memória → refresh rotativo httpOnly `SameSite=Strict` com detecção de reuso |
| Upload malicioso | Chave gerada no servidor → lista de MIME permitidos → tamanho máximo na URL assinada → verificação HEAD |
| Vazamento em logs | Máscara de e-mail, tokens e segredos; nunca logar payload completo |

## Próximas specs (pipeline de publicação e métricas)

Desenho de referência nas seções 5.4, 10.1.4 e 10.2.4 de `docs/reference/spec-gestao-marketing-crm.md`: banco como fonte da verdade, dispatcher por polling com `FOR UPDATE SKIP LOCKED`, filas por plataforma com rate limit de saída, prepare antecipado, idempotência por `target_id:attempt`, coleta de insights em T+1h/6h/24h/72h/7d/30d e rollups.
