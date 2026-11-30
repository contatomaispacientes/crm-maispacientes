# ADR-005 — Uma imagem, três processos: api, worker e scheduler

**Status:** Aceito · 30/11/2026

## Contexto
O agendamento exige um dispatcher único e confiável. Publicação e transcode são pesados e não podem deixar a API lenta.

## Decisão
O `apps/server` gera um build com três entrypoints (`main.api`, `main.worker`, `main.scheduler`), rodados como serviços separados no Compose, com limites próprios de CPU e memória. O `scheduler` roda sempre com uma réplica e publica um heartbeat; `GET /health/scheduler` falha se o último ciclo tiver mais de 2 min.

## Consequências
- Na Fase 1 o worker e o scheduler fazem pouco, mas deploy, healthchecks e limites já ficam prontos para a spec 02.
- Escalar significa mais réplicas da api ou do worker; o scheduler só ganha réplicas com lock distribuído (novo ADR).
