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
