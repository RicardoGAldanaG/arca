"""Revisiones: versiones congeladas de un presupuesto, y guardado que no pisa el trabajo de otra persona."""

from __future__ import annotations
import json
import sqlite3
import uuid
from typing import Any, Dict, List, Optional

import db
from pricing import compute_budget

MAX_LABEL = 120

# {"email", "name"} de quien hace el cambio, o None sin inicio de sesión con Google.
Author = Optional[Dict[str, str]]

_META = """id, budget_id, number, label, reason, status, currency, grand_total, margin_pct, item_count,
           source_version, created_at, created_by, created_by_name"""


def _meta(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "budgetId": row["budget_id"],
        "number": row["number"],
        "label": row["label"],
        "reason": row["reason"],
        "status": row["status"],
        "currency": row["currency"],
        "grandTotal": row["grand_total"],
        "marginPct": row["margin_pct"],
        "itemCount": row["item_count"],
        "sourceVersion": row["source_version"],
        "createdAt": row["created_at"],
        "createdBy": row["created_by"],
        "createdByName": row["created_by_name"],
    }


def clean_label(raw: Any) -> str:
    return " ".join(str(raw or "").split())[:MAX_LABEL]


def stamp(budget: Dict[str, Any], author: Author) -> None:
    """Anota quién guarda. Sin sesión de Google se conserva lo que ya traía."""
    budget.pop("updatedVia", None)
    if author:
        budget["updatedBy"], budget["updatedByName"] = author["email"], author["name"]


def freeze(
    conn: sqlite3.Connection, budget: Dict[str, Any], *, reason: str, label: str = "", author: Author = None
) -> Dict[str, Any]:
    """Congela el presupuesto tal como está guardado, con los totales ya calculados: así la revisión sigue diciendo
    lo mismo aunque después cambie la forma de calcular.

    Las que ARCA guarda sola reutilizan la revisión que ya exista de ese mismo guardado, para no llenar la lista de
    copias iguales. Las que pide una persona siempre se crean."""
    if reason != "manual":
        same = conn.execute(
            f"SELECT {_META} FROM budget_revisions WHERE budget_id = ? AND source_version = ? ORDER BY number DESC",
            (budget["id"], budget["updatedAt"]),
        ).fetchone()
        if same:
            return _meta(same)

    computed = compute_budget(budget)
    summary = computed["summary"]
    number = conn.execute(
        "SELECT COALESCE(MAX(number), 0) + 1 FROM budget_revisions WHERE budget_id = ?", (budget["id"],)
    ).fetchone()[0]
    revision_id = f"rev-{uuid.uuid4().hex[:12]}"
    who = author or {"email": "", "name": ""}
    conn.execute(
        """
        INSERT INTO budget_revisions (id, budget_id, number, label, reason, status, currency, grand_total, margin_pct,
                                      item_count, source_version, payload, created_at, created_by, created_by_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            revision_id,
            budget["id"],
            number,
            clean_label(label),
            reason,
            budget.get("status") or "draft",
            budget.get("currency") or "USD",
            summary["grandTotal"],
            summary["grossMarginPct"],
            summary["itemCount"],
            budget["updatedAt"],
            json.dumps(computed),
            db.utc_now(),
            who["email"],
            who["name"],
        ),
    )
    return _meta(conn.execute(f"SELECT {_META} FROM budget_revisions WHERE id = ?", (revision_id,)).fetchone())


def save(
    budget_id: str, body: Dict[str, Any], base_version: Optional[str], *, author: Author, keep_previous: bool = False
) -> Dict[str, Any]:
    """Guarda los cambios si nadie más guardó mientras tanto; si no, lanza db.VersionConflict.

    ``keep_previous`` es para reemplazar a sabiendas lo que guardó otra persona: antes lo deja como revisión."""
    with db.locked_budget(budget_id, base_version) as (conn, current):
        if keep_previous:
            whose = current.get("updatedByName") or current.get("updatedBy")
            freeze(conn, current, reason="overwritten", label=f"Versión de {whose}" if whose else "", author=author)
        body["id"] = budget_id
        stamp(body, author)
        return db.write_budget(conn, body)


def list_for(budget_id: str) -> List[Dict[str, Any]]:
    with db.get_conn() as conn:
        rows = conn.execute(
            f"SELECT {_META} FROM budget_revisions WHERE budget_id = ? ORDER BY number DESC", (budget_id,)
        ).fetchall()
    return [_meta(r) for r in rows]


def get(budget_id: str, revision_id: str) -> Optional[Dict[str, Any]]:
    """La revisión con el presupuesto completo que congeló, para compararlo."""
    with db.get_conn() as conn:
        row = conn.execute(
            f"SELECT {_META}, payload FROM budget_revisions WHERE id = ? AND budget_id = ?", (revision_id, budget_id)
        ).fetchone()
    return {**_meta(row), "budget": json.loads(row["payload"])} if row else None


def create(budget_id: str, base_version: Optional[str], *, label: Any, author: Author) -> Dict[str, Any]:
    with db.locked_budget(budget_id, base_version) as (conn, current):
        return freeze(conn, current, reason="manual", label=clean_label(label), author=author)


def restore(
    budget_id: str, revision_id: str, base_version: Optional[str], *, author: Author
) -> Optional[Dict[str, Any]]:
    """Deja el presupuesto como estaba en la revisión y congela antes lo que había, para poder volver."""
    with db.locked_budget(budget_id, base_version) as (conn, current):
        row = conn.execute(
            "SELECT number, payload FROM budget_revisions WHERE id = ? AND budget_id = ?", (revision_id, budget_id)
        ).fetchone()
        if not row:
            return None
        freeze(conn, current, reason="before_restore", label=f"Antes de volver a la revisión {row['number']}", author=author)
        restored = json.loads(row["payload"])
        restored["id"] = budget_id
        stamp(restored, author)
        return db.write_budget(conn, restored)
