# 02 — Motor de agendamento · Requisitos

> Status: **Implementado** · Prefixo: `AGE` · Depende de: 00 (Fundação), 01 (Conexões) · Marco: M3

## Contexto

Atende o **O1 (publicar no horário, sem duplicar)**: ≥ 99,5% dos posts publicados com atraso p99 ≤ 60 s e nenhum post publicado duas vezes. Também sustenta o **O4**, porque define o que acontece com os posts de uma conta que precisa reconectar ou foi desconectada (retenção prometida no CON-08.3).

Este módulo é o motor: o post e seus destinos (um por conta), a validação por rede, o agendamento, a publicação nas quatro redes do MVP, as falhas, as novas tentativas e a retenção. A API que ele expõe é a base do composer e do calendário (spec 03). Esta spec não tem telas novas, exceto a contagem de posts agendados no aviso de desconexão, que já existe (CON-08.1).

Desenho de referência: seções 5.4, 10.1.3, 10.1.4 e 10.1.9 de `docs/reference/spec-gestao-marketing-crm.md` (o banco como fonte da verdade, um dispatcher por polling, filas por rede, preparação antecipada e idempotência).

## Fora de escopo

- Composer, calendário, lista de posts e ações em massa na interface (spec 03).
- Recorrência (RRULE), fila evergreen, melhor horário e importação CSV (spec 06).
- Aprovação interna e link público de aprovação (spec 08), além de notificações em tempo real (WebSocket) e central de notificações (spec 08).
- Coleta de métricas e sincronização de posts nativos (spec 04).
- Transcodificar ou redimensionar mídia automaticamente: a mídia que não cumpre as regras da rede é recusada na validação, com o motivo.
- Editar ou apagar na rede um post que já foi publicado. Apagar no sistema não remove o post da rede.
- Impulsionar posts (anúncios), LinkedIn, Google Business Profile e outras redes.

## Requisitos

### AGE-01 — Post com um destino por conta

**História:** Como social media, quero escrever um post uma vez e escolher em quais contas da sub-conta ele sai, com ajustes por rede, para não repetir o trabalho em cada rede.

**Critérios de aceite**
- AGE-01.1 — O sistema DEVE guardar um post com um conteúdo-base (legenda e mídias) e um **destino** por conta escolhida, cada um com formato, ajustes próprios (legenda e opções da rede) e status próprio.
- AGE-01.2 — O sistema DEVE aceitar como destino só contas sociais da mesma sub-conta e no máximo um destino por conta em cada post. Caso contrário, DEVE recusar com `SOCIAL_ACCOUNT_NOT_FOUND` ou `DUPLICATE_TARGET`.
- AGE-01.3 — O sistema DEVE aceitar só mídias da biblioteca da mesma sub-conta e com status `READY`. Caso contrário, DEVE recusar com `ASSET_NOT_FOUND` ou `ASSET_NOT_READY`.
- AGE-01.4 — QUANDO um EDITOR ou MANAGER salvar um post sem agendar, o sistema DEVE guardá-lo como rascunho, sem exigir que ele passe na validação das redes.
- AGE-01.5 — O sistema DEVE derivar o status do post a partir dos destinos: `DRAFT`, `SCHEDULED`, `PUBLISHING`, `PUBLISHED`, `PARTIALLY_FAILED`, `FAILED`, `ON_HOLD` ou `CANCELED`.

### AGE-02 — Validação por rede

**História:** Como social media, quero saber antes do horário se o post não cabe em alguma rede, para corrigir a tempo em vez de descobrir a falha depois.

**Critérios de aceite**
- AGE-02.1 — QUANDO um post for agendado ou publicado agora, o sistema DEVE validar cada destino contra as regras do formato na rede: tamanho da legenda, quantidade e tipo de mídias, tamanho, duração e proporção da mídia, e campos obrigatórios (ex.: título no YouTube, privacidade no TikTok e no YouTube).
- AGE-02.2 — SE algum destino não passar, ENTÃO o sistema DEVE recusar com `POST_VALIDATION_FAILED`, listando por destino cada problema com uma mensagem em pt-BR, e não agendar nenhum destino do post.
- AGE-02.3 — O sistema DEVE manter as regras de cada rede numa configuração versionada e compartilhada entre o servidor e o front, para o composer poder validar antes de enviar.
- AGE-02.4 — QUANDO o post for preparado para publicar (AGE-06), o sistema DEVE validar de novo. SE o destino não passar mais, ENTÃO DEVE marcá-lo `FAILED` com o motivo, sem chamar a rede.

### AGE-03 — Agendar e publicar agora

**História:** Como MANAGER, quero agendar um post para um horário ou publicá-lo agora, para o conteúdo sair sem eu estar presente.

**Critérios de aceite**
- AGE-03.1 — QUANDO um MANAGER agendar um post, o sistema DEVE guardar o horário como instante UTC, interpretado e exibido no fuso da sub-conta, e marcar os destinos `SCHEDULED`.
- AGE-03.2 — SE o horário estiver no passado, ENTÃO o sistema DEVE recusar com `SCHEDULE_IN_PAST`. SE estiver a mais de 365 dias, DEVE recusar com `SCHEDULE_TOO_FAR`.
- AGE-03.3 — SE alguma conta de destino não estiver `ACTIVE` no momento do agendamento, ENTÃO o sistema DEVE recusar com `ACCOUNT_NOT_ACTIVE`, indicando quais contas precisam reconectar.
- AGE-03.4 — QUANDO um MANAGER escolher publicar agora, o sistema DEVE seguir o mesmo caminho do agendamento, com o horário igual ao instante do pedido.
- AGE-03.5 — SE um EDITOR ou VIEWER tentar agendar, publicar, cancelar ou tentar de novo, ENTÃO o sistema DEVE recusar com `FORBIDDEN`.

### AGE-04 — Editar, reagendar e cancelar

**História:** Como MANAGER, quero mudar ou cancelar um post agendado até perto do horário, para corrigir erros sem precisar apagar e refazer.

**Critérios de aceite**
- AGE-04.1 — ENQUANTO um destino estiver `SCHEDULED`, `ON_HOLD` ou `FAILED`, o sistema DEVE permitir editar o conteúdo, os ajustes, o horário e a lista de destinos, e DEVE validar de novo (AGE-02).
- AGE-04.2 — SE um destino já tiver saído para publicação (entrou na fila de envio ou está publicando), ENTÃO o sistema DEVE recusar a edição e o cancelamento dele com `POST_LOCKED`.
- AGE-04.3 — QUANDO um post agendado for editado depois da preparação antecipada, o sistema DEVE descartar o que foi preparado e preparar de novo.
- AGE-04.4 — QUANDO um MANAGER cancelar um post, o sistema DEVE marcar `CANCELED` os destinos que ainda não saíram para publicação, e nenhum deles DEVE ser publicado depois.
- AGE-04.5 — QUANDO um MANAGER apagar um post em rascunho, cancelado ou com todos os destinos encerrados, o sistema DEVE removê-lo das listas. Apagar não remove o post da rede.

### AGE-05 — Pontualidade e sobrevivência a falhas do sistema

**História:** Como dono da agência, quero que os posts saiam no minuto certo mesmo se um processo reiniciar, para cumprir o combinado com o cliente.

**Critérios de aceite**
- AGE-05.1 — O sistema DEVE usar o banco como fonte da verdade dos horários, de modo que reiniciar a api, o worker, o scheduler ou o Redis não perca nenhum post agendado.
- AGE-05.2 — QUANDO chegar o horário de um destino `SCHEDULED`, o sistema DEVE iniciar a publicação dele, com atraso dentro do AGE-NF1.
- AGE-05.3 — QUANDO o sistema voltar depois de uma parada e encontrar destinos vencidos há até 30 minutos, DEVE publicá-los. SE estiverem vencidos há mais de 30 minutos, ENTÃO DEVE colocá-los `ON_HOLD` com motivo `OVERDUE`, aguardando a decisão de um MANAGER (AGE-09.4).
- AGE-05.4 — O sistema DEVE registrar, para cada destino publicado, o horário previsto, o de início e o de conclusão, para medir o atraso.

### AGE-06 — Preparação antecipada

**História:** Como social media, quero que vídeos pesados saiam no horário, para não depender do tempo de envio no minuto da publicação.

**Critérios de aceite**
- AGE-06.1 — QUANDO faltarem 10 minutos para o horário de um destino, o sistema DEVE prepará-lo: conferir que a conta segue `ACTIVE` e com acesso válido, validar de novo (AGE-02.4) e, onde a rede permitir, enviar a mídia antes (ex.: container do Instagram).
- AGE-06.2 — SE a preparação falhar por motivo temporário, ENTÃO o sistema DEVE tentar de novo até o horário e, no horário, publicar pelo caminho completo, sem a parte já preparada.
- AGE-06.3 — QUANDO um post for agendado para menos de 10 minutos à frente (ou publicado agora), o sistema DEVE preparar e publicar em seguida, sem esperar.

### AGE-07 — Publicação nas redes do MVP

**História:** Como social media, quero publicar nos formatos que a agência usa em cada rede, para não precisar entrar no app de cada uma.

**Critérios de aceite**
- AGE-07.1 — O sistema DEVE publicar no **Instagram** (conta profissional, pelos dois caminhos de login do CON-02) nos formatos foto, carrossel (2 a 10 mídias) e reel.
- AGE-07.2 — O sistema DEVE publicar na **Página do Facebook** nos formatos texto, texto com link, foto ou fotos, e vídeo.
- AGE-07.3 — O sistema DEVE publicar no **TikTok** no formato vídeo, com a privacidade escolhida no destino entre as opções que a conta permite.
- AGE-07.4 — O sistema DEVE publicar no **YouTube** no formato vídeo (incluindo Shorts), com título, descrição, privacidade e a marcação "conteúdo para crianças".
- AGE-07.5 — QUANDO a publicação terminar, o sistema DEVE guardar no destino o id do post na rede, o link público (quando a rede informar) e o instante da publicação, e marcá-lo `PUBLISHED`.
- AGE-07.6 — O sistema DEVE entregar a mídia à rede a partir do próprio storage, por um link temporário, e nunca a partir do CDN de outra rede (ADR-006).

### AGE-08 — Falhas e novas tentativas

**História:** Como social media, quero que falhas passageiras se resolvam sozinhas e que as definitivas digam o que fazer, para agir só quando preciso.

**Critérios de aceite**
- AGE-08.1 — SE a publicação falhar por motivo temporário (rede fora do ar, erro 5xx, limite de uso da rede), ENTÃO o sistema DEVE tentar de novo após 1, 2, 5, 10 e 30 minutos (5 novas tentativas no máximo), com o destino em `RETRYING`.
- AGE-08.2 — SE as novas tentativas se esgotarem, ENTÃO o sistema DEVE marcar o destino `FAILED` com o motivo `PLATFORM_UNAVAILABLE`.
- AGE-08.3 — SE a rede recusar o conteúdo ou a mídia, ENTÃO o sistema DEVE marcar o destino `FAILED`, sem novas tentativas, com o motivo `CONTENT_REJECTED` ou `MEDIA_REJECTED` e uma mensagem legível em pt-BR (sem o texto cru da rede).
- AGE-08.4 — SE a rede recusar o acesso, ENTÃO o sistema DEVE marcar a conta `NEEDS_REAUTH` pelo mesmo caminho do CON-05 e aplicar a retenção (AGE-09) ao destino e aos demais destinos futuros da conta.
- AGE-08.5 — QUANDO um MANAGER pedir para tentar de novo um destino `FAILED`, o sistema DEVE publicá-lo agora, seguindo as mesmas regras (AGE-02, AGE-03.3). SE o destino não estiver `FAILED`, ENTÃO DEVE recusar com `POST_NOT_RETRYABLE`.
- AGE-08.6 — QUANDO um destino terminar em `FAILED`, o sistema DEVE enviar um e-mail ao autor do post e aos MANAGERs da sub-conta, com a rede, a conta, o motivo e o link para o post, no máximo um e-mail por post a cada hora.

### AGE-09 — Retenção de posts de conta sem acesso

**História:** Como MANAGER, quero que os posts de uma conta que precisa reconectar fiquem guardados e voltem sozinhos, para não perder o planejamento do mês.

**Critérios de aceite**
- AGE-09.1 — QUANDO uma conta passar a `NEEDS_REAUTH` ou `DISCONNECTED`, o sistema DEVE marcar `ON_HOLD` os destinos dela que estiverem `SCHEDULED`, `RETRYING` ou ainda não enviados, com o motivo, e nenhum deles DEVE ser publicado enquanto a conta não voltar.
- AGE-09.2 — QUANDO a conta voltar a `ACTIVE`, o sistema DEVE devolver a `SCHEDULED` os destinos retidos cujo horário ainda não passou.
- AGE-09.3 — QUANDO a conta voltar a `ACTIVE`, os destinos retidos cujo horário já passou DEVEM continuar `ON_HOLD` com o motivo `OVERDUE`.
- AGE-09.4 — QUANDO um MANAGER decidir sobre um destino `ON_HOLD` com motivo `OVERDUE`, o sistema DEVE aceitar publicar agora, reagendar ou cancelar.
- AGE-09.5 — O sistema DEVE informar ao aviso de desconexão (CON-08.1) quantos posts futuros estão agendados ou retidos para a conta.

### AGE-10 — Nenhuma publicação em dobro

**História:** Como dono da agência, quero ter certeza de que nenhum post sai duas vezes, porque isso expõe o cliente.

**Critérios de aceite**
- AGE-10.1 — O sistema DEVE garantir que cada destino seja enviado à rede por no máximo um processo de cada vez, mesmo com vários workers e com o dispatcher rodando de novo.
- AGE-10.2 — SE o resultado de uma tentativa ficar incerto (o processo caiu ou a rede não respondeu depois do envio), ENTÃO, antes de tentar de novo, o sistema DEVE consultar a rede, quando ela permitir, para saber se o post já existe. SE existir, DEVE marcar o destino `PUBLISHED` com os dados encontrados.
- AGE-10.3 — SE não for possível confirmar na rede se o post saiu, ENTÃO o sistema DEVE marcar o destino `FAILED` com o motivo `PUBLISH_UNCONFIRMED` e a mensagem "Confira na rede antes de tentar de novo", sem publicar de novo por conta própria.

### AGE-11 — Consultar posts

**História:** Como qualquer usuário da sub-conta, quero listar e abrir os posts, para acompanhar o que está agendado, saiu ou falhou.

**Critérios de aceite**
- AGE-11.1 — O sistema DEVE listar os posts da sub-conta por intervalo de datas (no fuso da sub-conta), com filtros por status, conta e rede, em ordem de horário e com paginação.
- AGE-11.2 — O sistema DEVE mostrar o detalhe de um post com cada destino: conta, formato, status, horário, motivo da falha ou retenção, link público e número de tentativas.
- AGE-11.3 — SE o post for de outra sub-conta ou não existir, ENTÃO o sistema DEVE responder 404 `POST_NOT_FOUND`.

### AGE-12 — Auditoria

**História:** Como dono da agência, quero saber quem criou, mudou, agendou, cancelou e tentou de novo cada post, para responder a qualquer dúvida do cliente.

**Critérios de aceite**
- AGE-12.1 — O sistema DEVE registrar na auditoria: criação, edição, agendamento, reagendamento, cancelamento, exclusão, nova tentativa manual e decisão sobre posts vencidos, com usuário e horário.
- AGE-12.2 — O sistema DEVE registrar as transições feitas pelo sistema (publicado, falhou, retido, liberado), sem conteúdo do post nem dados de acesso.

## Requisitos não funcionais

- AGE-NF1 — Pontualidade: p99 do atraso (início da publicação menos horário previsto) ≤ 60 s, medido em carga simulada com as redes falsas.
- AGE-NF2 — Taxa de sucesso ≥ 99,5% dos destinos, excluídas as recusas da rede (AGE-08.3) e as contas sem acesso (AGE-09).
- AGE-NF3 — Zero publicação em dobro no teste de caos: derrubar o worker no meio da publicação, o scheduler durante o despacho e o Redis com jobs na fila, em pelo menos 1.000 destinos.
- AGE-NF4 — Escala: 50 mil destinos por mês, com picos de 500 destinos no mesmo minuto, sem perder o AGE-NF1. O desenho atende 10× isso com mais workers.
- AGE-NF5 — Limites de saída por rede, por app e por conta, respeitando as cotas documentadas de cada rede (ex.: publicações por conta a cada 24 h no Instagram, cota diária da API do YouTube).
- AGE-NF6 — Jobs levam só ids e `locationId`; tokens são lidos no momento do uso (`GrantTokensService`) e nunca vão para o payload do job, os logs ou a auditoria. Links temporários de mídia expiram em até 1 hora.
- AGE-NF7 — Toda rota com tenant na URL, rate limit nomeado, zod `strict()`, filtros e ordenação só por whitelist, e todas as rotas na suíte de isolamento entre sub-contas.
- AGE-NF8 — Testes automatizados usam adapters falsos das redes. As verificações nas redes de verdade usam só apps e contas de teste (CON-NF2).

## Perguntas em aberto

- [x] Stories do Instagram e posts de foto do TikTok: fora do MVP (decisão do dono, 09/12/2026).
- [x] Primeiro comentário automático: fica para a spec 03 (decisão do dono, 09/12/2026).
- [x] Tolerância de 30 minutos para vencidos depois de uma parada (AGE-05.3): mantida (decisão do dono, 09/12/2026).
- [x] Agendar para conta que não está `ACTIVE`: recusado com `ACCOUNT_NOT_ACTIVE` (decisão do dono, 09/12/2026).
- [x] E-mail de falha (AGE-08.6): fica nesta spec, ao autor e aos MANAGERs, no máximo um por post por hora (decisão do dono, 09/12/2026).
- [ ] Cotas vigentes de cada rede (Instagram por conta/24 h, TikTok por dia e app não auditado só privado, cota diária da API do YouTube e pedido de aumento no M0). Responsável: design, com consulta à documentação oficial.
- [ ] Quais redes permitem consultar se um post já existe (AGE-10.2) e com que chave. Responsável: design.

## Changelog

| Data | Mudança |
| --- | --- |
| 09/12/2026 | Versão inicial, a partir das seções 5.4 e 10.1 da referência. Decisões propostas para revisão: só agendamento único e publicar agora (recorrência e fila na spec 06); EDITOR só rascunho, MANAGER agenda e publica; edição até sair para publicação; retenção `ON_HOLD` com retorno automático e decisão sobre vencidos; incerteza de publicação vira falha `PUBLISH_UNCONFIRMED` em vez de nova tentativa. |
| 09/12/2026 | Aprovado pelo dono, com as propostas das perguntas em aberto aceitas. |
| 11/12/2026 | AGE-06.1: o exemplo do upload antecipado do YouTube saiu (tarefa 15 do design): sem o escopo `youtube.force-ssl` não há como mudar a privacidade nem apagar o vídeo preparado, e o YouTube sobe no horário. |
