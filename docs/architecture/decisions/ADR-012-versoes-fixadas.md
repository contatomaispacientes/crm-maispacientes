# ADR-012 — Versões fixadas e exceções à "última estável"

**Status:** Aceito · 30/11/2026 · Complementa o `stack.md` ("fixar a última estável/LTS; não use beta")

## Contexto
O `stack.md` pede a última versão estável de cada pacote no scaffold. Nem toda versão `latest` do npm é utilizável: o SisteminhaFinanceiro já registrou (ADR-014 de lá) que o TypeScript 7, compilador nativo, não é aceito pelas ferramentas do ecossistema.

## Decisão
- Versões **exatas** no `package.json` (sem `^`), com lockfile versionado. Atualizar é uma mudança deliberada, com teste.
- Node **24 LTS** (`.nvmrc`, `engines`), pnpm **12.10.1** (`packageManager`).

| Pacote | Fica em | Motivo |
| --- | --- | --- |
| `typescript` | **6.0.3** (não 7.0) | O `typescript-eslint` 8.74 exige `typescript >=4.8.4 <6.1.0`; o suporte ao 7 ainda é só para builds `dev`/`beta` do compilador nativo. Reavaliar quando houver versão estável compatível. |
| `@types/node` | **24.x** (não 26) | Acompanha a major do Node em uso (24 LTS). |
| `prisma`, `@prisma/client`, `@prisma/adapter-pg` | **7.10.1** | A tag `latest` do `prisma` aponta para `8.0.0-rc.36` (release candidate, proibido pelo `stack.md`); os três ficam na mesma versão estável. |

As próximas exceções (ex.: Prisma, se a tag `latest` apontar para um release candidate) entram nesta tabela, na tarefa em que o pacote for instalado.

## Consequências
- Antes de subir uma major, conferir os peers: `npm view <pacote> peerDependencies`.
- `pnpm outdated -r` deve listar só as exceções desta tabela.
