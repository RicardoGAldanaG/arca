#!/bin/sh
# Respaldo diario y consistente de la base SQLite de ARCA.
#  - Guarda 30 días de copias en el disco de la VM (/var/lib/arca/backups).
#  - Si la VM tiene el metadato "arca-backup-bucket", sube además una copia comprimida a ese
#    bucket de Cloud Storage, fuera del servidor. Usa la cuenta de servicio de la VM, que solo
#    puede crear archivos nuevos en el bucket (no puede borrar ni sobrescribir respaldos).
set -eu
DB=/var/lib/arca/upa_budgets.db
DEST=/var/lib/arca/backups
STAMP=$(date -u +%Y%m%d-%H%M%S)
FILE="$DEST/upa_budgets-$STAMP.db"

mkdir -p "$DEST"
sqlite3 "$DB" ".backup '$FILE'"
if [ "$(sqlite3 "$FILE" 'PRAGMA integrity_check;')" != "ok" ]; then
  logger -t arca-backup "ERROR: el respaldo $FILE no paso la verificacion de integridad"
  exit 1
fi
find "$DEST" -name 'upa_budgets-*.db*' -mtime +30 -delete

MD=http://metadata.google.internal/computeMetadata/v1
BUCKET=$(curl -fs -H 'Metadata-Flavor: Google' "$MD/instance/attributes/arca-backup-bucket" 2>/dev/null || true)
if [ -z "$BUCKET" ]; then
  logger -t arca-backup "Respaldo local listo: $FILE (sin bucket configurado)"
  exit 0
fi

gzip -c "$FILE" > "$FILE.gz"
TOKEN=$(curl -fs -H 'Metadata-Flavor: Google' "$MD/instance/service-accounts/default/token" \
  | python3 -c 'import json, sys; print(json.load(sys.stdin)["access_token"])')
NAME="diarios/upa_budgets-$STAMP.db.gz"
# ifGenerationMatch=0: solo crea el archivo si no existe; nunca reemplaza un respaldo anterior.
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST --data-binary @"$FILE.gz" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/gzip' \
  "https://storage.googleapis.com/upload/storage/v1/b/$BUCKET/o?uploadType=media&ifGenerationMatch=0&name=diarios%2Fupa_budgets-$STAMP.db.gz")
rm -f "$FILE.gz"

if [ "$CODE" = "200" ]; then
  logger -t arca-backup "Respaldo subido a gs://$BUCKET/$NAME"
else
  logger -t arca-backup "ERROR: no se pudo subir el respaldo a gs://$BUCKET (HTTP $CODE)"
  exit 1
fi
