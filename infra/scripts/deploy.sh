#!/usr/bin/env bash
# Deploy na VPS (FND-14.2): chamado pelo deploy.yml por SSH, também serve para rollback manual.
#   infra/scripts/deploy.sh <versão>     # versão = tag da imagem (sha do commit)
# pull -> migrations (crm_owner) -> up -> espera api, worker e scheduler saudáveis (healthcheck do Compose).
# Se algum não ficar, volta para a versão anterior (guardada em infra/.current-version). Migrations só
# andam para a frente: a versão anterior precisa continuar funcionando com o schema novo (mudanças
# aditivas; ver docs/deploy.md).
set -euo pipefail
cd "$(dirname "$0")/.."
NEW="${1:?uso: deploy.sh <versão>}"
PREV="$(cat .current-version 2>/dev/null || true)"
TIMEOUT="${HEALTH_TIMEOUT:-120}"

SERVICES=(api worker scheduler)

# Imagens do crmsociais de versões antigas (tag = sha do commit) não são "dangling", então o
# `image prune` semanal não as tira e o disco da VPS enche com deploys seguidos. Mantém só a versão
# nova e a anterior (a do rollback). Não falha o deploy se a limpeza falhar.
prune_old_images() {
  local keep_new="$1" keep_prev="$2" ref tag
  docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '/crmsociais-[a-z]+:' | while read -r ref; do
    tag="${ref##*:}"
    case "$tag" in
      "$keep_new" | "$keep_prev") continue ;;
    esac
    docker image rm "$ref" >/dev/null 2>&1 || true
  done
  docker image prune -f >/dev/null 2>&1 || true
}

# Antes de baixar: sem espaço, o pull falha no meio (14/12/2026). Tira o que não é nova nem atual.
prune_old_images "$NEW" "$PREV"

wait_healthy() {
  local svc id status end=$((SECONDS + TIMEOUT))
  for svc in "${SERVICES[@]}"; do
    while :; do
      id="$(docker compose ps -q "$svc")"
      status="$([ -n "$id" ] && docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" || echo none)"
      [ "$status" = healthy ] && break
      if [ "$SECONDS" -ge "$end" ]; then
        echo "[deploy] $svc: $status" >&2
        return 1
      fi
      sleep 3
    done
  done
  return 0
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
  echo "[deploy] OK: api, worker e scheduler saudáveis em $NEW"
  exit 0
fi

echo "[deploy] serviços não ficaram saudáveis em ${TIMEOUT}s" >&2
docker compose logs --tail 40 "${SERVICES[@]}" >&2 || true
if [ -n "$PREV" ] && [ "$PREV" != "$NEW" ]; then
  echo "[deploy] rollback para $PREV" >&2
  export APP_VERSION="$PREV"
  docker compose up -d --remove-orphans
  wait_healthy && echo "[deploy] rollback concluído" >&2 || echo "[deploy] rollback também não ficou saudável" >&2
fi
exit 1
