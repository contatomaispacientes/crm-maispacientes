#!/usr/bin/env bash
# Teste de restauração (FND-14.3): restaura o backup mais recente (ou o arquivo informado, dentro do
# contêiner backup) num Postgres descartável e compara a contagem de linhas de cada tabela com o banco
# em uso. Rodar logo depois de um backup; linhas criadas depois dele aparecem como diferença.
#   infra/scripts/restore-test.sh [/backups/crmsociais-AAAAMMDD-HHMMSS.dump]
set -euo pipefail
cd "$(dirname "$0")/.."
COMPOSE="docker compose"
NAME="crm-restore-test-$$"

DUMP="${1:-$($COMPOSE exec -T backup sh -c 'ls -1t /backups/crmsociais-*.dump | head -1')}"
[ -n "$DUMP" ] || { echo "nenhum backup encontrado em /backups" >&2; exit 1; }
echo "[restore-test] arquivo: $DUMP"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" -e POSTGRES_PASSWORD=restore-test postgres:17-alpine >/dev/null
for _ in $(seq 1 30); do
  docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break
  sleep 1
done
sleep 2 # o entrypoint reinicia o servidor uma vez após o init

$COMPOSE exec -T backup cat "$DUMP" \
  | docker exec -i "$NAME" pg_restore -U postgres -d postgres --no-owner --no-privileges --exit-on-error

src() { $COMPOSE exec -T postgres sh -c 'psql -U postgres -d "$POSTGRES_DB" -Atc "$0"' "$1"; }
dst() { docker exec "$NAME" psql -U postgres -d postgres -Atc "$1"; }

fail=0
for table in $(src "select tablename from pg_tables where schemaname='public' order by 1"); do
  a="$(src "select count(*) from \"$table\"")"
  b="$(dst "select count(*) from \"$table\"")"
  if [ "$a" = "$b" ]; then printf '  ok   %-24s %s\n' "$table" "$a"
  else printf '  DIFF %-24s banco=%s restaurado=%s\n' "$table" "$a" "$b"; fail=1; fi
done

[ "$fail" = 0 ] && echo "[restore-test] OK: contagens iguais" || { echo "[restore-test] FALHOU" >&2; exit 1; }
