#!/bin/bash
# Publicación automática de ARCA: instala en la VM la versión más reciente publicada en GitHub.
#
# GitHub Actions (.github/workflows/publicar.yml) compila y prueba cada cambio en main y lo publica
# como release con el paquete arca.tar.gz. Un temporizador de systemd ejecuta este script cada pocos
# minutos (como root):
#   1. Consulta la release marcada como "Latest" del repositorio indicado en el metadato de la VM
#      "arca-github-repo" (por ejemplo usuario/arca). Sin ese metadato no hace nada.
#   2. Si es distinta de la instalada: la descarga, verifica su huella SHA-256, respalda la base de
#      datos y reemplaza server/, dist/ y deploy/ en /opt/arca.
#   3. Reinicia ARCA y comprueba que responda; si no responde, regresa a la versión anterior.
# Nunca toca los datos (/var/lib/arca) ni la configuración (/etc/arca). Los cambios de sistema
# (servicios, Caddy, cron) siguen instalándose con deploy.ps1, nunca desde aquí.
set -euo pipefail

MD=http://metadata.google.internal/computeMetadata/v1
REPO=$(curl -fs -H 'Metadata-Flavor: Google' "$MD/instance/attributes/arca-github-repo" 2>/dev/null || true)
[ -n "$REPO" ] || exit 0

STATE=/var/lib/arca-update
APP=/opt/arca
PREV=/opt/arca.anterior
PORT=$(sed -n 's/^PORT=//p' /etc/arca/arca.env 2>/dev/null | tail -1)
PORT=${PORT:-8000}
log() { logger -t arca-update "$*"; echo "$*"; }

mkdir -p "$STATE"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Consulta con ETag: si nada cambió, GitHub responde 304 y no se descarga nada.
HEADERS=(-H 'Accept: application/vnd.github+json' -H 'User-Agent: arca-update')
if [ -s "$STATE/etag" ]; then HEADERS+=(-H "If-None-Match: $(cat "$STATE/etag")"); fi
CODE=$(curl -sS -o "$WORK/latest.json" -D "$WORK/headers" -w '%{http_code}' "${HEADERS[@]}" \
  "https://api.github.com/repos/$REPO/releases/latest") || { log "ERROR: no se pudo consultar GitHub"; exit 1; }
case "$CODE" in
  304) exit 0 ;;
  200) ;;
  404) exit 0 ;; # todavía no hay ninguna versión publicada
  *) log "ERROR: GitHub respondió HTTP $CODE"; exit 1 ;;
esac
NEW_ETAG=$(sed -n 's/^[Ee][Tt][Aa][Gg]: *//p' "$WORK/headers" | tr -d '\r' | tail -1)

if ! read -r TAG URL SUMURL < <(python3 - "$WORK/latest.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
assets = {a["name"]: a["browser_download_url"] for a in data.get("assets", [])}
print(data.get("tag_name") or "-", assets.get("arca.tar.gz", "-"), assets.get("arca.tar.gz.sha256", "-"))
PY
); then
  log "ERROR: respuesta inesperada de GitHub"
  exit 1
fi

remember_etag() { if [ -n "$NEW_ETAG" ]; then printf '%s\n' "$NEW_ETAG" > "$STATE/etag"; fi; }
fail() { log "ERROR: $1"; printf '%s\n' "$TAG" > "$STATE/fallida"; remember_etag; exit 1; }

CURRENT=$(cat "$STATE/instalada" 2>/dev/null || true)
FAILED=$(cat "$STATE/fallida" 2>/dev/null || true)
if [ "$TAG" = "-" ] || [ "$TAG" = "$CURRENT" ] || [ "$TAG" = "$FAILED" ]; then
  remember_etag
  exit 0
fi
[ "$URL" != "-" ] && [ "$SUMURL" != "-" ] || fail "la versión $TAG no trae arca.tar.gz y arca.tar.gz.sha256"

log "Instalando la versión $TAG..."
curl -fsSL -o "$WORK/arca.tar.gz" "$URL" || { log "ERROR: no se pudo descargar $TAG"; exit 1; }
curl -fsSL -o "$WORK/arca.tar.gz.sha256" "$SUMURL" || { log "ERROR: no se pudo descargar la huella de $TAG"; exit 1; }
EXPECTED=$(cut -d' ' -f1 < "$WORK/arca.tar.gz.sha256" | tr -d '\r\n')
ACTUAL=$(sha256sum "$WORK/arca.tar.gz" | cut -d' ' -f1)
[ "$EXPECTED" = "$ACTUAL" ] || fail "la huella SHA-256 de $TAG no coincide; no se instala"

mkdir "$WORK/nueva"
tar --no-same-owner -xzf "$WORK/arca.tar.gz" -C "$WORK/nueva" || fail "no se pudo abrir el paquete de $TAG"
[ -f "$WORK/nueva/dist/index.html" ] && [ -f "$WORK/nueva/server/app.py" ] || fail "el paquete de $TAG está incompleto"
python3 -c 'import ast, sys; [ast.parse(open(f, encoding="utf-8").read(), f) for f in sys.argv[1:]]' \
  "$WORK"/nueva/server/*.py || fail "el código de $TAG tiene errores de sintaxis"

# Respaldo de la base antes de cambiar de versión (con el mismo usuario que el respaldo diario).
setpriv --reuid=arca --regid=arca --init-groups /usr/local/bin/arca-backup >/dev/null 2>&1 \
  || log "AVISO: no se pudo respaldar la base antes de actualizar; se continúa"

rm -rf "$PREV"
mkdir -p "$PREV"
for d in server dist deploy; do
  if [ -e "$APP/$d" ]; then mv "$APP/$d" "$PREV/$d"; fi
  if [ -e "$WORK/nueva/$d" ]; then mv "$WORK/nueva/$d" "$APP/$d"; fi
done
systemctl restart arca

for _ in $(seq 1 20); do
  sleep 1
  STATUS=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)
  if [ "$STATUS" = "200" ] || [ "$STATUS" = "401" ]; then
    printf '%s\n' "$TAG" > "$STATE/instalada"
    rm -f "$STATE/fallida"
    remember_etag
    log "Listo: ARCA $TAG instalada"
    exit 0
  fi
done

for d in server dist deploy; do
  rm -rf "${APP:?}/$d"
  if [ -e "$PREV/$d" ]; then mv "$PREV/$d" "$APP/$d"; fi
done
systemctl restart arca
fail "ARCA $TAG no respondió después de reiniciar; se regresó a la versión anterior"
