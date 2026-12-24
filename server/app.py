"""API HTTP y servidor de la SPA de ARCA."""

from __future__ import annotations
import base64
import csv
import hmac
import io
import json
import mimetypes
import os
import re
import sys
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, unquote, urlparse

SERVER_DIR = Path(__file__).resolve().parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import audit
import auth
import db
import fx
import gemini
import ingest
import intake
import rag
import revisions
import shares
import takeoff
from pricing import compute_budget, round_money
from xlsx_export import build_budget_xlsx

DIST_DIR = SERVER_DIR.parent / "dist"
PAGE_TITLE = re.compile(rb"<title>.*?</title>", re.S)
PAGE_DESCRIPTION = re.compile(rb"\s*<meta name=\"description\"[^>]*>")

# Acceso protegido con contraseña (HTTP Basic). Sin ARCA_PASSWORD el servidor queda abierto,
# lo cual solo es aceptable en uso local (127.0.0.1). En producción siempre se define.
AUTH_USER = os.environ.get("ARCA_USER", "arca")
AUTH_PASSWORD = os.environ.get("ARCA_PASSWORD", "")

MAX_BODY_BYTES = 10 * 1024 * 1024


def auth_mode() -> str:
    """'google' (Firebase + lista de acceso), 'password' (solo HTTP Basic) u 'open' (uso local)."""
    if auth.google_enabled():
        return "google"
    if AUTH_PASSWORD:
        return "password"
    return "open"


def _catalog_rows(text: str, currency: str) -> List[Dict[str, Any]]:
    """Insumos de un CSV. ``currency`` es la de los renglones que no traen la suya.

    ValueError si alguno trae una que no se reconoce: guardarlo en otra moneda cambiaría su precio."""
    items = []
    for number, row in enumerate(csv.DictReader(io.StringIO(text.lstrip("\ufeff"))), start=2):
        norm = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
        name = norm.get("name") or norm.get("resource") or norm.get("description")
        if not name:
            continue
        unit_cost_raw = norm.get("unitcost") or norm.get("unit_cost") or norm.get("cost") or "0"
        try:
            unit_cost = float(str(unit_cost_raw).replace(",", "").replace("$", ""))
        except ValueError:
            unit_cost = 0.0
        cat = (norm.get("category") or "material").lower()
        if cat not in ("material", "labor", "equipment", "subcontract"):
            cat = "material"
        stated = norm.get("currency") or norm.get("moneda")
        code = ingest.read_currency(stated or currency)
        if not code:
            raise ValueError(f"No reconozco la moneda «{(stated or currency)[:20]}» del renglón {number}. Usa MXN, USD, EUR…")
        items.append({
            "code": norm.get("code", ""),
            "name": name,
            "category": cat,
            "domain": (norm.get("domain") or "general").lower(),
            "uom": norm.get("uom") or "unit",
            "unitCost": unit_cost,
            "currency": code,
            "supplier": norm.get("supplier", ""),
            "notes": norm.get("notes", ""),
        })
    return items


def _search_memory(query: str, uom: str, limit: int, currency: str) -> Dict[str, Any]:
    return rag.search_memory(
        query=query,
        historical_items=db.list_historical_items(),
        budgets=[compute_budget(b) for b in db.list_budgets(samples=False)],
        templates=db.list_templates(),
        catalog=db.list_catalog(),
        limit=min(50, max(1, limit)),
        uom_filter=uom,
        currency=currency.strip().upper() or fx.BASE,
        rates=fx.load()["rates"],
    )


def _budget_summary_csv(budget: Dict[str, Any]) -> str:
    computed = compute_budget(budget)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Sección",
            "Código",
            "Concepto / Partida",
            "Unidad",
            "Cantidad",
            "Materiales/Unit.",
            "Mano de Obra/Unit.",
            "Equipos/Unit.",
            "Subcontratos/Unit.",
            "Costo Directo Unit.",
            "Indirectos/Unit.",
            "Imprevistos/Unit.",
            "Costo Total Unit.",
            "Utilidad/Unit.",
            "Precio Unitario",
            "Precio Unit. Neto",
            "Costo Total Partida",
            "Utilidad Total Partida",
            "Importe Lista",
            "Importe Neto",
        ]
    )
    for sec in computed.get("sections", []):
        for item in sec.get("items", []):
            c = item["computed"]
            writer.writerow(
                [
                    sec.get("title", ""),
                    item.get("code", ""),
                    item.get("name", ""),
                    item.get("uom", ""),
                    item.get("quantity", 0),
                    c["directMaterials"],
                    c["directLabor"],
                    c["directEquipment"],
                    c["directSubcontract"],
                    c["directUnitCost"],
                    c["overheadAmount"],
                    c["contingencyAmount"],
                    c["totalUnitCost"],
                    c["profitAmount"],
                    c["unitPrice"],
                    c.get("netUnitPrice", c["unitPrice"]),
                    c["lineCostTotal"],
                    c["lineProfitTotal"],
                    c["lineSubtotal"],
                    c.get("lineNetSubtotal", c["lineSubtotal"]),
                ]
            )
    return "\ufeff" + buf.getvalue()


def _budget_upa_csv(budget: Dict[str, Any]) -> str:
    computed = compute_budget(budget)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Sección",
            "Código Partida",
            "Concepto / Partida",
            "Unidad Partida",
            "Cant. Partida",
            "Categoría",
            "Código Insumo",
            "Nombre del Insumo",
            "Unidad Insumo",
            "Rendimiento / Cant.",
            "Desperdicio %",
            "Cant. Efectiva",
            "Costo Unit. Insumo",
            "Costo por Unidad",
            "Costo Total Proyecto",
        ]
    )
    for sec in computed.get("sections", []):
        for item in sec.get("items", []):
            for comp in item.get("components", []):
                ext_cost = round_money(comp["totalCost"] * item["quantity"], 4)
                writer.writerow(
                    [
                        sec.get("title", ""),
                        item.get("code", ""),
                        item.get("name", ""),
                        item.get("uom", ""),
                        item.get("quantity", 0),
                        comp.get("category", ""),
                        comp.get("code", ""),
                        comp.get("name", ""),
                        comp.get("uom", ""),
                        comp.get("quantity", 0),
                        comp.get("wastePct", 0),
                        comp.get("effectiveQty", 0),
                        comp.get("unitCost", 0),
                        comp.get("totalCost", 0),
                        ext_cost,
                    ]
                )
    return "\ufeff" + buf.getvalue()


class BudgetHandler(BaseHTTPRequestHandler):
    server_version = "ARCA/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        # Keep server logs concise. El enlace de un cliente abre su cotización: no se deja escrito aquí.
        line = re.sub(r"(/c/|/public/quotes/)[^\s/?\"]+", r"\1***", format % args)
        sys.stderr.write(f"[api] {self.address_string()} - {line}\n")

    user: Optional[Dict[str, Any]] = None

    def _basic_ok(self) -> Optional[bool]:
        """None si no hay credenciales Basic; True/False según sean correctas."""
        header = self.headers.get("Authorization", "")
        if not AUTH_PASSWORD or not header.startswith("Basic "):
            return None
        try:
            user, _, password = base64.b64decode(header[6:]).decode("utf-8").partition(":")
        except (ValueError, UnicodeDecodeError):
            user, password = "", ""
        ok_user = hmac.compare_digest(user.encode(), AUTH_USER.encode())
        ok_pass = hmac.compare_digest(password.encode(), AUTH_PASSWORD.encode())
        if ok_user and ok_pass:
            return True
        time.sleep(1)  # frena intentos de fuerza bruta
        return False

    def _identify(self) -> Optional[Dict[str, Any]]:
        """Quién hace la petición: sesión de Google, contraseña del servidor o uso local.

        Con el acceso con Google activo la contraseña única deja de servir: así el navegador no
        reutiliza credenciales guardadas de antes y cada persona entra con su propia cuenta.
        """
        mode = auth_mode()
        if mode == "open":
            return {"email": "", "name": "Uso local", "picture": "", "role": "admin", "via": "open"}
        if mode == "google":
            token = auth.cookie_value(self.headers.get("Cookie", ""))
            email = auth.read_session(token) if token else None
            if email and auth.role_for(email):
                return auth.public_user(email)
            # Vista previa de AI Studio: ID token de Google en el encabezado, solo para consultar.
            info = auth.identity_from_bearer(self.headers.get("Authorization", ""))
            if info and auth.role_for(info["email"]):
                user = auth.public_user(info["email"], read_only=True)
                user["name"] = user["name"] or info.get("name", "")
                user["picture"] = user["picture"] or info.get("picture", "")
                return user
            return None
        if self._basic_ok():
            return {"email": "", "name": AUTH_USER, "picture": "", "role": "admin", "via": "password"}
        return None

    def _send_unauthorized(self) -> None:
        self._discard_body()
        if auth_mode() == "google":
            # Sin WWW-Authenticate: la interfaz muestra su propia pantalla de inicio de sesión.
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "auth_required"})
            return
        body = b"Se requiere usuario y contrasena."
        self.send_response(HTTPStatus.UNAUTHORIZED)
        self.send_header("WWW-Authenticate", 'Basic realm="ARCA", charset="UTF-8"')
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _discard_body(self) -> None:
        """Recibe y tira lo que venía en la petición. Si se responde y se cierra a medio envío, el navegador a veces ve un
        error de red en vez del 401, y la interfaz no sabría que solo falta volver a entrar."""
        try:
            left = min(int(self.headers.get("Content-Length") or 0), MAX_BODY_BYTES)
        except ValueError:
            return
        while left > 0:
            chunk = self.rfile.read(min(left, 65536))
            if not chunk:
                return
            left -= len(chunk)

    def _authorized(self, admin: bool = False) -> bool:
        """Exige una sesión válida (y rol de administrador si se pide); si no, responde 401/403."""
        self.user = self._identify()
        if self.user is None:
            self._send_unauthorized()
            return False
        if admin and self.user.get("role") != "admin":
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Solo un administrador puede hacer esto."})
            return False
        return True

    def _is_https(self) -> bool:
        return self.headers.get("X-Forwarded-Proto", "").lower() == "https"

    def _send_cors_headers(self) -> None:
        mode = auth_mode()
        if mode == "open":
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            return
        # Publicada, la app se sirve desde el mismo origen. La única excepción es la vista previa de
        # AI Studio: consulta con el token de Google (nunca con la cookie) y solo desde sus direcciones.
        origin = (self.headers.get("Origin") or "").strip()
        if mode != "google" or not origin or origin.lower().rstrip("/") not in auth.preview_origins():
            return
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        # Los cambios sí llegan, pero el servidor los rechaza con un aviso que la vista previa muestra.
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Expose-Headers", "Content-Disposition")
        self.send_header("Access-Control-Max-Age", "600")

    # La búsqueda, la extracción de documentos y la auditoría van por POST pero solo consultan: no guardan nada.
    READ_ONLY_POSTS = frozenset({"/api/memory/search", "/api/memory/extract", "/api/audit"})

    def _writable(self, path: str = "") -> bool:
        """El acceso de la vista previa de AI Studio solo consulta: rechaza cambios con un aviso claro."""
        if self.user and self.user.get("readOnly") and path not in self.READ_ONLY_POSTS:
            self._send_json(HTTPStatus.FORBIDDEN, {
                "error": "La vista previa de AI Studio es de solo lectura: guarda los cambios desde el sitio publicado.",
                "readOnly": True,
            })
            return False
        return True

    def _send_json(self, status: int, data: Any, headers: Optional[Dict[str, str]] = None) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(
        self,
        status: int,
        content_type: str,
        data: bytes,
        filename: Optional[str] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> None:
        self.send_response(status)
        self._send_cors_headers()
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.send_header("Content-Type", content_type)
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError("Payload demasiado grande (máximo 10 MB)")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _create_session(self) -> None:
        """Cambia un ID token de Google (Firebase) por la cookie de sesión de ARCA."""
        if auth_mode() != "google":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "El inicio de sesión con Google no está activado."})
            return
        try:
            body = self._read_json_body()
        except Exception:
            body = {}
        info = auth.verify_id_token(str(body.get("idToken") or ""))
        if not info:
            time.sleep(1)
            self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "No se pudo validar tu cuenta de Google. Inténtalo de nuevo."})
            return
        email = info["email"]
        if not auth.role_for(email):
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "not_allowed", "email": email})
            return
        db.record_login(email, info.get("name", ""), info.get("picture", ""), email in auth.env_admins())
        cookie = auth.session_cookie(auth.issue_session(email), self._is_https())
        self._send_json(HTTPStatus.OK, {"user": auth.public_user(email)}, {"Set-Cookie": cookie})

    def _takeoff_analyze(self, body: Dict[str, Any]) -> None:
        """Lee un plano, imagen o resumen de modelo y sugiere partidas con precios de la Memoria."""
        started = time.time()
        templates = db.list_templates()
        catalog = db.list_catalog()
        rules = (db.get_setting(takeoff.RULES_KEY) or {}).get("value", "")
        try:
            result = takeoff.analyze(body, rules=rules, templates=templates, catalog=catalog)
        except takeoff.TakeoffError as exc:
            self._send_json(exc.status, {"error": str(exc)})
            return
        except gemini.GeminiError as exc:
            self._send_json(exc.status, {"error": str(exc), "ai": True})
            return
        if body.get("withPrices", True) and result["items"]:
            takeoff.attach_prices(
                result["items"],
                historical_items=db.list_historical_items(),
                budgets=[compute_budget(b) for b in db.list_budgets(samples=False)],
                templates=templates,
                catalog=catalog,
            )
        result["elapsedMs"] = int((time.time() - started) * 1000)
        self._send_json(HTTPStatus.OK, result)

    def _author(self) -> revisions.Author:
        """Quién hace el cambio, o None si no se sabe (uso local o contraseña única del servidor)."""
        if self.user and self.user.get("via") == "google":
            return {"email": self.user.get("email", ""), "name": self.user.get("name", "")}
        return None

    def _author_name(self) -> str:
        author = self._author() or {}
        return author.get("name") or author.get("email") or ""

    def _save_catalog_item(self, body: Dict[str, Any]) -> Dict[str, Any]:
        sync = bool(body.pop("syncBudgets", False))
        return db.save_catalog_item(body, sync_budgets=sync, author=self._author(), rates=fx.load()["rates"])

    def _send_conflict(self, conflict: db.VersionConflict) -> None:
        """El presupuesto cambió desde que se abrió: no se guardó nada y se manda lo que hay ahora."""
        current = conflict.current
        if current is None:
            error = "Este presupuesto ya no existe: alguien lo eliminó."
        else:
            who = current.get("updatedByName") or current.get("updatedBy") or "Alguien más"
            error = f"{who} guardó cambios en este presupuesto después de que lo abriste. No se guardó nada, para no borrar los suyos."
        self._send_json(HTTPStatus.CONFLICT, {
            "error": error,
            "conflict": True,
            "current": compute_budget(current) if current else None,
        })

    def _public_quote(self, token: str) -> None:
        """Cotización que abre un cliente con su enlace, sin cuenta. Las visitas del propio equipo no se cuentan."""
        viewer = self._identify()
        status, body = shares.public_quote(token, count_view=viewer is None or viewer.get("via") == "open")
        self._send_json(status, body, {"X-Robots-Tag": "noindex, nofollow"})

    def _get_budget_detail(self, budget_id: str, kind: str, item_id: str = "") -> bool:
        """Revisiones, enlaces y opinión de la IA de un presupuesto. False si la ruta no es ninguna de esas."""
        if kind == "revisions" and item_id:
            revision = revisions.get(budget_id, item_id)
            if revision:
                self._send_json(HTTPStatus.OK, revision)
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Esa revisión ya no existe."})
        elif kind == "revisions":
            self._send_json(HTTPStatus.OK, {"revisions": revisions.list_for(budget_id)})
        elif kind == "shares" and not item_id:
            self._send_json(HTTPStatus.OK, {"shares": shares.list_for(budget_id)})
        elif kind == "opinion" and not item_id:
            self._send_opinion(HTTPStatus.OK, budget_id)
        else:
            return False
        return True

    def _post_budget_action(self, budget_id: str, action: List[str], body: Dict[str, Any]) -> bool:
        """Congelar, restaurar, compartir y pedir opinión a la IA. Todas piden ``baseVersion``: la versión que la
        persona tiene en pantalla."""
        base, author = body.get("baseVersion"), self._author()
        if action == ["revisions"]:
            revisions.create(budget_id, base, label=body.get("label"), author=author)
            self._send_json(HTTPStatus.CREATED, {"revisions": revisions.list_for(budget_id)})
            return True
        if len(action) == 3 and action[0] == "revisions" and action[2] == "restore":
            restored = revisions.restore(budget_id, action[1], base, author=author)
            if not restored:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Esa revisión ya no existe."})
                return True
            self._send_json(HTTPStatus.OK, {
                "budget": compute_budget(restored), "revisions": revisions.list_for(budget_id),
            })
            return True
        if action == ["shares"]:
            days = body.get("days")
            if days not in shares.DAYS:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Elige una vigencia de 7, 30 o 90 días."})
                return True
            shares.create(budget_id, base, label=body.get("label"), days=days, company=body.get("company"), author=author)
            self._send_json(HTTPStatus.CREATED, {"shares": shares.list_for(budget_id)})
            return True
        if len(action) == 3 and action[0] == "shares" and action[2] == "refresh":
            if not shares.refresh(budget_id, action[1], base, company=body.get("company"), author=author):
                self._send_json(HTTPStatus.CONFLICT, {"error": "Ese enlace ya no está vigente. Crea uno nuevo."})
                return True
            self._send_json(HTTPStatus.OK, {"shares": shares.list_for(budget_id)})
            return True
        if action == ["opinion"]:
            self._ask_opinion(budget_id, base)
            return True
        return False

    def _send_opinion(self, status: int, budget_id: str) -> None:
        self._send_json(status, {"opinion": audit.last_opinion(budget_id), "aiEnabled": gemini.enabled()})

    def _ask_opinion(self, budget_id: str, base: Any) -> None:
        """Segunda opinión de la IA sobre lo guardado. No bloquea la base de datos mientras contesta."""
        budget = db.get_budget(budget_id)
        if budget is None or budget["updatedAt"] != base:
            raise db.VersionConflict(budget)
        try:
            opinion = audit.ask_ai(budget, audit.run(budget)["findings"])
        except gemini.GeminiError as exc:
            self._send_json(exc.status, {"error": str(exc), "ai": True})
            return
        audit.save(budget_id, budget["updatedAt"], opinion, self._author_name())
        self._send_opinion(HTTPStatus.CREATED, budget_id)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        # Rutas públicas: configuración de inicio de sesión, estado del servidor y, con inicio
        # de sesión con Google, la interfaz (que muestra su propia pantalla de acceso).
        if path == "/api/auth/config":
            self._send_json(HTTPStatus.OK, {"mode": auth_mode(), "firebase": auth.firebase_config()})
            return
        if path == "/api/health":
            self._send_json(HTTPStatus.OK, {"status": "ok"})
            return
        if path == "/api/auth/me":
            # Sin sesión responde user=null (no 401) para que la interfaz decida qué mostrar.
            self._send_json(HTTPStatus.OK, {"user": self._identify()})
            return
        if path.startswith("/api/public/quotes/"):
            self._public_quote(unquote(path.rsplit("/", 1)[1]))
            return
        # La página del cliente y los archivos que necesita también abren con la contraseña única del servidor.
        public_page = auth_mode() == "google" or path.startswith(("/c/", "/assets/"))
        if public_page and not path.startswith("/api/") and self._serve_static(path):
            return

        if not self._authorized(admin=path == "/api/users"):
            return

        if path == "/api/users":
            self._send_json(HTTPStatus.OK, {"users": auth.access_list()})
            return

        if path == "/api/budgets":
            budgets = [compute_budget(b) for b in db.list_budgets()]
            self._send_json(HTTPStatus.OK, {"budgets": budgets})
            return

        if path == "/api/takeoff/config":
            self._send_json(HTTPStatus.OK, takeoff.config(db.get_setting(takeoff.RULES_KEY)))
            return

        if path == "/api/company":
            self._send_json(HTTPStatus.OK, {"company": shares.load_company()})
            return

        if path == "/api/fx-rates":
            self._send_json(HTTPStatus.OK, fx.load())
            return

        if path == "/api/budgets/versions":
            self._send_json(HTTPStatus.OK, {"versions": db.budget_versions()})
            return

        if path.startswith("/api/budgets/"):
            parts = [p for p in path.split("/") if p]
            if len(parts) in (4, 5) and self._get_budget_detail(*parts[2:]):
                return
            # /api/budgets/{id}
            if len(parts) == 3:
                budget = db.get_budget(parts[2])
                if not budget:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Budget not found"})
                    return
                self._send_json(HTTPStatus.OK, compute_budget(budget))
                return
            # /api/budgets/{id}/export/csv or /xlsx
            if len(parts) == 5 and parts[3] == "export":
                budget = db.get_budget(parts[2])
                if not budget:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Budget not found"})
                    return
                fmt = parts[4]
                safe_code = re.sub(r"[^A-Za-z0-9._-]", "_", str(budget.get("code") or budget["id"]))
                if fmt == "csv":
                    mode = query.get("mode", ["summary"])[0]
                    csv_text = _budget_upa_csv(budget) if mode == "upa" else _budget_summary_csv(budget)
                    self._send_bytes(
                        HTTPStatus.OK,
                        "text/csv; charset=utf-8",
                        csv_text.encode("utf-8"),
                        f"{safe_code}_{mode}.csv",
                    )
                    return
                if fmt == "xlsx":
                    xlsx_bytes = build_budget_xlsx(budget)
                    self._send_bytes(
                        HTTPStatus.OK,
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        xlsx_bytes,
                        f"{safe_code}_budget_upa.xlsx",
                    )
                    return

        if path == "/api/catalog":
            self._send_json(HTTPStatus.OK, {"items": db.list_catalog()})
            return

        if path == "/api/templates":
            self._send_json(HTTPStatus.OK, {"templates": db.list_templates()})
            return

        if path == "/api/memory/docs":
            self._send_json(
                HTTPStatus.OK,
                {
                    "docs": db.list_historical_docs(),
                    "geminiConfigured": bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")),
                },
            )
            return

        if path.startswith("/api/memory/docs/") and path.endswith("/inputs"):
            doc = db.get_historical_doc(path.split("/")[4])
            if doc:
                self._send_json(HTTPStatus.OK, intake.review(doc, db.list_catalog(), fx.load()["rates"]))
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Ese documento ya no está en la Memoria."})
            return

        if path == "/api/memory/search":
            asked = {key: query.get(key, [""])[0] for key in ("q", "uom", "limit", "currency")}
            self._send_json(HTTPStatus.OK, _search_memory(
                asked["q"], asked["uom"], int(asked["limit"] or 20), asked["currency"]
            ))
            return

        if not path.startswith("/api/") and self._serve_static(path):
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def _serve_static(self, path: str) -> bool:
        """Sirve la interfaz compilada (dist/). Devuelve False si no existe."""
        if not DIST_DIR.exists():
            return False
        rel = path.lstrip("/") or "index.html"
        target = (DIST_DIR / rel).resolve()
        root = DIST_DIR.resolve()
        if target.is_file() and target.is_relative_to(root):
            ctype, _ = mimetypes.guess_type(str(target))
            # Lo de assets/ lleva una huella en el nombre: si cambia, cambia de nombre, así que el navegador puede guardarlo.
            keep = target.is_relative_to(root / "assets")
            headers = {"Cache-Control": "public, max-age=31536000, immutable" if keep else "no-cache"}
            self._send_bytes(HTTPStatus.OK, ctype or "application/octet-stream", target.read_bytes(), headers=headers)
            return True
        index_file = DIST_DIR / "index.html"
        if index_file.is_file():
            html, headers = index_file.read_bytes(), {"Cache-Control": "no-cache"}
            if path.startswith("/c/"):
                # La cotización de un cliente no se indexa en buscadores ni se filtra su enlace al salir de la página,
                # y al pegar el enlace en un chat la vista previa dice «Cotización», no la publicidad de ARCA.
                headers = {"X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"}
                html = PAGE_TITLE.sub("<title>Cotización</title>".encode("utf-8"), PAGE_DESCRIPTION.sub(b"", html))
            self._send_bytes(HTTPStatus.OK, "text/html; charset=utf-8", html, headers=headers)
            return True
        return False

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/api/auth/logout":
            self._send_json(HTTPStatus.OK, {"ok": True}, {"Set-Cookie": auth.clear_cookie(self._is_https())})
            return
        if path == "/api/auth/session":
            self._create_session()
            return

        if not self._authorized(admin=path == "/api/users") or not self._writable(path):
            return
        try:
            body = self._read_json_body()
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Invalid JSON: {exc}"})
            return

        if path == "/api/takeoff/analyze":
            self._takeoff_analyze(body)
            return

        if path == "/api/audit":
            if not isinstance(body.get("budget"), dict):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Falta el presupuesto."})
                return
            self._send_json(HTTPStatus.OK, audit.run(body["budget"], body.get("today")))
            return

        if path == "/api/users":
            email = auth.normalize_email(str(body.get("email") or ""))
            role = str(body.get("role") or "user")
            if not auth.EMAIL_RE.match(email):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Escribe un correo válido."})
                return
            if role not in auth.ROLES:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Rol no válido."})
                return
            if email in auth.env_admins():
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Esa cuenta ya es administradora desde el servidor."})
                return
            db.save_user(email, role, self.user.get("email") or self.user.get("name") or "")
            self._send_json(HTTPStatus.OK, {"users": auth.access_list()})
            return

        if path == "/api/budgets":
            revisions.stamp(body, self._author())
            try:
                saved = db.create_budget(body)
            except db.VersionConflict as conflict:
                self._send_conflict(conflict)
                return
            self._send_json(HTTPStatus.CREATED, compute_budget(saved))
            return

        if path.startswith("/api/budgets/"):
            parts = [p for p in path.split("/") if p]
            try:
                if self._post_budget_action(parts[2], parts[3:], body):
                    return
            except db.VersionConflict as conflict:
                self._send_conflict(conflict)
                return

        if path == "/api/catalog":
            self._send_json(HTTPStatus.CREATED, self._save_catalog_item(body))
            return

        if path == "/api/catalog/import-csv":
            try:
                rows = _catalog_rows(str(body.get("csv") or ""), str(body.get("currency") or "USD"))
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            imported = db.save_catalog_items(rows)
            self._send_json(HTTPStatus.OK, {"imported": imported, "count": len(imported)})
            return

        if path == "/api/catalog/batch":
            try:
                db.save_catalog_items(intake.prepare(body.get("items")))
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except LookupError as gone:
                error = f"No se guardó nada: alguien eliminó «{gone.args[0]}» del catálogo. Vuelve a abrir la revisión."
                self._send_json(HTTPStatus.CONFLICT, {"error": error})
            else:
                self._send_json(HTTPStatus.OK, {"items": db.list_catalog()})
            return

        if path == "/api/templates":
            saved = db.save_template(body)
            self._send_json(HTTPStatus.CREATED, saved)
            return

        if path == "/api/memory/extract":
            filename = str(body.get("filename") or "documento.xlsx")
            content_b64 = body.get("contentBase64") or ""
            try:
                raw_bytes = base64.b64decode(content_b64)
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Archivo base64 inválido: {exc}"})
                return
            try:
                extracted = ingest.extract_document(raw_bytes, filename)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                return
            self._send_json(HTTPStatus.OK, extracted)
            return

        if path == "/api/memory/docs":
            saved = db.save_historical_doc(body)
            self._send_json(HTTPStatus.CREATED, saved)
            return

        if path == "/api/memory/search":
            self._send_json(HTTPStatus.OK, _search_memory(
                str(body.get("query") or ""), str(body.get("uom") or ""), int(body.get("limit") or 20),
                str(body.get("currency") or ""),
            ))
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_PUT(self) -> None:
        if not self._authorized() or not self._writable():
            return
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        try:
            body = self._read_json_body()
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Invalid JSON: {exc}"})
            return

        if parsed.path == "/api/takeoff/rules":
            rules = str(body.get("rules") or "").strip()
            if len(rules) > takeoff.MAX_RULES:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Las reglas no pueden pasar de {takeoff.MAX_RULES} caracteres."})
                return
            who = (self.user or {}).get("email") or (self.user or {}).get("name") or ""
            db.set_setting(takeoff.RULES_KEY, rules, who)
            self._send_json(HTTPStatus.OK, takeoff.config(db.get_setting(takeoff.RULES_KEY)))
            return

        who = self._author_name()
        if parsed.path == "/api/company":
            self._send_json(HTTPStatus.OK, {"company": shares.save_company(body.get("company"), who)})
            return

        if parsed.path == "/api/fx-rates":
            try:
                self._send_json(HTTPStatus.OK, fx.save(body.get("rates"), who))
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "budgets":
            keep_previous = bool(body.pop("keepPrevious", False))
            try:
                saved = revisions.save(
                    parts[2], body, body.get("updatedAt"), author=self._author(), keep_previous=keep_previous
                )
            except db.VersionConflict as conflict:
                self._send_conflict(conflict)
                return
            self._send_json(HTTPStatus.OK, compute_budget(saved))
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "catalog":
            body["id"] = parts[2]
            self._send_json(HTTPStatus.OK, self._save_catalog_item(body))
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "templates":
            body["id"] = parts[2]
            saved = db.save_template(body)
            self._send_json(HTTPStatus.OK, saved)
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        is_users = len(parts) == 3 and parts[:2] == ["api", "users"]
        if not self._authorized(admin=is_users) or not self._writable():
            return

        if is_users:
            email = auth.normalize_email(unquote(parts[2]))
            if email in auth.env_admins():
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Los administradores del servidor se cambian en su configuración."})
                return
            if email == self.user.get("email"):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "No puedes quitarte el acceso a ti mismo."})
                return
            ok = db.delete_user(email)
            self._send_json(HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND, {"users": auth.access_list()})
            return
        if parts == ["api", "samples"]:
            self._send_json(HTTPStatus.OK, {"deleted": db.delete_samples()})
            return
        if len(parts) == 3 and parts[0] == "api":
            resource, item_id = parts[1], parts[2]
            if resource == "budgets":
                ok = db.delete_budget(item_id)
                self._send_json(HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND, {"deleted": ok})
                return
            if resource == "catalog":
                ok = db.delete_catalog_item(item_id)
                self._send_json(HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND, {"deleted": ok})
                return
            if resource == "templates":
                ok = db.delete_template(item_id)
                self._send_json(HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND, {"deleted": ok})
                return

        if len(parts) == 5 and parts[:2] == ["api", "budgets"] and parts[3] == "shares":
            shares.revoke(parts[2], parts[4])
            self._send_json(HTTPStatus.OK, {"shares": shares.list_for(parts[2])})
            return

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "memory" and parts[2] == "docs":
            ok = db.delete_historical_doc(parts[3])
            self._send_json(HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND, {"deleted": ok})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})


def run_server(port: int = 8000, host: str = "127.0.0.1") -> None:
    db.init_db()
    mode = auth_mode()
    if host not in ("127.0.0.1", "localhost", "::1") and mode == "open":
        print("AVISO: el servidor escucha fuera de este equipo sin acceso protegido; cualquiera en la red puede ver y editar.", flush=True)
    server = ThreadingHTTPServer((host, port), BudgetHandler)
    labels = {"google": "Google + lista de acceso", "password": "contrasena", "open": "sin proteccion (uso local)"}
    extra = ""
    if mode == "google" and auth.preview_origins():
        extra = f"; vista previa de AI Studio en solo lectura: {len(auth.preview_origins())} direcciones"
    print(f"ARCA server listening on http://{host}:{port} (acceso: {labels[mode]}{extra})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    run_server(int(os.environ.get("PORT", "8000")), os.environ.get("HOST", "127.0.0.1"))
