#!/bin/bash
# Instala o actualiza en la VM las piezas de sistema de ARCA: el servicio, el respaldo diario y la
# publicación automática desde GitHub. Lo ejecutan setup-vm.sh (primera vez) y deploy.ps1 (en cada
# publicación manual). Se puede repetir sin problema. Uso (en la VM): sudo bash install-helpers.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

install -m 644 "$HERE/arca.service" /etc/systemd/system/arca.service
install -m 644 "$HERE/arca-update.service" /etc/systemd/system/arca-update.service
install -m 644 "$HERE/arca-update.timer" /etc/systemd/system/arca-update.timer
install -m 755 "$HERE/backup.sh" /usr/local/bin/arca-backup
install -m 755 "$HERE/update.sh" /usr/local/bin/arca-update
echo "15 3 * * * arca /usr/local/bin/arca-backup" > /etc/cron.d/arca-backup

systemctl daemon-reload
systemctl enable arca >/dev/null 2>&1
systemctl enable --now arca-update.timer >/dev/null 2>&1
