#!/bin/bash
# Копия базы ZSklad на другой диск, хранит 30 последних. Запускается cron'ом раз в сутки:
#   sudo crontab -e  →  40 3 * * * /opt/zsklad/server/deploy/backup.sh /mnt/backup
set -euo pipefail
umask 077
DEST="${1:?Укажите папку для копий, например /mnt/backup}"
SRC="${PB_DATA:-/opt/zsklad/server/pb_data}"
mkdir -p "$DEST"
STAMP=$(date +%Y-%m-%d_%H%M)
# sqlite3 .backup делает целую копию даже во время работы сервера
sqlite3 "$SRC/data.db" ".backup '$DEST/zsklad_$STAMP.db'"
[ "$(sqlite3 "$DEST/zsklad_$STAMP.db" 'PRAGMA integrity_check')" = ok ] || { echo "Копия повреждена"; exit 1; }
gzip -f "$DEST/zsklad_$STAMP.db"
ls -1t "$DEST"/zsklad_*.db.gz | tail -n +31 | xargs -r rm -f
echo "Копия: $DEST/zsklad_$STAMP.db.gz"
