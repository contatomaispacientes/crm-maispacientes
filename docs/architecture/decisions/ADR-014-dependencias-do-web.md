# ADR-014 — Dependências do web além do `stack.md`

**Status:** Aceito · 01/12/2026 · Spec 00 (tarefa 17) · Complementa o ADR-011

## Contexto
O `stack.md` cita React, React Router, TanStack Query, Tailwind, shadcn/ui, lucide e sonner. O shadcn/ui não é um pacote: seus componentes dependem de bibliotecas próprias. A direção visual aprovada em 01/12/2026 ("Mesa de operação", `apps/web/.impeccable/surfaces/`) pede uma fonte única em qualquer computador, com algarismos tabulares para as estatísticas.

## Decisão
| Pacote | Por quê |
| --- | --- |
| `radix-ui`, `cmdk`, `class-variance-authority`, `clsx`, `tailwind-merge`, `tw-animate-css` | Base dos componentes shadcn/ui (diálogo, popover, menu, combobox, variantes, animações) |
| `@fontsource-variable/inter` | Inter servida pelo próprio app, sem CDN externo; a fonte do sistema mudaria de um computador para outro |
| `eslint-plugin-react-hooks` (raiz, dev) | Regras de hooks no lint do web |
| `@hookform/resolvers` (tarefa 18) | Liga o `react-hook-form` aos schemas do `shared`. Usamos o resolver *standard schema*, sem o web depender do `zod` |

- Os testes do web simulam a API com um `fetch` falso (`src/test/fetch-mock.ts`), sem `msw`.
- No Sentry 11, `dataCollection` substitui `sendDefaultPii` e coleta por padrão; o web desliga usuário, cookies, cabeçalhos, corpos e query (FND-13.3).

## Consequências
- Componentes shadcn novos podem exigir outro módulo do `radix-ui`, que já está incluído.
- Qualquer outro pacote continua exigindo ADR.
