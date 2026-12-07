#!/bin/sh
# Cria o bucket de mídia no RustFS (dev e testes, ADR-013; produção provisória, ADR-016). Idempotente.
# Política: leitura pública só por chave (s3:GetObject), sem listagem (FND-09.6).
set -eu

ENDPOINT="http://rustfs:9000"
s3() { aws --endpoint-url "$ENDPOINT" "$@"; }

if s3 s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  echo "bucket $BUCKET já existe"
else
  s3 s3api create-bucket --bucket "$BUCKET"
  echo "bucket $BUCKET criado"
fi

s3 s3api put-bucket-policy --bucket "$BUCKET" --policy "{
  \"Version\": \"2012-10-17\",
  \"Statement\": [{
    \"Effect\": \"Allow\",
    \"Principal\": {\"AWS\": [\"*\"]},
    \"Action\": [\"s3:GetObject\"],
    \"Resource\": [\"arn:aws:s3:::$BUCKET/*\"]
  }]
}"

s3 s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "{
  \"CORSRules\": [{
    \"AllowedOrigins\": [\"$APP_URL\"],
    \"AllowedMethods\": [\"PUT\", \"GET\", \"HEAD\"],
    \"AllowedHeaders\": [\"*\"],
    \"MaxAgeSeconds\": 3000
  }]
}"

echo "bucket $BUCKET pronto (leitura por chave, CORS para $APP_URL)"
