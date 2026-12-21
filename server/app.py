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
from typing import Any, Dict, Optional
from urllib.parse import parse_qs, urlparse

SERVER_DIR = Path(__file__).resolve().parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

import db
import ingest
import rag
from pricing import compute_budget, round_money
from xlsx_export import build_budget_xlsx

DIST_DIR = SERVER_DIR.parent / "dist"

# Acceso protegido con contraseña (HTTP Basic). Sin ARCA_PASSWORD el servidor queda abierto,
# lo cual solo es aceptable en uso local (127.0.0.1). En producción siempre se define.
AUTH_USER = os.environ.get("ARCA_USER", "arca")
AUTH_PASSWORD = os.environ.get("ARCA_PASSWORD", "")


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
        # Keep server logs concise
        sys.stderr.write(f"[api] {self.address_string()} - {format % args}\n")

    def _authorized(self) -> bool:
        """Valida HTTP Basic cuando hay contraseña configurada; si falla, responde 401."""
        if not AUTH_PASSWORD:
            return True
        header = self.headers.get("Authorization", "")
        if header.startswith("Basic "):
            try:
                user, _, password = base64.b64decode(header[6:]).decode("utf-8").partition(":")
            except (ValueError, UnicodeDecodeError):
                user, password = "", ""
            ok_user = hmac.compare_digest(user.encode(), AUTH_USER.encode())
            ok_pass = hmac.compare_digest(password.encode(), AUTH_PASSWORD.encode())
            if ok_user and ok_pass:
                return True
            time.sleep(1)  # frena intentos de fuerza bruta
        body = b"Se requiere usuario y contrasena."
        self.send_response(HTTPStatus.UNAUTHORIZED)
        self.send_header("WWW-Authenticate", 'Basic realm="ARCA", charset="UTF-8"')
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        return False

    def _send_cors_headers(self) -> None:
        # Con contraseña (producción) la app se sirve desde el mismo origen: no se habilita CORS.
        if AUTH_PASSWORD:
            return
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, status: int, data: Any) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, status: int, content_type: str, data: bytes, filename: Optional[str] = None) -> None:
        self.send_response(status)
        self._send_cors_headers()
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
        if length > 10 * 1024 * 1024:
            raise ValueError("Payload demasiado grande (máximo 10 MB)")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self) -> None:
        if not self._authorized():
            return
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json(HTTPStatus.OK, {"status": "ok"})
            return

        if path == "/api/budgets":
            budgets = [compute_budget(b) for b in db.list_budgets()]
            self._send_json(HTTPStatus.OK, {"budgets": budgets})
            return

        if path.startswith("/api/budgets/"):
            parts = [p for p in path.split("/") if p]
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

        if path == "/api/memory/search":
            q_str = query.get("q", [""])[0]
            uom_str = query.get("uom", [""])[0]
            limit = min(50, max(1, int(query.get("limit", ["20"])[0] or 20)))
            budgets = [compute_budget(b) for b in db.list_budgets()]
            res = rag.search_memory(
                query=q_str,
                historical_items=db.list_historical_items(),
                budgets=budgets,
                templates=db.list_templates(),
                catalog=db.list_catalog(),
                limit=limit,
                uom_filter=uom_str,
            )
            self._send_json(HTTPStatus.OK, res)
            return

        # Serve static frontend if built
        if not path.startswith("/api/") and DIST_DIR.exists():
            rel = path.lstrip("/") or "index.html"
            target = (DIST_DIR / rel).resolve()
            if target.is_file() and str(target).startswith(str(DIST_DIR.resolve())):
                ctype, _ = mimetypes.guess_type(str(target))
                self._send_bytes(HTTPStatus.OK, ctype or "application/octet-stream", target.read_bytes())
                return
            index_file = DIST_DIR / "index.html"
            if index_file.is_file():
                self._send_bytes(HTTPStatus.OK, "text/html; charset=utf-8", index_file.read_bytes())
                return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_POST(self) -> None:
        if not self._authorized():
            return
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            body = self._read_json_body()
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Invalid JSON: {exc}"})
            return

        if path == "/api/budgets":
            saved = db.save_budget(body)
            self._send_json(HTTPStatus.CREATED, compute_budget(saved))
            return

        if path == "/api/catalog":
            sync = bool(body.pop("syncBudgets", False))
            saved = db.save_catalog_item(body, sync_budgets=sync)
            self._send_json(HTTPStatus.CREATED, saved)
            return

        if path == "/api/catalog/import-csv":
            csv_text = body.get("csv", "")
            reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
            imported = []
            for row in reader:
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
                saved = db.save_catalog_item(
                    {
                        "code": norm.get("code", ""),
                        "name": name,
                        "category": cat,
                        "domain": (norm.get("domain") or "general").lower(),
                        "uom": norm.get("uom") or "unit",
                        "unitCost": unit_cost,
                        "supplier": norm.get("supplier", ""),
                        "notes": norm.get("notes", ""),
                    }
                )
                imported.append(saved)
            self._send_json(HTTPStatus.OK, {"imported": imported, "count": len(imported)})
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
            q_str = str(body.get("query") or "")
            uom_str = str(body.get("uom") or "")
            limit = min(50, max(1, int(body.get("limit") or 20)))
            budgets = [compute_budget(b) for b in db.list_budgets()]
            res = rag.search_memory(
                query=q_str,
                historical_items=db.list_historical_items(),
                budgets=budgets,
                templates=db.list_templates(),
                catalog=db.list_catalog(),
                limit=limit,
                uom_filter=uom_str,
            )
            self._send_json(HTTPStatus.OK, res)
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_PUT(self) -> None:
        if not self._authorized():
            return
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        try:
            body = self._read_json_body()
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"Invalid JSON: {exc}"})
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "budgets":
            body["id"] = parts[2]
            saved = db.save_budget(body)
            self._send_json(HTTPStatus.OK, compute_budget(saved))
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "catalog":
            body["id"] = parts[2]
            sync = bool(body.pop("syncBudgets", False))
            saved = db.save_catalog_item(body, sync_budgets=sync)
            self._send_json(HTTPStatus.OK, saved)
            return

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "templates":
            body["id"] = parts[2]
            saved = db.save_template(body)
            self._send_json(HTTPStatus.OK, saved)
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def do_DELETE(self) -> None:
        if not self._authorized():
            return
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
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

        if len(parts) == 4 and parts[0] == "api" and parts[1] == "memory" and parts[2] == "docs":
            ok = db.delete_historical_doc(parts[3])
            self._send_json(HTTPStatus.OK if ok else HTTPStatus.NOT_FOUND, {"deleted": ok})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})


def run_server(port: int = 8000, host: str = "127.0.0.1") -> None:
    db.init_db()
    if host not in ("127.0.0.1", "localhost", "::1") and not AUTH_PASSWORD:
        print("AVISO: el servidor escucha fuera de este equipo sin ARCA_PASSWORD; cualquiera en la red puede ver y editar.", flush=True)
    server = ThreadingHTTPServer((host, port), BudgetHandler)
    print(f"ARCA server listening on http://{host}:{port} (contrasena {'activa' if AUTH_PASSWORD else 'desactivada'})", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    run_server(int(os.environ.get("PORT", "8000")), os.environ.get("HOST", "127.0.0.1"))
