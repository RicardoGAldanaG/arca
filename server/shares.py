"""Enlaces de solo lectura para clientes.

Cada enlace muestra una revisión congelada, así que el cliente nunca ve un presupuesto a medio editar. La respuesta
pública se arma con una lista de campos permitidos: costos, márgenes, análisis de precios, notas internas, autores y
el nombre del enlace no salen del servidor.
"""

from __future__ import annotations
import json
import secrets
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import db
import revisions
from pricing import compute_budget

DAYS = (7, 30, 90)
COMPANY_SETTING = "company"
COMPANY_FIELDS = ("name", "tagline", "address", "email", "phone", "taxId")

QUOTE_FIELDS = (
    "code", "title", "clientName", "clientCompany", "clientEmail", "clientAddress", "currency", "issueDate",
    "validUntil", "discountType", "discountValue", "taxName", "taxRate", "taxIncluded", "notes", "terms", "surfaceM2",
    "advancePct",
)
SUMMARY_FIELDS = ("subtotalBeforeDiscount", "discountAmount", "netSubtotal", "taxableBase", "taxAmount", "grandTotal")
ITEM_FIELDS = ("id", "code", "name", "description", "uom", "quantity")
PRICE_FIELDS = ("unitPrice", "netUnitPrice", "lineSubtotal", "lineNetSubtotal")


def client_quote(budget: Dict[str, Any]) -> Dict[str, Any]:
    """Lo único del presupuesto (ya calculado) que puede ver un cliente."""
    return {
        **{k: budget.get(k) for k in QUOTE_FIELDS},
        "sections": [
            {
                "id": sec.get("id"),
                "title": sec.get("title"),
                "computed": {"subtotal": sec["computed"]["subtotal"]},
                "items": [
                    {
                        **{k: item.get(k) for k in ITEM_FIELDS},
                        "computed": {k: item["computed"][k] for k in PRICE_FIELDS if k in item["computed"]},
                    }
                    for item in sec.get("items", [])
                ],
            }
            for sec in budget.get("sections", [])
        ],
        "summary": {k: budget["summary"][k] for k in SUMMARY_FIELDS},
    }


def clean_company(raw: Any) -> Dict[str, str]:
    data = raw if isinstance(raw, dict) else {}
    return {k: str(data.get(k) or "").strip()[:200] for k in COMPANY_FIELDS}


def load_company() -> Optional[Dict[str, str]]:
    """Datos de la empresa que usa todo el equipo. None si nadie los ha capturado."""
    setting = db.get_setting(COMPANY_SETTING)
    return json.loads(setting["value"]) if setting else None


def save_company(raw: Any, who: str) -> Dict[str, str]:
    company = clean_company(raw)
    db.set_setting(COMPANY_SETTING, json.dumps(company, ensure_ascii=False), who)
    return company


def _state(row: sqlite3.Row) -> str:
    if row["revoked_at"]:
        return "revoked"
    return "active" if datetime.fromisoformat(row["expires_at"]) > datetime.now(timezone.utc) else "expired"


_SELECT = """SELECT s.*, r.number AS revision_number, r.source_version AS source_version, r.payload AS revision_payload
             FROM quote_shares s JOIN budget_revisions r ON r.id = s.revision_id"""


def _share(row: sqlite3.Row, current: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    # Solo cuenta como desactualizado si cambió algo de lo que ve el cliente: mover un costo interno sin tocar el
    # precio no amerita volver a compartir.
    outdated = False
    if current is not None and row["source_version"] != current["updatedAt"]:
        outdated = client_quote(json.loads(row["revision_payload"])) != client_quote(compute_budget(current))
    return {
        "id": row["id"],
        "token": row["token"],
        "label": row["label"],
        "state": _state(row),
        "outdated": outdated,
        "revisionId": row["revision_id"],
        "revisionNumber": row["revision_number"],
        "company": json.loads(row["company_json"]),
        "createdAt": row["created_at"],
        "createdByName": row["created_by_name"],
        "expiresAt": row["expires_at"],
        "viewCount": row["view_count"],
        "lastViewedAt": row["last_viewed_at"],
    }


def list_for(budget_id: str) -> List[Dict[str, Any]]:
    with db.get_conn() as conn:
        current = db.read_budget(conn, budget_id)
        rows = conn.execute(f"{_SELECT} WHERE s.budget_id = ? ORDER BY s.created_at DESC", (budget_id,)).fetchall()
    return [_share(r, current) for r in rows]


def create(
    budget_id: str, base_version: Optional[str], *, label: Any, days: int, company: Any, author: revisions.Author
) -> None:
    label = revisions.clean_label(label)
    with db.locked_budget(budget_id, base_version) as (conn, current):
        revision = revisions.freeze(conn, current, reason="shared", label=label, author=author)
        now = datetime.now(timezone.utc)
        who = author or {"email": "", "name": ""}
        conn.execute(
            """
            INSERT INTO quote_shares (id, budget_id, revision_id, token, label, company_json, created_at, created_by,
                                      created_by_name, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                f"lnk-{uuid.uuid4().hex[:12]}",
                budget_id,
                revision["id"],
                secrets.token_urlsafe(32),
                label,
                json.dumps(clean_company(company)),
                now.isoformat(),
                who["email"],
                who["name"],
                (now + timedelta(days=days)).isoformat(),
            ),
        )


def refresh(
    budget_id: str, share_id: str, base_version: Optional[str], *, company: Any, author: revisions.Author
) -> bool:
    """El mismo enlace pasa a mostrar el presupuesto como está ahora. False si el enlace no está vigente."""
    with db.locked_budget(budget_id, base_version) as (conn, current):
        row = conn.execute(
            "SELECT * FROM quote_shares WHERE id = ? AND budget_id = ?", (share_id, budget_id)
        ).fetchone()
        if not row or _state(row) != "active":
            return False
        revision = revisions.freeze(conn, current, reason="shared", label=row["label"], author=author)
        conn.execute(
            "UPDATE quote_shares SET revision_id = ?, company_json = ? WHERE id = ?",
            (revision["id"], json.dumps(clean_company(company)), share_id),
        )
        return True


def revoke(budget_id: str, share_id: str) -> bool:
    with db.get_conn() as conn:
        cur = conn.execute(
            "UPDATE quote_shares SET revoked_at = ? WHERE id = ? AND budget_id = ? AND revoked_at IS NULL",
            (db.utc_now(), share_id, budget_id),
        )
        return cur.rowcount > 0


def public_quote(token: str, *, count_view: bool) -> Tuple[int, Dict[str, Any]]:
    """Respuesta para quien abre el enlace: (código HTTP, cuerpo)."""
    with db.get_conn() as conn:
        row = conn.execute(f"{_SELECT} WHERE s.token = ?", (token,)).fetchone()
        if not row:
            return 404, {"error": "Este enlace no existe. Revisa que esté completo.", "state": "unknown"}
        company = json.loads(row["company_json"])
        state = _state(row)
        if state != "active":
            contact = {k: company.get(k, "") for k in ("name", "email", "phone")}
            reason = "Este enlace ya venció." if state == "expired" else "Este enlace ya no está disponible."
            return 410, {"error": reason, "state": state, "company": contact}
        if count_view:
            conn.execute(
                "UPDATE quote_shares SET view_count = view_count + 1, last_viewed_at = ? WHERE id = ?",
                (db.utc_now(), row["id"]),
            )
    return 200, {
        "company": company,
        "quote": client_quote(json.loads(row["revision_payload"])),
        "expiresAt": row["expires_at"],
    }
