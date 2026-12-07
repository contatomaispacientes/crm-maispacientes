# ADR-016 — RustFS na VPS como storage de mídia provisório em produção

**Status:** Aceito · 07/12/2026 · Altera o ADR-006 (só a produção, e por tempo limitado). Dev e testes seguem o ADR-013.

## Contexto
O ADR-006 põe a mídia de produção no Cloudflare R2. No primeiro deploy (tarefa 24 da spec 00), a conta Cloudflare ainda não existe, e o domínio público do bucket exige que o DNS do domínio esteja no Cloudflare. Hoje o DNS está na Hostinger e atende também o e-mail e o Financeiro. A decisão é adiar o Cloudflare sem travar o M1.

O código já é neutro: o `S3StorageAdapter` fala só S3, e o banco guarda apenas a `storage_key` (`locations/{location_id}/assets/{id}`), nunca a URL completa. O RustFS já roda em dev e nos testes (ADR-013).

## Decisão
- **RustFS** (mesma imagem fixada do ADR-013) como serviço `rustfs` no `infra/docker-compose.yml` de produção, com volume nomeado próprio. O serviço não publica porta e entra na rede `edge` com o alias `crm-media`. O console web fica desligado.
- O Caddy de borda serve `media.<dominio>` → `crm-media:9000`, com o registro A no DNS da Hostinger. Esse site não herda o limite de 1 MB do app; o tamanho máximo continua garantido pela URL pré-assinada.
- **Uma variável só para o endpoint.** `S3_ENDPOINT=https://media.<dominio>`. A URL pré-assinada assina o host, então o navegador e a api usam o mesmo endereço público, e a api chega ao RustFS dando a volta pelo Caddy. Para isso não depender de hairpin NAT, o Caddy de borda tem o domínio de mídia como alias na rede `edge`, e o `worker` (que apaga objetos) também entra nessa rede. Não muda nenhuma linha de código.
- `MEDIA_PUBLIC_URL=https://media.<dominio>/<bucket>` (path-style, já usado pelo adapter).
- O bucket de mídia é criado com política de leitura pública, como no R2 (o Instagram exige URL pública; as chaves são UUIDs). A criação usa um serviço de inicialização com `amazon/aws-cli`, como no dev.
- **CORS para `APP_URL`** (`PUT`, `GET`, `HEAD`; cabeçalhos `content-type` e `content-length`). Fica no RustFS se ele aceitar CORS por bucket; senão, no site `media.` do Caddy. A tarefa de implementação confere qual dos dois responde e garante que os cabeçalhos não saiam duplicados.
- Credenciais do RustFS próprias de produção (`openssl rand -hex 24`), no `infra/.env` e no `app.env`, nunca as de dev.
- O backup do Postgres segue sem R2: 30 dias no volume local + snapshot semanal da Hostinger (já previsto no `deploy.md`).

## Consequências
- **Disco compartilhado com o Postgres e com o Financeiro.** Vídeos enchem o disco rápido: de 1 a 3 GB por cliente por mês com vídeo. O monitor de disco do Kuma (alerta a 80%) passa a ser crítico: disco cheio derruba o banco e o Financeiro.
- **A mídia não tem backup próprio**, só o snapshot semanal da VPS. Perda máxima aceita: uma semana de uploads.
- A banda de saída sai da VPS. Isso pesa pouco, porque as redes baixam a mídia uma vez na publicação e servem a cópia delas.
- A mídia e o banco caem juntos se a VPS cair.

## Quando voltar ao R2 (o que vier primeiro)
- 5 sub-contas ativas publicando vídeo, ou
- disco da VPS acima de 50%, ou
- início da spec 04 (coleta de métricas copia thumbnails das redes para o storage e aumenta o volume).

**Migração:** criar o bucket e o token no R2 (ADR-006), `rclone sync` do RustFS para o R2, trocar `S3_*` e `MEDIA_PUBLIC_URL` no `app.env`, reiniciar api e worker, conferir uma mídia antiga e um upload novo, e então remover o serviço `rustfs`. Nada muda no banco. Posts já publicados não são afetados, porque as redes guardam a própria cópia. Este ADR passa a `Substituído` nesse momento.
