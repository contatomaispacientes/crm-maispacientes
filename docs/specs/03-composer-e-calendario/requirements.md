# 03 — Composer e calendário · Requisitos

> Status: **Aprovado** · Prefixo: `CMP` · Depende de: 00 (Fundação), 01 (Conexões), 02 (Motor de agendamento) · Marco: M4

## Contexto

Atende o **O1 (publicar no horário, sem duplicar)** do lado de quem opera: é onde a agência escreve, agenda e acompanha um mês de conteúdo de cada cliente. Também serve ao **O4**, porque mostra no post e no calendário o que está retido por conta sem acesso e leva direto à reconexão.

O motor (spec 02) já guarda o post e os destinos, valida por rede, agenda, publica, tenta de novo e retém. Esta spec é a interface sobre ele: calendário (Mês, Semana e Dia com grade de horas, Lista), composer em página própria, modal de agendar, tela do post com as ações por destino, arrastar para reagendar e ações em massa. Ela acrescenta ao motor duas coisas: as ações em massa e o **primeiro comentário** no Instagram e no Facebook (decisão do dono de 09/12/2026, registrada na spec 02).

Lacunas do original que esta spec fecha (seção 10.1.2 da referência): G1 (Semana sem grade de horas), G2 (ações em massa que só excluem, em parte), G5 (AM/PM em pt-BR), G6 (densidade e conflito, em parte), G7 (criar clicando no horário vazio) e G8 (falha por destino com motivo e ação).

Desenho de referência: seções 4.c (composer), 4.a (planejador), 10.1.1, 10.1.2 e 10.1.6 de `docs/reference/spec-gestao-marketing-crm.md`.

## Fora de escopo

- Recorrência, fila evergreen, melhor horário, importação CSV e métricas nos cards do calendário (spec 06).
- Categorias e tags de post (chegam com a fila na spec 06).
- Aprovação interna e por link, "enviar para aprovação" e notificações em tempo real (spec 08).
- Mídia diferente por rede no mesmo post: a mídia é do post e vale para todos os destinos (decisão do dono, 14/12/2026).
- Duplicar post (individual, em massa ou com Shift+arrastar) e "mover para rascunho" em massa (decisão do dono, 14/12/2026).
- Visualizações salvas com nome; marcar dias sem post no calendário.
- Pré-visualização fiel ao pixel de cada app; a pré-visualização é um mock simplificado.
- Editor rico (negrito e itálico em Unicode), encurtador de link, menções com busca na rede, valores personalizados e IA no composer.
- Visão Fila no calendário (spec 06) e Stories do Instagram (fora do MVP, spec 02).
- Primeiro comentário no TikTok e no YouTube.

## Requisitos

### CMP-01 — Calendário com quatro visões

**História:** Como social media, quero ver os posts da sub-conta por mês, semana, dia ou em lista, para planejar o conteúdo do cliente e achar o que preciso.

**Critérios de aceite**
- CMP-01.1 — O sistema DEVE oferecer as visões Mês, Semana, Dia e Lista do calendário da sub-conta, com navegação para o período anterior e o seguinte e um botão "Hoje".
- CMP-01.2 — ENQUANTO a visão for Semana ou Dia, o sistema DEVE mostrar uma grade de horas (00h a 23h, formato 24 h) com cada post posicionado no seu horário.
- CMP-01.3 — O sistema DEVE exibir todos os horários no fuso da sub-conta e mostrar esse fuso de forma permanente no calendário.
- CMP-01.4 — QUANDO o usuário voltar ao calendário, o sistema DEVE abrir a última visão que ele usou naquele navegador.
- CMP-01.5 — A visão Lista DEVE mostrar, por post: trecho da legenda, miniatura da mídia (com "+N" quando houver mais de uma), status, horário e as contas de destino, em ordem de horário e com paginação.
- CMP-01.6 — O sistema DEVE mostrar as datas no formato brasileiro (dd/mm/aaaa) e as horas em 24 h, sem AM/PM.

### CMP-02 — Card do post e densidade

**História:** Como social media, quero bater o olho no calendário e saber o que sai, o que saiu e o que deu problema, para agir só onde precisa.

**Critérios de aceite**
- CMP-02.1 — O card do post DEVE mostrar a hora, um trecho da legenda, a miniatura da primeira mídia e o ícone de cada conta de destino com a indicação do status daquele destino (publicado, agendado, falhou, retido, rascunho).
- CMP-02.2 — O card DEVE destacar o post com algum destino `FAILED` ou `ON_HOLD`, com um texto (não só cor) que diga o problema.
- CMP-02.3 — QUANDO os posts de um dia não couberem na célula da visão Mês, o sistema DEVE mostrar os que couberem e um "+N" que abre a lista completa do dia.
- CMP-02.4 — O sistema DEVE mostrar a quantidade de posts de cada dia nas visões Mês e Semana.
- CMP-02.5 — QUANDO dois posts não cancelados da mesma conta estiverem a menos de 60 minutos um do outro, o sistema DEVE marcar os dois no calendário e no composer com um aviso de conflito. O aviso não DEVE impedir agendar.
- CMP-02.6 — QUANDO o usuário passar o cursor ou o foco sobre um card, o sistema DEVE mostrar uma prévia maior com a legenda, a mídia e o status de cada destino.

### CMP-03 — Filtros na URL

**História:** Como social media, quero filtrar o calendário e mandar o link filtrado para um colega, para os dois olharem a mesma coisa.

**Critérios de aceite**
- CMP-03.1 — O sistema DEVE filtrar o calendário e a lista por status do post, conta de destino, rede e intervalo de datas.
- CMP-03.2 — O sistema DEVE buscar pela legenda a partir de 3 caracteres, sem diferenciar maiúsculas nem acentos.
- CMP-03.3 — O sistema DEVE guardar na URL a visão, o período e todos os filtros, e QUANDO alguém abrir essa URL, DEVE mostrar o mesmo estado.
- CMP-03.4 — SE a URL trouxer um filtro desconhecido ou inválido, ENTÃO o sistema DEVE ignorá-lo e abrir com os valores padrão, sem erro.
- CMP-03.5 — O sistema DEVE oferecer "Limpar filtros", que volta aos padrões.

### CMP-04 — Escrever o post no composer

**História:** Como social media ou redator, quero escrever o post uma vez, escolher as contas e ajustar o que cada rede pede, para não repetir o trabalho em cada rede.

**Critérios de aceite**
- CMP-04.1 — O composer DEVE ter rota própria na sub-conta (criar um post novo e abrir um post existente pelo id), e o link de post enviado no e-mail de falha (AGE-08.6) DEVE abrir esse post.
- CMP-04.2 — O composer DEVE permitir escolher várias contas da sub-conta, com busca, "Selecionar todas" e "Limpar". Contas `NEEDS_REAUTH` DEVEM aparecer com o aviso e o atalho "Reconectar"; contas `DISCONNECTED` só aparecem se já forem destino do post.
- CMP-04.3 — O composer DEVE ter uma legenda-base e, QUANDO o usuário ligar "Personalizar por rede", uma aba por rede escolhida com legenda própria e as opções daquela rede (formato e os campos da rede, como título e privacidade no YouTube e no TikTok).
- CMP-04.4 — O composer DEVE permitir anexar mídias da biblioteca da sub-conta e enviar novas mídias sem sair da tela, e reordená-las. A mídia vale para todos os destinos.
- CMP-04.5 — O composer DEVE mostrar o contador de caracteres da legenda contra o menor limite entre as redes escolhidas e, com "Personalizar por rede", o de cada aba contra o limite daquela rede.
- CMP-04.6 — ENQUANTO o usuário edita, o composer DEVE validar cada destino com as mesmas regras do servidor (AGE-02.3) e mostrar, por destino, cada problema em pt-BR.
- CMP-04.7 — SE o servidor recusar com `POST_VALIDATION_FAILED`, ENTÃO o composer DEVE mostrar os problemas no destino e no campo de cada um.
- CMP-04.8 — SE o usuário tentar sair do composer com alterações não salvas, ENTÃO o sistema DEVE pedir confirmação.
- CMP-04.9 — SE o post tiver sido mudado por outra pessoa desde que foi aberto (`POST_VERSION_CONFLICT`), ENTÃO o composer DEVE avisar e oferecer recarregar, sem descartar o texto digitado sem confirmação.

### CMP-05 — Pré-visualização por rede

**História:** Como social media, quero ver como o post vai ficar em cada rede antes de agendar, para pegar corte de legenda e mídia errada.

**Critérios de aceite**
- CMP-05.1 — O composer DEVE mostrar, ao lado do formulário, uma pré-visualização de cada destino escolhido (Instagram, Facebook, TikTok, YouTube), com abas por rede.
- CMP-05.2 — A pré-visualização DEVE usar o nome e o avatar da conta, a proporção real do formato, a navegação entre as mídias do carrossel e o corte da legenda no ponto em que a rede mostra "mais".
- CMP-05.3 — QUANDO o usuário mudar a legenda, as mídias, o formato ou as opções, a pré-visualização DEVE se atualizar sem recarregar a página.

### CMP-06 — Salvar, agendar e publicar agora

**História:** Como MANAGER, quero agendar ou publicar o post direto do composer, escolhendo dia e hora no fuso do cliente, para o conteúdo sair sem eu estar presente.

**Critérios de aceite**
- CMP-06.1 — O composer DEVE oferecer "Salvar rascunho" a EDITOR e MANAGER, e "Agendar" e "Publicar agora" só a MANAGER. VIEWER DEVE ver o post só para leitura.
- CMP-06.2 — O modal de agendar DEVE ter um calendário para o dia, um campo de hora em 24 h que aceita qualquer minuto e sugere múltiplos de 5, e o fuso da sub-conta sempre visível.
- CMP-06.3 — O modal de agendar DEVE impedir escolher horário no passado ou a mais de 365 dias, com a mesma regra do servidor (AGE-03.2).
- CMP-06.4 — QUANDO o usuário escolher "Publicar agora", o sistema DEVE pedir confirmação com as contas de destino antes de enviar.
- CMP-06.5 — SE o servidor recusar com `ACCOUNT_NOT_ACTIVE`, ENTÃO o composer DEVE mostrar quais contas precisam reconectar, com o atalho para a reconexão.
- CMP-06.6 — QUANDO o post for salvo, agendado ou publicado, o sistema DEVE confirmar com uma notificação e voltar ao calendário no dia do post.
- CMP-06.7 — O post DEVE ter um único horário para todos os destinos no composer.

### CMP-07 — Acompanhar e resolver cada destino

**História:** Como MANAGER, quero ver no post o que aconteceu em cada rede e resolver dali mesmo, para não depender de suporte quando algo falha.

**Critérios de aceite**
- CMP-07.1 — Ao abrir um post, o sistema DEVE mostrar cada destino com conta, formato, status, horário, número de tentativas, motivo da falha ou da retenção em pt-BR e, se publicado, o link para o post na rede.
- CMP-07.2 — ENQUANTO um destino não puder mais ser editado (saiu para publicação ou terminou), o composer DEVE mostrar esse destino só para leitura e dizer por quê.
- CMP-07.3 — QUANDO um destino estiver `FAILED`, o sistema DEVE oferecer a MANAGER "Tentar de novo" (AGE-08.5).
- CMP-07.4 — QUANDO um destino estiver `ON_HOLD` por conta sem acesso, o sistema DEVE mostrar o motivo e o atalho "Reconectar conta".
- CMP-07.5 — QUANDO um destino estiver `ON_HOLD` com motivo `OVERDUE`, o sistema DEVE oferecer a MANAGER publicar agora, reagendar ou cancelar (AGE-09.4).
- CMP-07.6 — O sistema DEVE oferecer a MANAGER cancelar o post e apagá-lo, e a EDITOR apagar o rascunho, com confirmação, nos casos que o motor permite (AGE-04.4, AGE-04.5).
- CMP-07.7 — QUANDO o status de um destino mudar enquanto o post estiver aberto, o sistema DEVE mostrar o novo status em até 30 segundos, sem o usuário recarregar.

### CMP-08 — Criar a partir do calendário

**História:** Como social media, quero clicar num horário vazio do calendário e já cair no composer com a data preenchida, para montar o mês mais rápido.

**Critérios de aceite**
- CMP-08.1 — QUANDO um EDITOR ou MANAGER clicar num horário vazio da grade (Semana ou Dia), o sistema DEVE abrir o composer com aquele dia e hora já escolhidos para o agendamento.
- CMP-08.2 — QUANDO um EDITOR ou MANAGER clicar num dia vazio da visão Mês, o sistema DEVE abrir o composer com aquele dia e o horário padrão de 09:00.
- CMP-08.3 — SE o horário clicado estiver no passado, ENTÃO o sistema NÃO DEVE abrir o composer por ali.
- CMP-08.4 — ONDE houver filtro de uma única conta ativo, o composer DEVE abrir com essa conta já escolhida.
- CMP-08.5 — VIEWER NÃO DEVE ver a opção de criar.

### CMP-09 — Arrastar para reagendar

**História:** Como MANAGER, quero arrastar um post para outro dia ou hora no calendário, para reorganizar o mês sem abrir cada post.

**Critérios de aceite**
- CMP-09.1 — QUANDO um MANAGER soltar um post em outro dia da visão Mês, o sistema DEVE reagendá-lo para esse dia, mantendo a hora local.
- CMP-09.2 — QUANDO um MANAGER soltar um post em outro horário da grade (Semana ou Dia), o sistema DEVE reagendá-lo para esse dia e hora, em passos de 15 minutos.
- CMP-09.3 — O reagendamento DEVE valer para todos os destinos do post que ainda podem ser editados, com as mesmas regras do motor (AGE-03.2, AGE-04.1, AGE-04.2).
- CMP-09.4 — SE o destino for o passado ou o post não puder ser reagendado (`POST_LOCKED`, rascunho, publicado), ENTÃO o sistema DEVE recusar, devolver o card ao lugar e dizer o motivo.
- CMP-09.5 — QUANDO o reagendamento por arrastar der certo, o sistema DEVE oferecer "Desfazer" na notificação por pelo menos 5 segundos.
- CMP-09.6 — O sistema DEVE oferecer o mesmo reagendamento sem mouse, pelo menu de ações do card ("Mover para…").
- CMP-09.7 — EDITOR e VIEWER NÃO DEVEM conseguir arrastar posts.

### CMP-10 — Ações em massa

**História:** Como MANAGER, quero adiar, cancelar ou apagar vários posts de uma vez, para reagir quando o cliente muda o planejamento do mês.

**Critérios de aceite**
- CMP-10.1 — A visão Lista DEVE permitir selecionar posts um a um, todos da página ou todos os que atendem aos filtros, mostrando quantos estão selecionados.
- CMP-10.2 — QUANDO um MANAGER aplicar "Adiar", o sistema DEVE mover cada post selecionado o número de dias, horas ou minutos informado (para frente ou para trás). Em dias, DEVE manter a hora local mesmo com mudança de horário de verão.
- CMP-10.3 — QUANDO um MANAGER aplicar "Cancelar" ou "Apagar", o sistema DEVE pedir confirmação com a quantidade de posts e aplicar a cada post a mesma regra da ação individual (AGE-04.4, AGE-04.5).
- CMP-10.4 — A ação em massa DEVE tratar cada post de forma independente: SE algum post não puder receber a ação (`POST_LOCKED`, `SCHEDULE_IN_PAST`, `SCHEDULE_TOO_FAR`, `POST_NOT_DELETABLE`), ENTÃO o sistema DEVE aplicar nos demais e mostrar, ao fim, quantos deram certo e a lista dos que não deram, com o motivo.
- CMP-10.5 — SE a seleção passar de 500 posts, ENTÃO o sistema DEVE recusar com `BULK_TOO_LARGE`.
- CMP-10.6 — QUANDO uma ação em massa terminar, o sistema DEVE registrar na auditoria cada post alterado, como na ação individual (AGE-12.1), e a ação em massa com usuário, tipo e quantidade.
- CMP-10.7 — SE um EDITOR ou VIEWER tentar uma ação em massa, ENTÃO o sistema DEVE recusar com `FORBIDDEN`.

### CMP-11 — Primeiro comentário no Instagram e no Facebook

**História:** Como social media, quero que o sistema publique o primeiro comentário logo depois do post, para tirar as hashtags da legenda sem ter de entrar na rede.

**Critérios de aceite**
- CMP-11.1 — O composer DEVE ter um campo de primeiro comentário, com legenda-base e, com "Personalizar por rede", um por rede, indicando que ele só sai no Instagram e no Facebook.
- CMP-11.2 — O sistema DEVE validar o primeiro comentário contra o limite de caracteres de cada rede, pela mesma configuração compartilhada (AGE-02.3).
- CMP-11.3 — QUANDO um destino do Instagram ou do Facebook com primeiro comentário for publicado, o sistema DEVE publicar o comentário no post recém-criado, uma única vez.
- CMP-11.4 — SE o comentário falhar por motivo temporário, ENTÃO o sistema DEVE tentar de novo, com o mesmo intervalo do AGE-08.1. SE falhar de vez, ENTÃO DEVE manter o destino `PUBLISHED` e mostrar no post que o comentário não saiu, com o motivo em pt-BR.
- CMP-11.5 — SE a conta não tiver a permissão da rede para comentar, ENTÃO a validação do destino DEVE recusar o agendamento com `COMMENT_PERMISSION_MISSING` e o atalho para reconectar a conta.
- CMP-11.6 — QUANDO o comentário for publicado, o sistema DEVE mostrar no post o link para ele na rede, quando a rede devolver.
- CMP-11.7 — O sistema DEVE registrar na auditoria a publicação e a falha do comentário, sem o texto dele.

## Requisitos não funcionais

- CMP-NF1 — Desempenho: a visão Mês com 500 posts na sub-conta DEVE abrir em até 1,5 s (p95, rede de banda larga) e a API do intervalo de um mês DEVE responder em até 300 ms (p95) com 2.000 destinos.
- CMP-NF2 — Acessibilidade: calendário e composer usáveis só com teclado (setas para mudar de dia na grade, Enter para abrir), rótulos ARIA em pt-BR (nunca chaves de tradução cruas) e nenhuma violação do `axe` nas telas novas.
- CMP-NF3 — Telas: composer e calendário pensados para desktop a partir de 1280 px; a visão Lista e a tela do post usáveis a 375 px.
- CMP-NF4 — Toda rota nova com tenant na URL, rate limit nomeado, zod `strict()`, filtros e ordenação só por whitelist, e entrada na suíte de isolamento entre sub-contas.
- CMP-NF5 — Testes E2E com Playwright, com as redes falsas do motor: criar, agendar, arrastar, adiar em massa e publicar um mês de posts (marco M4). A conferência com as redes de verdade usa só apps e contas de teste (CON-NF2).
- CMP-NF6 — O primeiro comentário segue as garantias do motor: o job leva só ids e `locationId`, nada de token ou texto no log, e nunca é publicado duas vezes (mesmo teste de caos do AGE-NF3, ampliado aos comentários).

## Perguntas em aberto

- [ ] Escopos para comentar (Instagram: `instagram_manage_comments` pelo Login do Facebook e `instagram_business_manage_comments` pelo Unified Login; Facebook: `pages_manage_engagement`) entram na revisão da Meta (M0) e nos escopos pedidos na conexão (spec 01). Contas já conectadas precisarão reconectar para ganhar a permissão. Responsável: design, com consulta à documentação oficial.
- [x] CMP-11.5: falta de permissão para comentar bloqueia o agendamento (decisão do dono, 14/12/2026).
- [ ] Biblioteca de calendário (drag-and-drop e grade de horas) e de seleção de data: ADR na spec, como manda o `stack.md`. Responsável: design.
- [ ] CMP-07.7: atualizar o status por consulta periódica (proposta, sem WebSocket até a spec 08). Responsável: design.

## Changelog

| Data | Mudança |
| --- | --- |
| 14/12/2026 | Versão inicial, a partir das seções 4, 10.1.1, 10.1.2 e 10.1.6 da referência e da entrevista com o dono: legenda e opções por rede (mídia única), primeiro comentário só no Instagram e no Facebook, ações em massa "adiar", "cancelar" e "apagar", pré-visualização simplificada, contagem por dia e conflito a 60 min, arrastar só reagenda, sem categorias (spec 06), filtros na URL e última visão no navegador, hora em 24 h sugerindo múltiplos de 5, composer em página própria. |
| 14/12/2026 | Aprovado pelo dono; CMP-11.5 confirmado: sem permissão de comentar, o agendamento é recusado. |
