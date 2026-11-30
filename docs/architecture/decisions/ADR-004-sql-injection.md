# ADR-004 — Política contra SQL injection

**Status:** Aceito · 30/11/2026

## Contexto
O produto terá filtros serializados na URL, views salvas, ordenação configurável e agrupamentos de analytics. É exatamente onde costuma aparecer SQL montado com texto do usuário.

## Decisão
1. Acesso ao banco só pelo Prisma (parametrizado). SQL cru apenas com `$queryRaw`/`$executeRaw` em template tag ou `Prisma.sql`.
2. **`$queryRawUnsafe`, `$executeRawUnsafe` e `Prisma.raw` proibidos** por regra de lint (`no-restricted-properties`), que falha o CI.
3. Nenhum identificador vindo do usuário: ordenação, filtros, agrupamentos e métricas passam por `z.enum([...])` e são traduzidos por um mapa fixo no servidor.
4. Toda entrada validada por zod `strict()`: chaves desconhecidas rejeitadas, tamanhos e formatos limitados, ids como `uuid`.
5. O `set_config` do tenant recebe o valor como parâmetro, nunca concatenado.
6. Privilégio mínimo: `crm_app` sem DDL; o RLS limita qualquer falha a um tenant.
7. Testes com payloads clássicos (`' OR 1=1 --`, `; DROP TABLE`, byte nulo, ids malformados) em busca, filtros e parâmetros de rota: o resultado deve ser 400 ou busca literal, nunca erro de SQL.

## Consequências
- Consultas analíticas complexas usam `Prisma.sql` com fragmentos de uma whitelist do servidor.
