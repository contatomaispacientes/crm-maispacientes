#!/bin/sh
# O crond do busybox não repassa o ambiente aos jobs: guarda as variáveis num arquivo lido pelo backup.sh.
set -eu
umask 077
export -p | grep -E 'PG(HOST|USER|PASSWORD|DATABASE)=|BACKUP_|R2_|KUMA_|TZ=' > /etc/backup.env || true
echo "30 3 * * * /usr/local/bin/backup.sh" > /etc/crontabs/root
echo "[backup] agendado: todo dia 03:30 ($(date +%Z))"
exec crond -f -l 8
