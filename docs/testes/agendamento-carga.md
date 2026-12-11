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
