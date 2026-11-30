# ADR-013 — RustFS no lugar do MinIO como storage S3 de desenvolvimento e testes

**Status:** Aceito · 30/11/2026 · Altera o ADR-006 (só a parte de dev/testes; produção continua no Cloudflare R2)

## Contexto
O ADR-006 previa o MinIO no Compose de dev e nos testes de integração da mídia. Na tarefa 4 da spec 00, as imagens `minio/minio` e `minio/mc` não existem mais no Docker Hub (HTTP 404): a MinIO deixou de distribuir imagens da edição comunitária. Uma imagem antiga de outro registro ficaria congelada, sem correções.

## Decisão
- **RustFS** (`rustfs/rustfs`, versão fixada, Apache 2.0) como storage S3 em dev (`infra/docker-compose.dev.yml`) e nos testes de integração (Testcontainers). Compatível com a API S3 que usamos: PUT por URL pré-assinada, HEAD, DELETE, política de bucket para leitura pública.
- Criação do bucket e da política de leitura por **`amazon/aws-cli`** (imagem oficial), num serviço de inicialização do Compose. Nada específico do RustFS no código: o `S3StorageAdapter` fala só S3.
- Escuta só em `127.0.0.1` no host, com credenciais de desenvolvimento.

## Consequências
- O mesmo código S3 roda contra RustFS (dev/testes) e R2 (produção); diferenças de comportamento entre os dois aparecem nos testes da tarefa 14 e viram nota neste ADR.
- O container roda como usuário não root (UID 10001): usar volume nomeado (sem bind mount do host).
