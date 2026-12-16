#!/bin/sh
# Respaldo diario y consistente de la base SQLite de ARCA; conserva 30 días.
set -eu
DB=/var/lib/arca/upa_budgets.db
DEST=/var/lib/arca/backups
mkdir -p "$DEST"
sqlite3 "$DB" ".backup '$DEST/upa_budgets-$(date +%F).db'"
find "$DEST" -name 'upa_budgets-*.db' -mtime +30 -delete
