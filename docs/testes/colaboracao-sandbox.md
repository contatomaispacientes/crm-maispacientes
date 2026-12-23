# Posts em colaboração — conferência com contas de teste (spec 16, tarefa 6)

Feita só com o app da Meta em modo de desenvolvimento e contas da própria agência, nunca com contas de clientes. Confere, com o Instagram de verdade, o que os testes automáticos só provam com o publisher e o adapter falsos: o formato aceito do parâmetro `collaborators`, o convite chegando no app do Instagram, o status lido pela coleta e o que acontece com um @ inválido.

**Estado: feita em 23/12/2026** (produção, app em modo de desenvolvimento). O essencial passou: publicação em collab e convite recebido. A leitura do status pela coleta é coberta pelos testes automáticos e aparece no painel depois do T+1h.

Pré-requisitos:
- A conferência das specs 01 e 04 feita (`conexoes-sandbox.md`, `metricas-sandbox.md`): a **conta de teste do Instagram** (profissional, vinculada à Pagina Teste) conectada numa sub-conta de teste, com publicação e métricas funcionando. Nenhum escopo novo: a leitura dos convites usa `instagram_basic` e `pages_read_engagement`, que a conexão já pede.
- Uma **segunda conta do Instagram** da agência (pessoal ou profissional), com acesso ao app do Instagram no celular, para receber e aceitar o convite. Nas configurações de privacidade dela (marcações e menções), confira que ela aceita ser marcada por qualquer pessoa: a Meta só devolve na leitura as contas que aceitam marcação de colaborador.
- O @ exato da segunda conta (anotar abaixo só o @, nada mais).
- Uma foto JPEG quadrada (1080×1080) e, para o passo opcional, um carrossel de 2 fotos.

Como conferir: tela do CRM (composer, calendário, Lista, Estatísticas) e o app do Instagram nas duas contas. Para ler o banco, só consultas de leitura no Postgres de homologação (`post_targets.options`, `post_collaborators`). **Não colar tokens, ids de mídia nem URLs neste arquivo nem em issues**; anotar só @, status, códigos de erro e datas.

## 1. Criar e publicar o post em collab (COL-01, COL-02)

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | No composer da sub-conta de teste: a conta do Instagram, a foto, uma legenda "Teste collab" | Formato Foto; o campo "Colaboradores (até 3)" aparece, com a nota do convite | | |
| 2 | Digitar o @ da segunda conta e Enter | Vira um chip, sem `@` e em minúsculas | | |
| 3 | Digitar o @ da própria conta de teste | Recusado: "A conta que publica não pode ser colaboradora do próprio post." | | |
| 4 | "Publicar agora" | O post sai no perfil da conta de teste; no CRM, o destino fica "Publicado" | | |
| 5 | No perfil da conta de teste, abrir o post | O topo mostra os dois nomes só depois do aceite; antes, só a conta de teste | | |
| 6 | Logs do worker na publicação | Nenhum token, payload nem @ junto do token (COL-06.2) | | |

## 2. Conferir o convite no app do Instagram

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Na segunda conta, abrir as notificações | Aviso de convite de colaboração (pode não chegar: há relatos de que a Meta não avisa) | | |
| 2 | Se não chegou: perfil → menu → **Atividade** → **Convites de colaboração** | O convite aparece na lista | | |
| 3 | No CRM, no post publicado, painel "Destinos do post" | O @ com "Aguardando leitura" antes da primeira coleta, e a dica "Se o convite não chegou…" | | |

## 3. Aceitar e ver o status no CRM (COL-03)

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Esperar a coleta T+1h (cerca de 1 h depois da publicação; o scheduler varre a cada 5 min) | No painel, o @ com **Pendente** e "lido em" com o horário da coleta | | |
| 2 | Aceitar o convite na segunda conta | O post aparece no perfil dela, com os dois nomes no topo | | |
| 3 | Esperar a coleta T+24h | No painel, o @ com **Aceito** e o novo "lido em" | | |
| 4 | Selo e filtro | O selo "Collab" no calendário, na Lista e nas Estatísticas; o filtro "Em colaboração: sim" mostra o post, "não" o esconde | | |
| 5 | (Opcional) Repetir com outro post e **recusar** o convite | Anotar se a leitura devolve `Declined` (o CRM mostra **Recusado**) ou se o @ some (o CRM mostra **Desconhecido**) | | |
| 6 | (Opcional) Carrossel de 2 fotos com o mesmo colaborador | Publica; o convite sai uma vez só (o parâmetro vai só no container pai) | | |

## 4. @ inválido (COL-02.2)

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Post novo com um @ que não existe (válido no formato, por exemplo `conta.que.nao.existe.e2e`) e "Publicar agora" | Um dos dois: o destino falha com "O Instagram recusou um colaborador. Confira os @ e se as contas são públicas e aceitam convites de colaboração." (sem nova tentativa automática), **ou** o post sai sem o colaborador | | |
| 2 | Se falhou | Anotar o código, o subcódigo e o título do erro da Meta (sem o texto inteiro); esperado pelos relatos: 210 / 2207066 | | |
| 3 | Se publicou | Depois da coleta T+1h, o @ inválido aparece como **Desconhecido** | | |
| 4 | Repetir com uma conta **privada** que não aceita marcação de colaboração | Anotar o mesmo que nos passos 2 e 3 | | |

## 5. O que anotar (para fechar a tarefa 6 e os fixtures)

| # | Item | Resultado |
| --- | --- | --- |
| 1 | Formato aceito do parâmetro: o CRM envia uma lista JSON (`["usuario"]`). Publicou com o colaborador? | Sim (23/12/2026) |
| 2 | (Se o item 1 falhar) Teste manual no Graph API Explorer com `collaborators=usuario` sem colchetes, como em `docs/integrations/colaboracao-meta.md`, seção 6 | Não precisou |
| 3 | Valores de `invite_status` vistos na leitura (`Pending`, `Accepted`, `Declined` ou outro) e se o @ some ao recusar | |
| 4 | Comportamento com @ inválido: erro (código e subcódigo) ou publica sem ele | |
| 5 | Comportamento com conta privada ou sem marcação de colaboração | Conta privada: erro 110/2207018 ("Invalid user id") na criação do container, antes de o post sair; nenhum convite. O CRM falha o destino com a mensagem de COL-02.2, sem nova tentativa |
| 6 | O aviso do convite chegou na segunda conta? Quanto tempo depois? | Sim, logo depois da publicação |
| 7 | Tempo até o status mudar no CRM depois do aceite (depende do marco da coleta: T+1h, T+24h ou T+7d) | |

Com os resultados, atualizar o mapa de erros do `instagram.publisher` e os fixtures de `collabInvites`, se preciso, e registrar no Changelog da spec 16.

## Fora desta conferência

- **Facebook:** o colaborador só existe em Reel de Página, que o CRM ainda não publica (tarefa 5 da spec 16). O teste do Reel com colaborador segue o roteiro de `docs/integrations/colaboracao-meta.md`, seção 6, pelo Graph API Explorer.
- Aceitar pelo CRM convites que outras contas mandam para os clientes (decisão 4 da spec 16).
