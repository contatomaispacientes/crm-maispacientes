#!/bin/sh
# pg_dump -Fc do banco completo (como superusuário: as tabelas têm FORCE RLS e o dump precisa ver tudo),
# valida o arquivo, guarda no volume /backups e envia ao R2 se configurado. Retenção: BACKUP_RETENTION_DAYS.
set -eu
[ -f /etc/backup.env ] && . /etc/backup.env

DAYS="${BACKUP_RETENTION_DAYS:-30}"
DIR="${BACKUP_DIR:-/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
NAME="crmsociais-$STAMP.dump"
FILE="$DIR/$NAME"
REMOTE=""
[ -n "${R2_BUCKET_BACKUPS:-}" ] && [ -n "${R2_ENDPOINT:-}" ] && REMOTE=1

push() { # push up|down mensagem
  [ -n "${KUMA_BACKUP_PUSH_URL:-}" ] && curl -fsS -m 10 -G "$KUMA_BACKUP_PUSH_URL" \
    --data-urlencode "status=$1" --data-urlencode "msg=$2" >/dev/null 2>&1 || true
}
fail() { echo "[backup] ERRO: $1" >&2; rm -f "$FILE.partial"; push down "$1"; exit 1; }

mkdir -p "$DIR"
pg_dump -Fc > "$FILE.partial" || fail "pg_dump falhou"
[ -s "$FILE.partial" ] || fail "dump vazio"
pg_restore --list "$FILE.partial" > /dev/null || fail "dump ilegível"
mv "$FILE.partial" "$FILE"
SIZE="$(wc -c < "$FILE")"
echo "[backup] $NAME ($SIZE bytes)"

if [ -n "$REMOTE" ]; then
  export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
    RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" \
    RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
    RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
    RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
  rclone copyto "$FILE" "r2:$R2_BUCKET_BACKUPS/postgres/$NAME" || fail "envio ao R2 falhou"
  rclone delete "r2:$R2_BUCKET_BACKUPS/postgres/" --min-age "${DAYS}d" || fail "retenção no R2 falhou"
  LOCAL_DAYS=7 # com cópia remota, o volume guarda só a última semana
else
  echo "[backup] R2 não configurado: cópia só no volume local"
  LOCAL_DAYS="$DAYS"
fi
find "$DIR" -name 'crmsociais-*.dump' -mtime +"$LOCAL_DAYS" -delete

push up "OK $NAME"
