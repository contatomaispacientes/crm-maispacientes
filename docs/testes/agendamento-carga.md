# Motor de agendamento — teste de carga (spec 02, tarefa 18)

Comando: `pnpm test:load:publish` (detalhes em `apps/server/README.md`). Atraso = `started_at - run_at`, gravados no destino (AGE-05.4, AGE-NF1).

## Ambiente

- Dois `worker` e um `scheduler` a partir do build (`dist`), Postgres 17 e Redis 7 em contêiner, numa máquina de desenvolvimento (Windows 11, Docker Desktop).
- "Rede" falsa do teste de caos (`test/chaos/child.cjs`) com 200 ms de latência e mais 100 ms em volta do envio. Nenhuma recusa.
- Mistura de redes: 46% Instagram, 46% Facebook, 6% TikTok, 2% YouTube. São 100 contas em 20 sub-contas.
- Limites da Regra 12 com os padrões: concorrência 8/8/4/2 por worker. Teto por fila de 600/600/60/20 jobs por minuto (subiu de 120 no Instagram e no Facebook nesta tarefa). Limite por conta: 30 por minuto, 6 no TikTok.

## Resultado — 11/12/2026

### Pico: 500 destinos no mesmo minuto

| Métrica | Valor |
| --- | --- |
| Publicados | 500 de 500 (100%) |
| p50 | 4,1 s |
| p95 | 7,2 s |
| **p99** | **7,6 s** (meta ≤ 60 s) |
| Máximo | 7,6 s |
| p99 por rede | Instagram 7,6 s · Facebook 7,6 s · TikTok 2,7 s · YouTube 2,0 s |
| Duplicidades na rede | 0 |

O atraso do pico vem da concorrência das filas, não do despacho. Cada fila do Instagram e do Facebook tem 16 envios simultâneos (8 por worker), e cada envio leva cerca de 0,3 s na rede falsa. Assim, 230 destinos por fila terminam em uns 5 s, mais o ciclo do dispatcher. Para um pico maior, aumente `PUBLISH_CONCURRENCY_<REDE>` ou o número de workers.

### Sustentado: 1.000 destinos por hora por 3 horas

Teste em tempo comprimido: cada hora durou 6 min (`LOAD_HOUR_MS`), 10 vezes a taxa real (cerca de 167 destinos por minuto).

| Métrica | Valor |
| --- | --- |
| Publicados | 3.000 de 3.000 (100%) |
| Em aberto ao fim de cada hora (+1 min) | 0 · 0 · 0 |
| p50 / p95 / **p99** / máximo | 0,05 s / 0,10 s / **0,12 s** / 0,24 s |
| p99 por rede | Instagram 0,12 s · Facebook 0,11 s · TikTok 0,22 s · YouTube 0,12 s |
| Duplicidades na rede | 0 |

## Leitura

- **AGE-NF1:** passou com folga. O p99 foi de 7,6 s no pico e de 0,12 s em carga sustentada, contra a meta de 60 s.
- **AGE-NF2:** 100% de sucesso com a rede sem recusas, acima da meta de ≥ 99,5%.
- **AGE-NF4:** passou. O pico de 500 destinos no mesmo minuto ficou dentro do AGE-NF1, e 3 horas a 10 vezes a taxa prevista terminaram sem fila acumulada.
- **Limitação:** a rede falsa não reproduz a latência real (vídeos do TikTok e do YouTube levam minutos para subir). Nesses casos, o atraso de início continua valendo, mas a concorrência de 4 e 2 por worker limita a vazão.

# Composer — teste de caos com o primeiro comentário (spec 03, tarefa 8)

Comando: `pnpm test:chaos` (em `apps/server`; build + `vitest.chaos.config.ts`). A suíte é a do teste de caos da spec 02 (`test/chaos/publish.chaos-spec.ts`), ampliada aos comentários (CMP-NF6).

## Ambiente

- api, dois `worker` e um `scheduler` a partir do build (`dist`), Postgres 17 e Redis 7 **sem persistência** em contêiner. Máquina de desenvolvimento (Windows 11, Docker Desktop).
- 1.000 destinos no mesmo minuto, em 5 sub-contas com 5 contas do Instagram e 5 do Facebook cada. Metade dos destinos de cada rede (500) tem primeiro comentário: 250 pelo comentário-base do post e 250 pelo ajuste do destino.
- "Rede" de caos (`test/chaos/child.cjs`): 200 ms de latência. Cada post fica em `chaos.network_posts` e cada comentário em `chaos.network_comments`, com o post a que respondeu. O texto do comentário não é guardado, só se trazia o marcador esperado. A verificação do comentário lista os da rede, como o Instagram e o Facebook.

## Quedas (rodada de 14/12/2026, 574 s no total)

| Tempo | Evento |
| --- | --- |
| 104 s | SIGKILL do scheduler com 100 destinos reservados; scheduler novo em 5 s |
| 171 s | SIGKILL de um worker com 157 posts na rede (envio de posts no meio) |
| 183 s | SIGKILL dos **dois** workers com 19 comentários depois do ponto sem volta e 81 comentários na rede; dois workers novos em 7 s |
| 195 s | Redis reiniciado (fila inteira perdida) com 675 posts na rede |
| 537 s | Todos os destinos e todos os comentários encerrados |

## Resultado

| Métrica | Valor |
| --- | --- |
| Destinos publicados exatamente uma vez | 1.000 de 1.000 (0 `PUBLISH_UNCONFIRMED`, 0 duplicados) |
| Comentários criados | 500 (só nos destinos publicados com comentário; nenhum nos sem) |
| Comentários publicados exatamente uma vez | 500 de 500, todos no post certo e com o texto efetivo |
| Comentários `FAILED` | 0 |
| Comentários duplicados na rede | **0** |
| Comentários com mais de uma tentativa | 21 |
| `verify-comment` com envio iniciado | 19: 11 acharam o comentário na rede (`PUBLISHED`), 8 não acharam e voltaram a `RETRYING` |
| Envios caídos antes do ponto sem volta | 13 (`LEASE_EXPIRED`, nova tentativa sem verificar) |
| Varredura de segredos | Sem token, link assinado, legenda nem texto de comentário nos logs de todos os processos (inclusive os derrubados), na auditoria e no Redis (antes do reinício e no fim) |

## Leitura

- **CMP-NF6:** passou. Nenhum comentário saiu duas vezes, mesmo com os workers mortos depois do `send_started_at`. O prazo de 2 min venceu, o dispatcher mandou o `verify-comment` e a verificação decidiu entre `PUBLISHED` e nova tentativa. Os jobs perdidos com o Redis voltaram pelo dispatcher (Regra 4.6).
- Como a rede de caos sempre responde à verificação, nenhum comentário ficou `FAILED` "confira na rede". O teste aceita `FAILED` desde que tenha motivo (`failure_message`), como pede a tarefa.
- Nenhum bug encontrado no `comment.service` nem no dispatcher.
