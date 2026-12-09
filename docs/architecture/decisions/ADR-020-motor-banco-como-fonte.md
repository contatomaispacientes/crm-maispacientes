# ADR-020 — Motor de agendamento: banco como fonte, reserva condicional e verificação antes de repetir

**Status:** Aceito · 09/12/2026 · Spec 02 (aprovado pelo usuário)

## Contexto
O O1 pede publicação no minuto certo e nenhum post em dobro, mesmo com processos caindo. Jobs atrasados só no Redis somem se o Redis cair e são difíceis de reagendar. A referência sugere um dispatcher com `SELECT … FOR UPDATE SKIP LOCKED`, mas o scheduler é instância única (FND-12.3) e o `crm_system` é só de leitura.

## Decisão
- `post_targets` guarda horário, estado, `attempt`, novas tentativas e prazo de trabalho (`lease_until`). O Redis só transporta jobs; o dispatcher recria qualquer job perdido a partir do banco, com o mesmo `jobId`.
- Duas reservas atômicas por `UPDATE … WHERE status = … RETURNING`, no cliente do app com RLS: `SCHEDULED/RETRYING → QUEUED` (dispatcher, `attempt + 1`) e `QUEUED → PUBLISHING` (worker, mesmo `attempt`). Só um processo vence cada uma.
- Novas tentativas decididas no banco (`next_attempt_at`), não no `attempts` do BullMQ.
- Antes do primeiro passo que cria algo visível na rede, o worker grava `send_started_at`; cada referência devolvida pela rede é gravada na hora. Resultado incerto → `verify` na rede; sem prova de que não saiu → `FAILED` `PUBLISH_UNCONFIRMED`, nunca nova tentativa automática.

## Consequências
- Reiniciar api, worker, scheduler ou Redis não perde nem duplica posts (teste de caos da spec 02).
- No Facebook, que não deixa provar que um post não saiu, uma queda no meio do envio pede conferência manual.
- O `crm_system` continua só de leitura; o dispatcher escreve pelo cliente do app, sub-conta por sub-conta.
