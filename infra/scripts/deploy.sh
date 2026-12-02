#!/usr/bin/env bash
# Deploy na VPS (FND-14.2): chamado pelo deploy.yml por SSH, também serve para rollback manual.
#   infra/scripts/deploy.sh <versão>     # versão = tag da imagem (sha do commit)
# pull -> migrations (crm_owner) -> up -> espera a api ficar saudável. Se não ficar, volta para a versão
# anterior (guardada em infra/.current-version). Migrations só andam para a frente: a versão anterior
# precisa continuar funcionando com o schema novo (mudanças aditivas; ver docs/deploy.md).
set -euo pipefail
cd "$(dirname "$0")/.."
NEW="${1:?uso: deploy.sh <versão>}"
PREV="$(cat .current-version 2>/dev/null || true)"
TIMEOUT="${HEALTH_TIMEOUT:-120}"

wait_healthy() {
  local id status end=$((SECONDS + TIMEOUT))
  while [ "$SECONDS" -lt "$end" ]; do
    id="$(docker compose ps -q api)"
    status="$([ -n "$id" ] && docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" || echo none)"
    [ "$status" = healthy ] && return 0
    sleep 3
  done
  return 1
}

echo "[deploy] versão $NEW (anterior: ${PREV:-nenhuma})"
export APP_VERSION="$NEW"
if [ "${SKIP_PULL:-}" != 1 ]; then # SKIP_PULL=1 só para testar com imagens locais
  docker compose pull --ignore-buildable
  docker compose --profile tools pull migrate
fi
docker compose run --rm migrate
docker compose up -d --build --remove-orphans

if wait_healthy; then
  echo "$NEW" > .current-version
  echo "[deploy] OK: api saudável em $NEW"
  exit 0
fi

echo "[deploy] api não ficou saudável em ${TIMEOUT}s" >&2
docker compose logs --tail 40 api >&2 || true
if [ -n "$PREV" ] && [ "$PREV" != "$NEW" ]; then
  echo "[deploy] rollback para $PREV" >&2
  export APP_VERSION="$PREV"
  docker compose up -d --remove-orphans
  wait_healthy && echo "[deploy] rollback concluído" >&2 || echo "[deploy] rollback também não ficou saudável" >&2
fi
exit 1
