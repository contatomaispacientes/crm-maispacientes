# ADR-021 — Medir largura, altura e duração da mídia sem ffprobe

**Status:** Aceito · 09/12/2026 · Spec 02 (aprovado pelo usuário)

## Contexto
As regras das redes (AGE-02) dependem da proporção e da duração da mídia. `assets.width`, `height` e `duration_ms` existem desde a spec 00, mas ninguém os preenche. Confiar em medidas enviadas pelo navegador deixa a validação nas mãos do cliente. O ffprobe resolveria, mas traz um binário grande à imagem e analisa arquivos enviados por terceiros.

## Decisão
Um job `asset-probe` lê só cabeçalhos por leituras parciais do storage: JPEG (`SOFn`), PNG (`IHDR`), WebP (`VP8`/`VP8L`/`VP8X`) e as caixas MP4/MOV (`moov` → `mvhd` e `tkhd` da faixa de vídeo, com rotação). Código próprio, sem dependência nova. Formato não reconhecido deixa as medidas nulas e a regra correspondente é pulada; a recusa da rede, se vier, vira `MEDIA_REJECTED`.

## Consequências
- Sem dependência nova e sem decodificar o arquivo inteiro.
- O `StorageAdapter` ganha `readRange`.
- Não detecta codec nem taxa de quadros; se uma rede passar a exigir isso, reabrir com ffprobe num contêiner separado.
