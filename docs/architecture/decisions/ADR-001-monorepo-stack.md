# ADR-001 — Monorepo pnpm com NestJS, React e pacote shared

**Status:** Aceito · 30/11/2026

## Contexto
API, workers e front compartilham schemas de validação, enums, matriz de permissões e limites de rate limit. A referência sugere Turborepo + pnpm. O SisteminhaFinanceiro já usa pnpm workspaces com NestJS + React + Prisma e serve de base.

## Decisão
pnpm workspaces com `apps/server` (NestJS), `apps/web` (React + Vite) e `packages/shared` (zod + utilitários). Sem Turborepo/Nx no início: scripts na raiz com `pnpm -r`/`--filter`. Prisma como ORM.

## Consequências
- Schemas zod são a fonte única de validação; a API não usa class-validator.
- Mudança em `shared` exige typecheck de todos os workspaces (o CI faz).
- Se o build ficar lento, adicionar Turborepo (novo ADR).
