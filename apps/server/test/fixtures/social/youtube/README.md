# Respostas da YouTube Data API v3 (upload resumível)

Montadas a partir da documentação do Google (referência de `videos.insert` e guia do protocolo
resumível, consultados em 11/12/2026), com ids fictícios. **Não são gravações reais**: a
conferência em sandbox (`docs/testes/publicacao-sandbox.md`, tarefa 15) troca o que divergir.

- `publish-video.json`: recurso `video` devolvido no fim do upload (`201`), um por estado de
  `status.uploadStatus` (`uploaded`, `rejected`, `failed`).
- `publish-errors.json`: um corpo de erro por `error.errors[].reason`.

A abertura da sessão responde `200` sem corpo e com o cabeçalho `Location`; as partes do meio e a
consulta de sessão incompleta respondem `308` com `Range: bytes=0-N` (sem `Range` quando nada
chegou); sessão vencida responde `404`.

# Respostas da YouTube Data API v3 e da YouTube Analytics API v2 (métricas, spec 10)

Também montadas a partir da documentação do Google (`videos.list`, `channels.list`,
`reports.query`), com ids fictícios; a conferência em sandbox é a tarefa 7 da spec 10.

- `insights-video.json`: `videos?part=statistics` com os três contadores, com curtidas e
  comentários ocultos (campos ausentes) e com o vídeo sumido (`items` vazio).
- `insights-channel.json`: `channels?part=statistics` (inscritos visíveis e ocultos) e o relatório
  diário `reports?metrics=views&dimensions=day` (completo e com dias ainda não processados).
- `insights-errors.json`: um corpo de erro por `error.errors[].reason` das chamadas de métricas.

## Histórico (spec 15, tarefa 3)

`history.json`: `channels?part=contentDetails` (playlist de envios), duas páginas de `playlistItems`,
os lotes de `videos?part=snippet,statistics,status` e o relatório diário
`reports?metrics=views,subscribersGained,subscribersLost&dimensions=day`. Montados a partir da
documentação do Google (22/12/2026) com ids fictícios; conferidos no roteiro
`docs/testes/historico-sandbox.md` (tarefa 7).
