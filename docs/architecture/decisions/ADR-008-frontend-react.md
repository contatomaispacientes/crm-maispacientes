# ADR-008 — Frontend em React + Vite + shadcn/ui (e não Vue + Naive UI)

**Status:** Aceito · 30/11/2026

## Contexto
A referência sugere Vue 3 + Naive UI para ficar visualmente perto do CRM Macro. O objetivo do produto é superar o original, não copiar o visual. Os projetos e as skills da equipe são React, e o SisteminhaFinanceiro já tem componentes, padrões de formulário e testes prontos nessa stack.

## Decisão
React + Vite + TypeScript, React Router, TanStack Query, react-hook-form + zod, Tailwind + shadcn/ui. SPA servido como estático pelo Caddy (sem SSR, portanto sem Next.js).

## Consequências
- Reaproveitamento direto dos padrões do SisteminhaFinanceiro.
- O calendário com drag-and-drop será escolhido na spec do composer, com ADR próprio.
