#!/bin/bash
# Prepara una VM Debian 12 para ARCA: Python, Caddy (HTTPS automático), servicio y respaldos.
# Uso (en la VM, como root):  sudo bash setup-vm.sh arca.tudominio.com [archivo-de-credenciales]
# Las credenciales se guardan en /etc/arca/arca.env (permisos 600).
set -euo pipefail

DOMAIN="${1:?Indica el dominio, por ejemplo: sudo bash setup-vm.sh arca.tudominio.com}"
HERE="$(cd "$(dirname "$0")" && pwd)"

apt-get update
apt-get install -y python3 sqlite3 debian-keyring debian-archive-keyring apt-transport-https curl gnupg

# Caddy desde su repositorio oficial: emite y renueva el certificado HTTPS solo.
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi

id arca >/dev/null 2>&1 || useradd --system --home /var/lib/arca --shell /usr/sbin/nologin arca
install -d -o arca -g arca -m 750 /var/lib/arca /var/lib/arca/backups
install -d -m 755 /opt/arca
install -d -m 700 /etc/arca

# Credenciales: archivo subido por deploy.ps1 (se pidieron en la PC). Si no llega y aún no
# existen, se piden aquí de forma interactiva (requiere una terminal SSH real).
ENV_UPLOAD="${2:-}"
if [ -n "$ENV_UPLOAD" ] && [ -f "$ENV_UPLOAD" ]; then
  install -m 600 -o root -g root "$ENV_UPLOAD" /etc/arca/arca.env
  rm -f "$ENV_UPLOAD"
elif [ ! -f /etc/arca/arca.env ]; then
  read -rp "Usuario para entrar a ARCA [arca]: " ARCA_USER
  ARCA_USER="${ARCA_USER:-arca}"
  while true; do
    read -rsp "Contraseña (mínimo 12 caracteres): " P1; echo
    read -rsp "Repite la contraseña: " P2; echo
    [ "$P1" = "$P2" ] && [ "${#P1}" -ge 12 ] && break
    echo "No coinciden o es muy corta; intenta de nuevo."
  done
  umask 077
  cat > /etc/arca/arca.env <<ENV
ARCA_USER=$ARCA_USER
ARCA_PASSWORD='$P1'
HOST=127.0.0.1
PORT=8000
UPA_DB_PATH=/var/lib/arca/upa_budgets.db
ENV
fi

install -m 644 "$HERE/arca.service" /etc/systemd/system/arca.service
install -m 755 "$HERE/backup.sh" /usr/local/bin/arca-backup
echo "15 3 * * * arca /usr/local/bin/arca-backup" > /etc/cron.d/arca-backup

cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
	encode zstd gzip
	reverse_proxy 127.0.0.1:8000
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options nosniff
		Referrer-Policy same-origin
	}
}
CADDY

systemctl daemon-reload
systemctl enable arca caddy
systemctl restart caddy
# ARCA se arranca desde deploy.ps1, después de subir (si se pidió) la base de datos existente.
echo "Listo. Cuando el DNS de $DOMAIN apunte a esta VM, abre https://$DOMAIN"
