# ADR-022 — Calendário próprio com `@dnd-kit/core` para arrastar

**Status:** Aceito · 14/12/2026 · Spec 03 (aprovado pelo usuário)

## Contexto
A spec 03 pede um calendário com Mês, Semana e Dia (grade de horas), Lista, arrastar para reagendar com alternativa por teclado (CMP-09.6, CMP-NF2), um seletor de data no modal de agendar (CMP-06.2) e todos os horários no fuso da sub-conta, que pode não ser o do navegador (CMP-01.3). O `stack.md` deixa a biblioteca do calendário para esta spec, com ADR.

Alternativas avaliadas:
- **FullCalendar**: completo, mas a grade de recursos e outras partes são pagas, o fuso nomeado exige um plugin com Luxon ou Moment, o visual briga com o Tailwind/shadcn e o pacote é pesado. Arrastar por teclado não é nativo.
- **react-big-calendar**: precisa de um "localizer" (Moment, date-fns ou Luxon), o arrastar usa `react-dnd` (sem teclado) e o fuso da sub-conta diferente do navegador não é suportado de forma limpa.
- **Arrastar nativo do HTML5**: sem dependência, mas sem teclado, sem toque e difícil de testar no jsdom.
- **`react-day-picker`** (calendário do shadcn) para o seletor de data: traz `date-fns` e trabalha no fuso do navegador.

## Decisão
- As grades de Mês, Semana e Dia são **componentes próprios** em CSS grid. As contas de dia, semana e horário no fuso da sub-conta ficam em `packages/shared/src/date.ts` com `Intl` (já usado lá desde a spec 00), sem biblioteca de datas.
- O **seletor de data** do modal de agendar reaproveita a grade do Mês em tamanho pequeno.
- **`@dnd-kit/core`** para arrastar: sensores de ponteiro e de teclado, anúncios para leitor de tela configuráveis em pt-BR, sem depender do DOM do arrastar nativo e testável no jsdom. Versão estável fixada (ADR-012). O pacote novo `@dnd-kit/react`, ainda abaixo da 1.0, não entra.
- `@playwright/test` (E2E) já está no `stack.md` e não precisa deste ADR.

## Consequências
- Uma dependência nova no web (`@dnd-kit/core`, com `@dnd-kit/utilities` se o componente pedir), pequena e sem dependências próprias além do React.
- O código das grades e do fuso é nosso: os testes cobrem a virada de mês, a semana começando no domingo e a mudança de horário de verão (fuso de teste com horário de verão, já que `America/Sao_Paulo` não tem hoje).
- Se no futuro for preciso uma visão de recursos (linha por conta) ou uma agenda muito densa, reavaliar o FullCalendar.
