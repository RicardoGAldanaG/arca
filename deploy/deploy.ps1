<#
.SYNOPSIS
  Publica ARCA en la VM de Google Cloud (compila, empaqueta, sube y reinicia).

.NOTES
  Si Windows bloquea los scripts, ejecútalo así (solo para esta ejecución, sin cambiar la configuración):
    powershell -ExecutionPolicy Bypass -File .\deploy\deploy.ps1 ...
  Usa gcloud.cmd en lugar de gcloud.ps1 por la misma razón.

.EXAMPLE
  # Primera vez: instala Python, Caddy, servicio y respaldos, y pide la contraseña de acceso.
  .\deploy\deploy.ps1 -Setup -Domain arca.tudominio.com

.EXAMPLE
  # Primera vez, llevando también tus presupuestos actuales (data\upa_budgets.db).
  .\deploy\deploy.ps1 -Setup -Domain arca.tudominio.com -UploadDb

.EXAMPLE
  # Publicación manual (los datos del servidor no se tocan). Lo normal es publicar con git push:
  # el servidor instala solo cada versión que pasa las pruebas en GitHub (ver deploy/README.md).
  # Úsalo para cambios de sistema (servicios, respaldos) o si GitHub no está disponible.
  .\deploy\deploy.ps1
#>
param(
  [string]$Instance = "arca",
  [string]$Zone = "us-central1-a",
  [switch]$Setup,
  [string]$Domain,
  [switch]$UploadDb
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if ($Setup -and -not $Domain) { throw "Con -Setup indica -Domain, por ejemplo: -Domain arca.tudominio.com" }

function ConvertTo-PlainText([Security.SecureString]$Secure) {
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

# Credenciales de acceso: se piden aquí (en esta PC) porque la terminal no reenvía el teclado por SSH.
$envFile = $null
if ($Setup) {
  $user = Read-Host "Usuario para entrar a ARCA [arca]"
  if (-not $user) { $user = "arca" }
  if ($user -notmatch '^[A-Za-z0-9._-]+$') { throw "El usuario solo puede tener letras, números, punto, guion y guion bajo." }
  while ($true) {
    $p1 = ConvertTo-PlainText (Read-Host "Contraseña (mínimo 12 caracteres; no se muestra)" -AsSecureString)
    $p2 = ConvertTo-PlainText (Read-Host "Repite la contraseña" -AsSecureString)
    if ($p1 -ne $p2) { Write-Host "No coinciden; intenta de nuevo." -ForegroundColor Yellow; continue }
    if ($p1.Length -lt 12) { Write-Host "Es muy corta; usa al menos 12 caracteres." -ForegroundColor Yellow; continue }
    if ($p1 -match "['`"\\\s]") { Write-Host "No uses comillas, barra invertida ni espacios." -ForegroundColor Yellow; continue }
    break
  }
  $envFile = Join-Path $env:TEMP "arca.env.upload"
  $content = "ARCA_USER=$user`nARCA_PASSWORD='$p1'`nHOST=127.0.0.1`nPORT=8000`nUPA_DB_PATH=/var/lib/arca/upa_budgets.db`n"
  [IO.File]::WriteAllText($envFile, $content, (New-Object Text.UTF8Encoding $false))
  Remove-Variable p1, p2, content
}

Write-Host "1/4 Compilando la interfaz..." -ForegroundColor Cyan
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue) -and (Test-Path "$env:ProgramFiles\nodejs\npm.cmd")) {
  $env:PATH = "$env:ProgramFiles\nodejs;" + $env:PATH
}
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "La compilación falló." }

Write-Host "2/4 Empaquetando..." -ForegroundColor Cyan
$archive = Join-Path $env:TEMP "arca-release.tgz"
if (Test-Path $archive) { Remove-Item $archive -Force }
tar.exe -czf $archive --exclude=__pycache__ --exclude="test_*.py" --exclude="_testdb.py" server dist deploy
if ($LASTEXITCODE -ne 0) { throw "No se pudo crear el paquete." }

# pscp (Windows) no expande "~": las rutas remotas son relativas al directorio personal.
Write-Host "3/4 Subiendo a $Instance ($Zone)..." -ForegroundColor Cyan
gcloud.cmd compute scp $archive "${Instance}:arca-release.tgz" --zone $Zone
if ($LASTEXITCODE -ne 0) { throw "No se pudo subir el paquete." }

if ($envFile) {
  try {
    gcloud.cmd compute scp $envFile "${Instance}:arca.env.upload" --zone $Zone
    if ($LASTEXITCODE -ne 0) { throw "No se pudieron subir las credenciales." }
  } finally {
    Remove-Item $envFile -Force -ErrorAction SilentlyContinue
  }
}

if ($UploadDb) {
  $source = Join-Path $root "data\upa_budgets.db"
  if (-not (Test-Path $source)) { throw "No existe $source" }
  # Copia consistente con la API de respaldo de SQLite: funciona aunque el servidor local la tenga abierta.
  $db = Join-Path $env:TEMP "arca-upload.db"
  if (Test-Path $db) { Remove-Item $db -Force }
  $pyCmd = (Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
  if (-not $pyCmd) {
    $candidate = Join-Path $env:LOCALAPPDATA "Programs\Python\Python313\python.exe"
    if (Test-Path $candidate) { $pyCmd = $candidate }
  }
  if ($pyCmd) {
    & $pyCmd (Join-Path $root "scripts\db_snapshot.py") $source $db
  } else {
    & py -3 (Join-Path $root "scripts\db_snapshot.py") $source $db
  }
  if ($LASTEXITCODE -ne 0) { throw "No se pudo copiar la base de datos local." }
  gcloud.cmd compute scp $db "${Instance}:upa_budgets.db" --zone $Zone
  Remove-Item $db -Force
  if ($LASTEXITCODE -ne 0) { throw "No se pudo subir la base de datos." }
}

Write-Host "4/4 Instalando en el servidor..." -ForegroundColor Cyan
$remote = @(
  "set -e",
  "sudo install -d -m 755 /opt/arca",
  "sudo rm -rf /opt/arca/server /opt/arca/dist /opt/arca/deploy",
  "sudo tar -xzf ~/arca-release.tgz -C /opt/arca",
  "rm ~/arca-release.tgz"
)
if ($Setup) { $remote += "sudo bash /opt/arca/deploy/setup-vm.sh $Domain ~/arca.env.upload" }
else { $remote += "sudo bash /opt/arca/deploy/install-helpers.sh" }
if ($UploadDb) {
  # Nunca sobrescribe datos del servidor: si ya hay base, se deja intacta.
  $remote += "if sudo test -f /var/lib/arca/upa_budgets.db; then echo 'Ya hay una base en el servidor; no se reemplaza.'; rm ~/upa_budgets.db; else sudo install -o arca -g arca -m 640 ~/upa_budgets.db /var/lib/arca/upa_budgets.db && rm ~/upa_budgets.db; fi"
}
$remote += "sudo systemctl restart arca"
$remote += "sleep 1; sudo systemctl --no-pager --lines=3 status arca"

gcloud.cmd compute ssh $Instance --zone $Zone --command ($remote -join " && ")
if ($LASTEXITCODE -ne 0) { throw "La instalación remota falló." }

Write-Host "Listo." -ForegroundColor Green
if ($Domain) { Write-Host "Abre https://$Domain" -ForegroundColor Green }
