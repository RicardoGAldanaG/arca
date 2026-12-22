# Publicar ARCA en Google Cloud con tu dominio

Resultado: ARCA disponible en `https://arca.tudominio.com` desde cualquier dispositivo, con
inicio de sesión con Google para las cuentas que autorices, certificado HTTPS automático,
publicación automática desde GitHub y respaldo diario de la base de datos dentro y fuera del servidor.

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

## 5. Inicio de sesión con Google

Con esto cada persona entra con su propia cuenta de Google y solo pueden entrar las cuentas que
autorices. La contraseña única del paso 4 deja de funcionar.

1. En la [consola de Firebase](https://console.firebase.google.com) abre el proyecto que dará el
   acceso: el de tu app de AI Studio, para que ambas compartan el inicio de sesión, o el de la VM
   (agrégale Firebase).
2. **Authentication → Comenzar → Método de acceso → Google**: habilítalo, ponle como nombre público
   `ARCA` y elige tu correo de asistencia.
3. **Authentication → Configuración → Dominios autorizados**: agrega `arca.tudominio.com`.
4. **Configuración del proyecto → Tus apps**: registra una app web y copia sus valores de configuración.
5. Agrégalos en la VM, en `/etc/arca/arca.env`, junto con los correos de administradores:

```
ARCA_FIREBASE_API_KEY=AIza...
ARCA_FIREBASE_AUTH_DOMAIN=tu-proyecto.firebaseapp.com
ARCA_FIREBASE_PROJECT_ID=tu-proyecto
ARCA_FIREBASE_APP_ID=1:1234567890:web:abc123
ARCA_ADMINS=tu-correo@gmail.com,otro-correo@empresa.com
```

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo nano /etc/arca/arca.env && sudo systemctl restart arca"
```

6. Abre `https://arca.tudominio.com` y entra con Google. En tu foto (arriba a la derecha) →
   **Accesos** agregas o quitas cuentas: **Usuario** usa ARCA; **Administrador** además administra
   los accesos. Al quitar una cuenta, su sesión se cierra de inmediato.

- La configuración de Firebase no es secreta (identifica al proyecto), pero vive solo en el
  servidor para que el repositorio quede genérico.
- Para volver a la contraseña única (por ejemplo, si Google fallara), comenta la línea
  `ARCA_FIREBASE_API_KEY` en `/etc/arca/arca.env` y reinicia el servicio.

### Vista previa de AI Studio (solo lectura)

En AI Studio no corre este servidor, así que su vista previa consulta el servidor publicado con tu
cuenta de Google: ve los datos reales, pero no puede guardar ni borrar nada. Para permitirla:

1. Copia la dirección de la vista previa (`https://ais-dev-....run.app`; la propia vista previa la
   muestra si todavía no está autorizada).
2. Agrégala en Firebase, en **Authentication → Configuración → Dominios autorizados** (solo el
   nombre, sin `https://`), si aún no está.
3. Agrégala en la VM, en `/etc/arca/arca.env`, y reinicia el servicio:

```
ARCA_PREVIEW_ORIGINS=https://ais-dev-....run.app,https://ais-pre-....run.app
```

4. Abre la vista previa, escribe la dirección de tu servidor de ARCA (se pide una sola vez) y entra
   con Google. Solo entran las cuentas de la lista de acceso.

## 6. Publicación automática desde GitHub

Una sola versión: todo lo que llega a la rama `main` (desde esta PC, AI Studio o GitHub) pasa por
las mismas pruebas y, si pasan, se instala solo en el servidor.

1. Al hacer `git push` a `main`, GitHub Actions (**Probar y publicar**) compila la interfaz y corre
   las pruebas. Si todo pasa, crea una versión (release) `vAAAA.MM.DD-HHMM-commit` con el paquete.
2. Cada 3 minutos la VM revisa la versión marcada como **Latest**. Si es nueva, verifica su huella
   SHA-256, respalda la base de datos, cambia el código y reinicia ARCA. Si ARCA no responde,
   regresa sola a la versión anterior.

Se activa una sola vez, indicándole a la VM qué repositorio seguir (debe ser público para que la VM
descargue las versiones sin contraseña):

```powershell
gcloud.cmd compute instances add-metadata arca --zone us-central1-a --metadata arca-github-repo=TU-USUARIO/TU-REPOSITORIO
```

- **Ver qué hizo:**

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo journalctl -t arca-update -n 20 --no-pager"
```

- **Regresar a una versión anterior:** en GitHub → **Releases**, abre la versión → **Edit** →
  marca **Set as the latest release** → **Update release**. El servidor la instala en unos minutos.
- **Reintentar una versión que falló:** borra `/var/lib/arca-update/fallida` en la VM.
- **Pausar:** `sudo systemctl stop arca-update.timer` en la VM (o quita el metadato).
- Solo cambia el código de la app. Los cambios de sistema (servicios, respaldos, Caddy) se
  instalan con la publicación manual.
- Quien puede hacer push a `main` puede publicar: protege la cuenta de GitHub con verificación en
  dos pasos.

## 7. Publicación manual

Para cambios de sistema, o si GitHub no está disponible:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\deploy.ps1
```

Compila en esta PC, sube el código, reinstala los servicios y reinicia ARCA. **Los datos del
servidor no se tocan.** La siguiente versión que se publique en GitHub la reemplaza.

## Datos y respaldos

- Desde que publicas, **la base de datos que cuenta es la del servidor**. La de esta PC queda como
  copia local para pruebas.
- Cada día a las 3:15 (UTC), y antes de cada actualización automática, se guarda una copia
  verificada en `/var/lib/arca/backups` (se conservan 30 días).
- Además, si la VM tiene el metadato `arca-backup-bucket`, sube una copia comprimida a ese bucket
  de Cloud Storage, fuera del servidor. Para eso la VM necesita una cuenta de servicio con permiso
  de escritura en Cloud Storage y el rol **Storage Object Creator** en el bucket: puede crear
  respaldos, pero no borrarlos ni sobrescribirlos. Conviene darle al bucket una regla de ciclo de
  vida (por ejemplo, borrar a los 180 días).
- Ver los respaldos guardados fuera del servidor:

```powershell
gcloud.cmd storage ls gs://TU-BUCKET/diarios/
```

- Restaurar uno (reemplaza los datos del servidor; la base actual se guarda como
  `antes-de-restaurar.db`):

```powershell
gcloud.cmd storage cp gs://TU-BUCKET/diarios/upa_budgets-AAAAMMDD-HHMMSS.db.gz .\restaurar.db.gz
```

```powershell
gcloud.cmd compute scp .\restaurar.db.gz arca:restaurar.db.gz --zone us-central1-a
```

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "gunzip -f restaurar.db.gz && sudo systemctl stop arca && sudo cp -p /var/lib/arca/upa_budgets.db /var/lib/arca/antes-de-restaurar.db && sudo install -o arca -g arca -m 640 restaurar.db /var/lib/arca/upa_budgets.db && rm restaurar.db && sudo systemctl start arca"
```

## Mantenimiento

- Cambiar la configuración (contraseña, administradores, Firebase): edita `/etc/arca/arca.env` en
  la VM y reinicia:

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo nano /etc/arca/arca.env && sudo systemctl restart arca"
```

- Ver el registro del servidor:

```powershell
gcloud.cmd compute ssh arca --zone us-central1-a --command "sudo journalctl -u arca -n 50 --no-pager"
```

## Seguridad

- Con el acceso con Google, el servidor valida la cuenta con Google y solo deja entrar a los correos
  de la lista de acceso (y a los de `ARCA_ADMINS`). La sesión es una cookie firmada, `HttpOnly` y
  `Secure`, que dura 30 días; en cada petición se vuelve a comprobar que la cuenta siga en la lista.
- La vista previa de AI Studio no usa esa cookie: envía el token de Google en cada consulta, solo se
  acepta desde las direcciones de `ARCA_PREVIEW_ORIGINS` y el servidor le rechaza todo cambio.
- Sin Google, el acceso usa HTTP Basic sobre HTTPS con una contraseña compartida; cada intento
  fallido espera 1 segundo, para frenar ataques de fuerza bruta.
- El servicio corre con un usuario sin privilegios y solo puede escribir en `/var/lib/arca`.
- La publicación automática solo instala paquetes que pasaron las pruebas en GitHub y cuya huella
  coincide; nunca ejecuta scripts de sistema descargados.
