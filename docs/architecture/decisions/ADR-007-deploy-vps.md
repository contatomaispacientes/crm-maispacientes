# ADR-007 — Produção em VPS única com Docker Compose e Caddy

**Status:** Aceito · 30/11/2026 · A escolha de VPS e o proxy foram alterados pelo ADR-010 (VPS compartilhada com o SisteminhaFinanceiro)

## Contexto
Time pequeno, MVP para uma agência. A referência (seção 11) descreve uma VPS única, e o SisteminhaFinanceiro já roda assim na Hostinger.

## Decisão
- VPS Hostinger **KVM 2** (2 vCPU, 8 GB) em São Paulo; staging pode ser KVM 1.
- Compose com caddy, api, worker, scheduler, postgres 17, redis 7 (`noeviction` + AOF) e uptime-kuma. Postgres e Redis sem portas expostas.
- Deploy: GitHub Actions (lint, testes, build) → imagem no GHCR → SSH na VPS → migrations → `docker compose up -d`. Rollback trocando `APP_VERSION`.
- Backup diário do Postgres para o R2 (retenção de 30 dias) + snapshot semanal da VPS + teste mensal de restauração.
- Hardening da seção 11.10 da referência.

## Consequências
- Exige repositório no GitHub e acesso SSH por chave à VPS.
- O custo é calculado pelo preço de renovação, não pelo promocional.
