#!/usr/bin/env bash
# Alerta de disco (FND-14.4): rodar no cron da VPS a cada 5 min. Só avisa o Uptime Kuma (push) quando o
# disco está abaixo do limite; sem push o monitor cai e dispara o alerta.
#   */5 * * * * KUMA_DISK_PUSH_URL=https://status.../api/push/TOKEN /opt/crmsociais/infra/scripts/disk-check.sh
set -euo pipefail
: "${KUMA_DISK_PUSH_URL:?defina KUMA_DISK_PUSH_URL}"
MAX="${DISK_MAX_PCT:-80}"
PATH_CHECK="${DISK_PATH:-/}"
USED="$(df --output=pcent "$PATH_CHECK" | tail -1 | tr -dc '0-9')"
if [ "$USED" -lt "$MAX" ]; then
  curl -fsS -m 10 -G "$KUMA_DISK_PUSH_URL" --data-urlencode "status=up" \
    --data-urlencode "msg=disco em ${USED}%" --data-urlencode "ping=$USED" >/dev/null
else
  echo "disco em ${USED}% (limite ${MAX}%): sem push, o Kuma alerta" >&2
  exit 1
fi
