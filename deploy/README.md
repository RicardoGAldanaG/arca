# Publicar ARCA en Google Cloud con tu dominio

Resultado: ARCA disponible en `https://arca.tudominio.com` desde cualquier dispositivo, con
usuario y contraseña, certificado HTTPS automático y respaldo diario de la base de datos.

**Arquitectura:** una VM `e2-micro` con Debian 12 en Compute Engine. Caddy recibe el tráfico HTTPS
y lo pasa al servidor de ARCA, que solo escucha dentro de la VM (`127.0.0.1:8000`). La base SQLite
vive en el disco de la VM (`/var/lib/arca`).

> **Costo:** la `e2-micro` y 30 GB de disco estándar entran en el nivel gratuito de GCP si la VM
> está en `us-central1`, `us-east1` o `us-west1`. La IP externa puede costar unos pocos dólares al
> mes. Revisa tu facturación en la consola de GCP.

Todos los comandos se ejecutan en PowerShell, desde la carpeta del proyecto. Se usa `gcloud.cmd`
(y `-ExecutionPolicy Bypass` para el script) porque Windows bloquea los scripts `.ps1` de forma
predeterminada; así no hace falta cambiar esa configuración de seguridad.

## 1. Iniciar sesión en Google Cloud

```powershell
gcloud.cmd auth login
gcloud.cmd config set project TU_ID_DE_PROYECTO
gcloud.cmd services enable compute.googleapis.com
```

## 2. Crear la IP fija, el firewall y la VM

```powershell
gcloud.cmd compute addresses create arca-ip --region us-central1
gcloud.cmd compute addresses describe arca-ip --region us-central1 --format="value(address)"
```

Anota la IP que aparece: la usarás en el paso 3.

```powershell
gcloud.cmd compute firewall-rules create arca-allow-web --allow tcp:80,tcp:443 --target-tags arca-web
```

```powershell
gcloud.cmd compute instances create arca --zone us-central1-a --machine-type e2-micro --image-family debian-12 --image-project debian-cloud --boot-disk-size 30GB --boot-disk-type pd-standard --address arca-ip --tags arca-web
```

## 3. Apuntar tu dominio de Squarespace a la VM

1. En Squarespace abre **Dominios**, elige el dominio y entra a **DNS** (configuración de DNS).
2. En **Registros personalizados** agrega un registro:
   - **Host:** `arca` (así la app queda en `arca.tudominio.com` y tu sitio web no se toca)
   - **Tipo:** `A`
   - **Datos:** la IP del paso 2
3. Guarda. Comprueba que ya resuelve (puede tardar desde minutos hasta unas horas):

```powershell
Resolve-DnsName arca.tudominio.com
```

## 4. Primera instalación

Cuando el dominio ya resuelva a la IP de la VM:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\deploy.ps1 -Setup -Domain arca.tudominio.com -UploadDb
```

- La terminal te pedirá un **usuario** y una **contraseña** (mínimo 12 caracteres) para entrar a ARCA.
  Se guardan solo en la VM (`/etc/arca/arca.env`).
- `-UploadDb` sube tus presupuestos actuales (`data\upa_budgets.db`). Si no lo pones, el servidor
  empieza con los ejemplos.
- La primera vez, `gcloud` puede pedir crear una llave SSH: acepta.

Abre `https://arca.tudominio.com`, escribe el usuario y la contraseña, y listo. En el celular puedes
usar **Agregar a pantalla de inicio** para tenerla como app.

## 5. Publicar cambios

Cada vez que cambies la app en esta PC:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\deploy.ps1
```

Compila, sube el código y reinicia el servicio. **Los datos del servidor no se tocan.**

## Datos y respaldos

- Desde que publicas, **la base de datos que cuenta es la del servidor**. La de esta PC queda como
  copia local para pruebas.
- Cada día a las 3:15 (hora del servidor, UTC) se guarda una copia en `/var/lib/arca/backups`;
  se conservan 30 días.
- Descargar el respaldo más reciente a esta PC:

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo /usr/local/bin/arca-backup && sudo cp /var/lib/arca/backups/upa_budgets-`$(date +%F).db /tmp/arca.db && sudo chmod 644 /tmp/arca.db"
```

```powershell
gcloud.cmd compute scp arca:/tmp/arca.db .\data\respaldo-servidor.db --zone us-central1-a
```

## Mantenimiento

- Cambiar la contraseña: edita `/etc/arca/arca.env` en la VM y reinicia:

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo nano /etc/arca/arca.env && sudo systemctl restart arca"
```

- Ver el registro del servidor:

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo journalctl -u arca -n 50 --no-pager"
```

## Seguridad

- El acceso usa HTTP Basic sobre HTTPS: el navegador recuerda la sesión. Comparte la contraseña solo
  con quien deba usar ARCA; todos comparten la misma cuenta.
- Cada intento fallido espera 1 segundo, para frenar ataques de fuerza bruta.
- El servicio corre con un usuario sin privilegios y solo puede escribir en `/var/lib/arca`.
