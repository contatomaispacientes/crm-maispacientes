# ADR-026 — Aprovação como trava no envio, não no agendamento

**Status:** Aceito · 15/12/2026 · Spec 08 (aprovada pelo dono em modo entrega)

## Contexto
A spec 08 traz a aprovação interna (redator envia, social media aprova) e a aprovação do cliente por link público. Havia dois lugares para exigir a aprovação:

1. **No agendamento:** só deixar agendar post aprovado. Simples de explicar, mas obriga a agência a montar o mês em rascunho, mandar o link, esperar e só então agendar post por post. Qualquer edição depois da aprovação exigiria desagendar.
2. **No envio:** agendar continua livre; o motor confere a aprovação no instante em que o destino vai sair.

O motor (spec 02, ADR-020) já tem o lugar certo para isso: o `publish` reserva o envio numa transação, antes do ponto sem volta (`send_started_at`), e já retém destinos (`ON_HOLD`) por conta que precisa reconectar ou por horário vencido.

## Decisão
- **A trava fica no envio.** Rascunhos e agendamentos continuam permitidos sem aprovação (APR-05.3). Na transação que reserva o envio, o `publish` lê `locations.approval_mode` e `posts.approval_status`; com modo diferente de `NONE` e post fora de `APPROVED`, o destino vai a `ON_HOLD` com o motivo novo `APPROVAL_PENDING` e nada é enviado (APR-05.1). O `prepare` pode rodar antes: ele não publica nada.
- **Liberação ao aprovar.** Quando o post chega a `APPROVED`, o mesmo service que aprova devolve a `SCHEDULED` os destinos retidos com horário no futuro e passa a `OVERDUE` (a decisão de vencido da spec 02) os de horário já passado, na mesma transação, e chama o dispatcher depois do commit (APR-05.2).
- **Corrida aprovar × publicar** serializada pela trava da linha do post (`lockPost`, a mesma do gatilho `post_targets_refresh_post`): ou o envio vê `APPROVED`, ou a aprovação vê o destino já retido e o libera (APR-NF2).
- **Aprovação do post inteiro**, numa coluna de `posts` (`approval_status`, `approved_version`), com histórico em `post_approval_events`. Não há aprovação por destino nesta entrega.
- **Máquina de estados pura no `shared`** (`approvalTransition`), usada pela api para decidir e pelo web para mostrar só os botões válidos.
- **Modo por sub-conta** (`locations.approval_mode`, padrão `NONE`): nada muda para as sub-contas atuais até alguém ligar.
- **Link do cliente** com o mesmo formato de token do convite de conexão (ADR-017), sem login, por período e com validade.

## Consequências
- A agência monta o mês inteiro no calendário e manda o link; o que chegar à hora sem aprovação fica retido e sai sozinho se aprovado a tempo.
- Um post agendado sem aprovação pode ficar retido sem ninguém notar até a hora: o selo no calendário e o filtro "Aguardando aprovação" mitigam; as notificações ficam para uma spec própria.
- O motivo `APPROVAL_PENDING` entra em `post_hold_reason`; telas que tratam retenção precisam distingui-lo de "reconectar" e "vencido".
- Mudar o modo só vale para o que ainda não saiu (APR-01.3); os status de aprovação dos posts ficam como estão, e a máquina aceita decidir um post que ficou numa etapa de outro modo.
