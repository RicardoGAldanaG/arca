"""Inicio de sesión con Google (Firebase Authentication) y lista de acceso de ARCA.

Flujo:
1. La interfaz inicia sesión con Google mediante Firebase Authentication y obtiene un ID token.
2. POST /api/auth/session con ese token: el servidor lo valida con Google (Identity Toolkit),
   comprueba que el correo esté en la lista de acceso y emite una cookie de sesión firmada.
3. Cada petición a /api/* lleva la cookie: el servidor verifica la firma, la vigencia y que el
   correo siga autorizado. Quitar a alguien de la lista le cierra el acceso de inmediato.

Vista previa de AI Studio: ahí no corre este servidor, así que la interfaz consulta el servidor
publicado enviando el ID token en "Authorization: Bearer". Ese acceso es de solo lectura y el
navegador solo lo permite desde las direcciones de ARCA_PREVIEW_ORIGINS.

Configuración (variables de entorno, solo en el servidor; nada de esto va al repositorio):
  ARCA_FIREBASE_API_KEY, ARCA_FIREBASE_AUTH_DOMAIN, ARCA_FIREBASE_PROJECT_ID, ARCA_FIREBASE_APP_ID
  ARCA_ADMINS            correos de administradores separados por coma (siempre tienen acceso)
  ARCA_PREVIEW_ORIGINS   direcciones de la vista previa de AI Studio (https://...), separadas por coma
Sin ARCA_FIREBASE_API_KEY el inicio de sesión con Google queda desactivado.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from http.cookies import CookieError, SimpleCookie
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import db

COOKIE_NAME = "arca_session"
SESSION_DAYS = 30
ROLES = ("admin", "user")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

_key_lock = threading.Lock()
_key: Optional[bytes] = None


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


def firebase_config() -> Optional[Dict[str, str]]:
    """Configuración pública de Firebase para la interfaz (no contiene secretos)."""
    api_key = os.environ.get("ARCA_FIREBASE_API_KEY", "").strip()
    if not api_key:
        return None
    project = os.environ.get("ARCA_FIREBASE_PROJECT_ID", "").strip()
    return {
        "apiKey": api_key,
        "authDomain": os.environ.get("ARCA_FIREBASE_AUTH_DOMAIN", "").strip()
        or (f"{project}.firebaseapp.com" if project else ""),
        "projectId": project,
        "appId": os.environ.get("ARCA_FIREBASE_APP_ID", "").strip(),
    }


def google_enabled() -> bool:
    return firebase_config() is not None


def env_admins() -> set:
    return {normalize_email(e) for e in os.environ.get("ARCA_ADMINS", "").split(",") if normalize_email(e)}


# ----------------------------------------------------------------------------
# Cookie de sesión firmada (HMAC-SHA256)
# ----------------------------------------------------------------------------

def _session_key() -> bytes:
    """Clave para firmar sesiones; se genera una vez y se guarda junto a la base de datos."""
    global _key
    with _key_lock:
        if _key is None:
            path = Path(os.environ.get("ARCA_SESSION_KEY_FILE") or db.DB_PATH.parent / "session.key")
            if path.is_file() and path.stat().st_size >= 32:
                _key = path.read_bytes()
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                key = secrets.token_bytes(32)
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "wb") as fh:
                    fh.write(key)
                _key = key
        return _key


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(payload: str) -> str:
    return _b64(hmac.new(_session_key(), payload.encode("ascii"), hashlib.sha256).digest())


def issue_session(email: str, now: Optional[float] = None) -> str:
    exp = int((now if now is not None else time.time()) + SESSION_DAYS * 86400)
    payload = _b64(json.dumps({"e": normalize_email(email), "x": exp}, separators=(",", ":")).encode())
    return f"{payload}.{_sign(payload)}"


def read_session(token: str, now: Optional[float] = None) -> Optional[str]:
    """Devuelve el correo de una sesión válida y vigente, o None."""
    try:
        payload, sig = token.split(".", 1)
        if not hmac.compare_digest(sig, _sign(payload)):
            return None
        data = json.loads(_unb64(payload))
        if int(data.get("x", 0)) < (now if now is not None else time.time()):
            return None
        return normalize_email(str(data.get("e", ""))) or None
    except (ValueError, TypeError, UnicodeError):
        return None


def cookie_value(header: str) -> Optional[str]:
    if not header:
        return None
    try:
        jar = SimpleCookie()
        jar.load(header)
    except CookieError:
        return None
    morsel = jar.get(COOKIE_NAME)
    return morsel.value if morsel else None


def session_cookie(token: str, secure: bool) -> str:
    parts = [f"{COOKIE_NAME}={token}", "Path=/", "HttpOnly", "SameSite=Lax", f"Max-Age={SESSION_DAYS * 86400}"]
    if secure:
        parts.append("Secure")
    return "; ".join(parts)


def clear_cookie(secure: bool) -> str:
    parts = [f"{COOKIE_NAME}=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"]
    if secure:
        parts.append("Secure")
    return "; ".join(parts)


# ----------------------------------------------------------------------------
# Lista de acceso y roles
# ----------------------------------------------------------------------------

def role_for(email: str) -> Optional[str]:
    """Rol vigente de un correo: 'admin', 'user' o None si no tiene acceso."""
    email = normalize_email(email)
    if not email:
        return None
    if email in env_admins():
        return "admin"
    user = db.get_user(email)
    if not user or user["addedBy"] == "env":  # fila de un admin que ya no está en ARCA_ADMINS
        return None
    return user["role"] if user["role"] in ROLES else None


def public_user(email: str, via: str = "google", read_only: bool = False) -> Dict[str, Any]:
    profile = db.get_user(email) or {}
    return {
        "email": email,
        "name": profile.get("name", ""),
        "picture": profile.get("picture", ""),
        "role": role_for(email),
        "via": via,
        "readOnly": read_only,
    }


def access_list() -> List[Dict[str, Any]]:
    """Cuentas con acceso: administradores del servidor y cuentas agregadas desde ARCA."""
    admins = env_admins()
    rows = {u["email"]: u for u in db.list_users()}
    result: List[Dict[str, Any]] = []
    for email in sorted(admins):
        row = rows.get(email, {})
        result.append({
            "email": email, "role": "admin", "name": row.get("name", ""), "picture": row.get("picture", ""),
            "lastLogin": row.get("lastLogin"), "managedByServer": True,
        })
    for email, row in sorted(rows.items()):
        if email in admins or row["addedBy"] == "env":
            continue
        result.append({**row, "managedByServer": False})
    return result


# ----------------------------------------------------------------------------
# Validación del ID token de Firebase
# ----------------------------------------------------------------------------

def _jwt_claims(token: str) -> Dict[str, Any]:
    try:
        return json.loads(_unb64(token.split(".")[1]))
    except (IndexError, ValueError, UnicodeError):
        return {}


def _lookup_id_token(id_token: str) -> Optional[Dict[str, str]]:
    """Valida el token con Google (Identity Toolkit). Devuelve correo, nombre y foto, o None."""
    cfg = firebase_config()
    if not cfg or not id_token:
        return None
    claims = _jwt_claims(id_token)
    project = cfg["projectId"]
    if project and (claims.get("aud") != project or claims.get("iss") != f"https://securetoken.google.com/{project}"):
        return None
    req = urllib.request.Request(
        f"https://identitytoolkit.googleapis.com/v1/accounts:lookup?key={cfg['apiKey']}",
        data=json.dumps({"idToken": id_token}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None
    users = data.get("users") or []
    if not users:
        return None
    info = users[0]
    providers = {p.get("providerId") for p in info.get("providerUserInfo", [])}
    email = normalize_email(info.get("email", ""))
    if not email or not info.get("emailVerified") or "google.com" not in providers:
        return None
    return {"email": email, "name": info.get("displayName", ""), "picture": info.get("photoUrl", "")}


# Reemplazable en los tests para no llamar a Google.
verify_id_token: Callable[[str], Optional[Dict[str, str]]] = _lookup_id_token


# ----------------------------------------------------------------------------
# Vista previa de AI Studio: consulta con el ID token, en solo lectura
# ----------------------------------------------------------------------------

TOKEN_CACHE_SECONDS = 300
_token_cache: Dict[str, tuple] = {}
_token_lock = threading.Lock()


def preview_origins() -> set:
    """Direcciones exactas (https://host) de la vista previa de AI Studio que pueden consultar."""
    return {o.strip().rstrip("/").lower() for o in os.environ.get("ARCA_PREVIEW_ORIGINS", "").split(",") if o.strip()}


def identity_from_bearer(header: str, now: Optional[float] = None) -> Optional[Dict[str, str]]:
    """Valida "Authorization: Bearer <ID token>" con Google y recuerda el resultado unos minutos,
    para no consultar a Google en cada petición. El rol se revisa aparte en cada petición."""
    if not header.startswith("Bearer "):
        return None
    token = header[7:].strip()
    if not token or len(token) > 4096:
        return None
    now = now if now is not None else time.time()
    key = hashlib.sha256(token.encode("utf-8")).hexdigest()
    with _token_lock:
        hit = _token_cache.get(key)
        if hit and hit[0] > now:
            return hit[1]
    info = verify_id_token(token)
    if not info:
        return None
    until = now + TOKEN_CACHE_SECONDS
    exp = _jwt_claims(token).get("exp")
    if isinstance(exp, (int, float)):
        until = min(until, float(exp))
    with _token_lock:
        if len(_token_cache) >= 500:
            for old in [k for k, v in _token_cache.items() if v[0] <= now]:
                del _token_cache[old]
            if len(_token_cache) >= 500:
                _token_cache.clear()
        _token_cache[key] = (until, info)
    return info
