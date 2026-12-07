# ADR-006 — Mídia no Cloudflare R2 com upload direto; MinIO em dev

**Status:** Aceito · 30/11/2026 · O storage de dev/testes foi alterado pelo ADR-013 (RustFS no lugar do MinIO) · Produção provisoriamente em RustFS na VPS até o gatilho do ADR-016

## Contexto
Vídeos de Reels, TikTok e Shorts são grandes, e a VPS tem disco e banda limitados. O Instagram exige URL pública da mídia. Miniaturas linkadas no CDN das redes quebram (403 observado no original).

## Decisão
- Storage com API S3: **Cloudflare R2** em produção, **MinIO** no Compose de dev (mesmo código).
- Upload direto do navegador por **URL pré-assinada** (PUT, 15 min), com chave gerada no servidor, MIME de lista permitida e tamanho máximo.
- O asset só fica `READY` depois de um HEAD que confere tamanho e tipo.
- Thumbnails e mídias vindas das redes são sempre copiadas para o nosso storage.

## Consequências
- Configurar o CORS do bucket para a origem do app.
- Limpeza diária de assets `PENDING` com mais de 24 h.
