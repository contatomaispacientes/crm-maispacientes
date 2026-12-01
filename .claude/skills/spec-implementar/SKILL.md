---
name: spec-implementar
description: Implementa a próxima tarefa aberta (ou a indicada) do tasks.md de um módulo, com testes, seguindo requirements e design aprovados.
argument-hint: <NN-modulo> [número da tarefa]
arguments: [modulo, tarefa]
disable-model-invocation: true
---

Implemente **uma** tarefa de `docs/specs/$modulo/tasks.md`.

**Economia de contexto.** `CLAUDE.md` e `docs/architecture/stack.md` já estão carregados; não releia. Leia as specs **por seção**, nunca o arquivo inteiro: localize os títulos com `grep -n '^#'` (ou `'^- \['` no `tasks.md`) e use Read com `offset`/`limit`.

1. Confira o status: `grep -n 'Status' docs/specs/$modulo/{requirements,design,tasks}.md`. Se algum não estiver `Aprovado`, pare e diga qual.
2. Escolha a tarefa: `$tarefa` se informada; senão a primeira com `[ ]` (`grep -n '^- \[' docs/specs/$modulo/tasks.md`). Confira que as anteriores estão `[x]` e que as specs das quais o módulo depende já implementaram o necessário; se faltar algo, pare e explique. Leia só o bloco da tarefa escolhida.
3. Leia só o que a tarefa usa:
   - no `requirements.md`, as histórias (`### <PREFIXO>-NN`) dos IDs citados;
   - no `design.md`, as seções que a tarefa menciona ou que tratam desses IDs (a lista de títulos diz quais);
   - `data-model.md` só se a tarefa mexer no schema.
   Para achar código existente, use `graphify query` antes de abrir arquivos.
4. Antes de codar, mostre um plano curto (arquivos a criar/alterar, testes) e siga.
5. Escreva os testes dos critérios de aceite com o ID no nome (`it('[COB-02.3] …')`) e implemente até passarem. Respeite as regras não negociáveis do `CLAUDE.md` (tenant em toda rota e todo job, RLS, sem SQL cru inseguro, campos dinâmicos só por whitelist, rate limit, tokens cifrados, idempotência, adapters, sem segredos em log). Toda rota nova entra na suíte de isolamento entre sub-contas.
   - Durante o ciclo, rode **só os arquivos de teste da tarefa**, com `--reporter=dot` e `2>&1 | tail -n 40`.
6. Para fechar, chame o subagente **`verificador`** (ferramenta Agent, `subagent_type: "verificador"`) com escopo `completo` se a tarefa tocou em API, banco ou infra, e `rápido` nos outros casos. Ele devolve só as falhas. Corrija e chame de novo até voltar `VERDE`. Não rode a suíte inteira no contexto principal.
7. Se descobrir que a spec está errada ou incompleta: pare, proponha a alteração no requirements/design (com linha no Changelog) e só continue após o usuário concordar.
8. Mudou o schema? Migration Prisma (com a política RLS da tabela nova) + `docs/architecture/data-model.md` (com linha no Changelog dele) na mesma tarefa. Depois de mexer no código, rode `graphify update .`.
9. **Changelog do `design.md` só quando a implementação desviou do design** (decisão nova, troca de abordagem, detalhe que a spec não previa e que muda o contrato). Tarefa que seguiu o design não ganha linha.
10. Marque a tarefa `[x]` no `tasks.md`, atualize o progresso em `docs/specs/README.md`, informe os IDs cobertos e proponha a mensagem de commit no padrão `feat(<modulo>): <resumo> [IDs]`. Faça o commit só se o usuário pedir.
11. Não comece a próxima tarefa sem o usuário pedir. Depois do commit, lembre o usuário de rodar `/clear` antes do próximo `/spec-implementar`: as specs guardam o estado, e uma sessão por tarefa evita reenviar o histórico inteiro a cada chamada.
