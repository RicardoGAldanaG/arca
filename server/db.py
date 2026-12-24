"""Capa de persistencia SQLite y datos semilla en español para ARCA."""

from __future__ import annotations
import json
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Set, Tuple

from pricing import convert_cost

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
# UPA_DB_PATH permite usar otra base de datos (p. ej. una temporal en los tests).
DB_PATH = Path(os.environ.get("UPA_DB_PATH") or DATA_DIR / "upa_budgets.db")

# Ejemplos agregados después de la primera versión: se insertan una vez en bases existentes.
ADDED_SEED_BUDGETS = {"bdg-interiors-01"}

#: Folio sin número («COT», «IMP»): el servidor le pone el que sigue.
_SERIES = re.compile(r"^[A-Z]{2,6}$")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS budgets (
                id TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                title TEXT NOT NULL,
                domain TEXT NOT NULL,
                status TEXT NOT NULL,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS catalog_resources (
                id TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                domain TEXT NOT NULL,
                uom TEXT NOT NULL,
                unit_cost REAL NOT NULL,
                currency TEXT NOT NULL DEFAULT 'USD',
                supplier TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS seed_log (
                id TEXT PRIMARY KEY
            );

            CREATE TABLE IF NOT EXISTS upa_templates (
                id TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                name TEXT NOT NULL,
                domain TEXT NOT NULL,
                uom TEXT NOT NULL,
                description TEXT DEFAULT '',
                components_json TEXT NOT NULL,
                currency TEXT NOT NULL DEFAULT 'USD',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS historical_docs (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                source_type TEXT NOT NULL,
                title TEXT NOT NULL,
                client TEXT DEFAULT '',
                domain TEXT DEFAULT 'general',
                currency TEXT DEFAULT 'USD',
                surface_m2 REAL,
                grand_total REAL DEFAULT 0,
                extractor TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS historical_items (
                id TEXT PRIMARY KEY,
                doc_id TEXT NOT NULL,
                section_title TEXT DEFAULT '',
                code TEXT DEFAULT '',
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                uom TEXT DEFAULT 'unidad',
                quantity REAL DEFAULT 1,
                unit_cost REAL DEFAULT 0,
                cost_estimated INTEGER,
                unit_price REAL DEFAULT 0,
                net_unit_price REAL,
                line_total REAL DEFAULT 0,
                components_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                FOREIGN KEY (doc_id) REFERENCES historical_docs(id) ON DELETE CASCADE
            );

            -- Lista de acceso para el inicio de sesión con Google. added_by = 'env' marca a los
            -- administradores definidos en ARCA_ADMINS (solo valen mientras sigan ahí).
            CREATE TABLE IF NOT EXISTS users (
                email TEXT PRIMARY KEY,
                role TEXT NOT NULL DEFAULT 'user',
                name TEXT DEFAULT '',
                picture TEXT DEFAULT '',
                added_by TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                last_login TEXT
            );

            -- Ajustes compartidos del equipo (por ejemplo, las reglas del asistente de cuantificación).
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                updated_by TEXT DEFAULT ''
            );

            -- Versiones congeladas de un presupuesto, con sus totales ya calculados. reason: 'manual' (la pidió
            -- alguien) o la que ARCA guarda sola: 'shared', 'before_restore' y 'overwritten'.
            CREATE TABLE IF NOT EXISTS budget_revisions (
                id TEXT PRIMARY KEY,
                budget_id TEXT NOT NULL,
                number INTEGER NOT NULL,
                label TEXT NOT NULL DEFAULT '',
                reason TEXT NOT NULL DEFAULT 'manual',
                status TEXT NOT NULL DEFAULT 'draft',
                currency TEXT NOT NULL DEFAULT 'USD',
                grand_total REAL NOT NULL DEFAULT 0,
                margin_pct REAL NOT NULL DEFAULT 0,
                item_count INTEGER NOT NULL DEFAULT 0,
                source_version TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at TEXT NOT NULL,
                created_by TEXT NOT NULL DEFAULT '',
                created_by_name TEXT NOT NULL DEFAULT '',
                UNIQUE (budget_id, number)
            );

            -- Enlaces de solo lectura para clientes. Cada uno muestra una versión congelada: lo que se siga
            -- editando no le aparece al cliente hasta que alguien actualiza el enlace.
            CREATE TABLE IF NOT EXISTS quote_shares (
                id TEXT PRIMARY KEY,
                budget_id TEXT NOT NULL,
                revision_id TEXT NOT NULL,
                token TEXT NOT NULL UNIQUE,
                label TEXT NOT NULL DEFAULT '',
                company_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                created_by TEXT NOT NULL DEFAULT '',
                created_by_name TEXT NOT NULL DEFAULT '',
                expires_at TEXT NOT NULL,
                revoked_at TEXT,
                view_count INTEGER NOT NULL DEFAULT 0,
                last_viewed_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_quote_shares_budget ON quote_shares (budget_id);

            -- Revisiones de precios hechas con IA: cuestan saldo, así que se guarda el resultado.
            CREATE TABLE IF NOT EXISTS budget_audits (
                id TEXT PRIMARY KEY,
                budget_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at TEXT NOT NULL,
                created_by_name TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_budget_audits_budget ON budget_audits (budget_id);
            """
        )
        # El catálogo y las plantillas nacieron sin moneda, y la pantalla mostraba sus precios en dólares: eso son.
        _add_column(conn, "catalog_resources", "currency", "TEXT NOT NULL DEFAULT 'USD'")
        _add_column(conn, "upa_templates", "currency", "TEXT NOT NULL DEFAULT 'USD'")
        # Si el costo se supuso a partir del precio. Queda vacío en lo que se indexó antes de anotarlo.
        _add_column(conn, "historical_items", "cost_estimated", "INTEGER")
        _move_auto_notes(conn)
    seed_if_empty()


def _add_column(conn: sqlite3.Connection, table: str, column: str, kind: str) -> None:
    """Agrega la columna a una base que ya existía sin ella."""
    if column not in {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")


# Textos que ARCA escribía sola en la descripción de una partida o en las notas del presupuesto para recordar de
# dónde salió un precio. Nombran otros proyectos y clientes, y la cotización muestra esos dos campos.
_AUTO_REFERENCE = re.compile(r"(?:^| · )((?:Precio de referencia|Referencia): .+|Sin precio: captura el costo\.)$")
_AUTO_IMPORT = re.compile(r"^Importado desde .+ \(.+\)$")


def split_auto_reference(text: str, doc_names: Set[str]) -> Tuple[str, str]:
    """Separa lo que escribió una persona de la referencia automática: (descripción, nota interna)."""
    kept, notes = [], []
    for line in str(text or "").split("\n"):
        match = _AUTO_REFERENCE.search(line)
        if match:
            label = match.group(1).removeprefix("Referencia: ")
            # «Referencia: plano A-101» la pudo escribir una persona para el cliente: solo se mueve si nombra otro
            # presupuesto, una plantilla, un insumo o un documento de la Memoria.
            if label == match.group(1) or " · " in label or label in doc_names or re.search(r"\.(pdf|xlsx?|csv)$", label, re.I):
                notes.append(match.group(1))
                line = line[: match.start()]
        kept.append(line)
    return "\n".join(kept).strip(), " · ".join(notes)


def _move_auto_notes(conn: sqlite3.Connection) -> None:
    """Pasa esos textos a la nota interna en lo ya guardado. Corre una sola vez y no cuenta como edición de nadie."""
    if conn.execute("SELECT 1 FROM seed_log WHERE id = 'notas-internas'").fetchone():
        return
    docs = conn.execute("SELECT filename AS name FROM historical_docs UNION SELECT title FROM historical_docs")
    doc_names = {"Documento histórico"} | {r["name"] for r in docs}
    for row in conn.execute("SELECT id, payload FROM budgets").fetchall():
        budget = json.loads(row["payload"])
        changed = False
        for section in budget.get("sections", []):
            for item in section.get("items", []):
                description, note = split_auto_reference(item.get("description"), doc_names)
                if note:
                    item["description"], item["internalNote"] = description, note
                    changed = True
        lines = str(budget.get("notes") or "").split("\n")
        imported = [line for line in lines if _AUTO_IMPORT.match(line.strip())]
        if imported:
            budget["notes"] = "\n".join(line for line in lines if line not in imported).strip()
            budget["internalNotes"] = "\n".join(imported)
            changed = True
        if changed:
            conn.execute("UPDATE budgets SET payload = ? WHERE id = ?", (json.dumps(budget), row["id"]))
    conn.execute("INSERT INTO seed_log (id) VALUES ('notas-internas')")


def _seed_catalog() -> List[Dict[str, Any]]:
    return [
        # Materiales de construcción
        {"id": "res-mat-cement", "code": "MAT-001", "name": "Cemento Portland Tipo I (bulto 50 kg)", "category": "material", "domain": "construction", "uom": "bulto", "unit_cost": 9.80, "supplier": "BuildCore Suministros", "notes": "Bulto de 50 kg"},
        {"id": "res-mat-sand", "code": "MAT-002", "name": "Arena de Río Lavada", "category": "material", "domain": "construction", "uom": "m3", "unit_cost": 34.00, "supplier": "Agregados del Norte", "notes": "Agregado fino limpio"},
        {"id": "res-mat-gravel", "code": "MAT-003", "name": "Grava Triturada 3/4\"", "category": "material", "domain": "construction", "uom": "m3", "unit_cost": 38.50, "supplier": "Agregados del Norte", "notes": "Piedra triturada 3/4\""},
        {"id": "res-mat-rebar", "code": "MAT-004", "name": "Varilla Corrugada de Acero #4 (1/2\")", "category": "material", "domain": "construction", "uom": "kg", "unit_cost": 1.35, "supplier": "MetroAcero", "notes": "Grado 60"},
        {"id": "res-mat-drywall", "code": "MAT-005", "name": "Panel de Yeso 1/2\" (1.22x2.44m)", "category": "material", "domain": "construction", "uom": "hoja", "unit_cost": 13.50, "supplier": "BuildCore Suministros", "notes": "Placa estándar interior"},
        {"id": "res-mat-stud", "code": "MAT-006", "name": "Poste Metálico Galvanizado 3-5/8\" (3m)", "category": "material", "domain": "construction", "uom": "pza", "unit_cost": 6.40, "supplier": "MetroAcero", "notes": "Calibre 20"},
        {"id": "res-mat-tile", "code": "MAT-007", "name": "Piso Porcelánico 60x60cm", "category": "material", "domain": "construction", "uom": "m2", "unit_cost": 22.00, "supplier": "Cerámica Pro", "notes": "Tráfico comercial mate"},
        {"id": "res-mat-mortar", "code": "MAT-008", "name": "Adhesivo Pega-Porcelanato (20 kg)", "category": "material", "domain": "construction", "uom": "bulto", "unit_cost": 14.20, "supplier": "Cerámica Pro", "notes": "Mortero adhesivo flexible"},
        # Materiales de manufactura
        {"id": "res-mat-steel-sheet", "code": "MFG-M01", "name": "Lámina de Acero Rolado en Frío Cal. 14", "category": "material", "domain": "manufacturing", "uom": "kg", "unit_cost": 2.15, "supplier": "Apex Metales", "notes": "ASTM A1008"},
        {"id": "res-mat-tube", "code": "MFG-M02", "name": "Perfil Tubular Cuadrado 40x40x2mm", "category": "material", "domain": "manufacturing", "uom": "m", "unit_cost": 7.80, "supplier": "Apex Metales", "notes": "Tubo estructural"},
        {"id": "res-mat-powder", "code": "MFG-M03", "name": "Pintura Electrostática en Polvo (Negro Mate)", "category": "material", "domain": "manufacturing", "uom": "kg", "unit_cost": 18.50, "supplier": "AcabadosTech", "notes": "Poliéster TGIC"},
        {"id": "res-mat-fasteners", "code": "MFG-M04", "name": "Kit de Tornillería Inoxidable M8", "category": "material", "domain": "manufacturing", "uom": "juego", "unit_cost": 4.25, "supplier": "FijaTodo", "notes": "Pernos, rondanas y tuercas"},
        {"id": "res-mat-laminate", "code": "MFG-M05", "name": "Cubierta Compacta HPL 18mm", "category": "material", "domain": "manufacturing", "uom": "m2", "unit_cost": 54.00, "supplier": "SuperficiesLab", "notes": "Núcleo fenólico alta densidad"},
        # Mano de obra
        {"id": "res-lab-mason", "code": "MO-001", "name": "Oficial Albañil / Acabados", "category": "labor", "domain": "construction", "uom": "hr", "unit_cost": 24.00, "supplier": "Cuadrilla Interna", "notes": "Salario real integrado"},
        {"id": "res-lab-helper", "code": "MO-002", "name": "Ayudante General de Obra", "category": "labor", "domain": "construction", "uom": "hr", "unit_cost": 14.50, "supplier": "Cuadrilla Interna", "notes": "Salario real integrado"},
        {"id": "res-lab-installer", "code": "MO-003", "name": "Especialista en Tablaroca y Acabados", "category": "labor", "domain": "construction", "uom": "hr", "unit_cost": 26.00, "supplier": "Cuadrilla Interna", "notes": "Salario real integrado"},
        {"id": "res-lab-welder", "code": "MO-M01", "name": "Soldador Certificado MIG/TIG", "category": "labor", "domain": "manufacturing", "uom": "hr", "unit_cost": 28.50, "supplier": "Planta de Producción", "notes": "Incluye prestaciones"},
        {"id": "res-lab-assembler", "code": "MO-M02", "name": "Técnico de Ensamble Mecánico", "category": "labor", "domain": "manufacturing", "uom": "hr", "unit_cost": 21.00, "supplier": "Planta de Producción", "notes": "Incluye prestaciones"},
        {"id": "res-lab-engineer", "code": "MO-S01", "name": "Arquitecto Senior de Soluciones", "category": "labor", "domain": "services", "uom": "hr", "unit_cost": 95.00, "supplier": "Equipo Consultor", "notes": "Costo interno cargado"},
        {"id": "res-lab-devops", "code": "MO-S02", "name": "Ingeniero Cloud & DevOps", "category": "labor", "domain": "services", "uom": "hr", "unit_cost": 72.00, "supplier": "Equipo de Entrega", "notes": "Costo interno cargado"},
        # Maquinaria y Equipos
        {"id": "res-eq-mixer", "code": "EQP-001", "name": "Revolvedora de Concreto 1 Saco y Vibrador", "category": "equipment", "domain": "construction", "uom": "hr", "unit_cost": 16.00, "supplier": "Flota de Obra", "notes": "Combustible + depreciación"},
        {"id": "res-eq-scaffold", "code": "EQP-002", "name": "Andamio Rodante y Nivel Láser", "category": "equipment", "domain": "construction", "uom": "hr", "unit_cost": 5.50, "supplier": "Flota de Obra", "notes": "Tarifa horaria de equipo"},
        {"id": "res-eq-laser", "code": "EQP-M01", "name": "Cortadora Láser de Fibra (4 kW)", "category": "equipment", "domain": "manufacturing", "uom": "hr", "unit_cost": 65.00, "supplier": "Centro de Maquinado", "notes": "Costo hora-máquina"},
        {"id": "res-eq-booth", "code": "EQP-M02", "name": "Horno de Curado y Cabina de Pintura", "category": "equipment", "domain": "manufacturing", "uom": "hr", "unit_cost": 32.00, "supplier": "Centro de Maquinado", "notes": "Energía + amortización"},
        # Subcontratos / Otros Directos
        {"id": "res-sub-haul", "code": "SUB-001", "name": "Acarreo y Retiro de Escombro en Camión", "category": "subcontract", "domain": "construction", "uom": "viaje", "unit_cost": 185.00, "supplier": "Logística Limpia", "notes": "Camión volteo 12 m3"},
        {"id": "res-sub-cloud", "code": "SUB-S01", "name": "Entorno Cloud de Pruebas y Auditoría de Seguridad", "category": "subcontract", "domain": "services", "uom": "unidad", "unit_cost": 450.00, "supplier": "Socio SecurOps", "notes": "Prueba de penetración externa"},
    ]


def _seed_templates() -> List[Dict[str, Any]]:
    return [
        {
            "id": "tpl-slab-concrete",
            "code": "PLT-CON-01",
            "name": "Losa de Concreto Armado (f'c=210 kg/cm2, e=12cm)",
            "domain": "construction",
            "uom": "m2",
            "description": "Losa de 12 cm reforzada con varilla #4, incluye concreto hecho en obra, vaciado y vibrado.",
            "components": [
                {"id": "c1", "category": "material", "catalogItemId": "res-mat-cement", "code": "MAT-001", "name": "Cemento Portland Tipo I (bulto 50 kg)", "uom": "bulto", "quantity": 0.84, "wastePct": 3, "unitCost": 9.80},
                {"id": "c2", "category": "material", "catalogItemId": "res-mat-sand", "code": "MAT-002", "name": "Arena de Río Lavada", "uom": "m3", "quantity": 0.065, "wastePct": 5, "unitCost": 34.00},
                {"id": "c3", "category": "material", "catalogItemId": "res-mat-gravel", "code": "MAT-003", "name": "Grava Triturada 3/4\"", "uom": "m3", "quantity": 0.085, "wastePct": 5, "unitCost": 38.50},
                {"id": "c4", "category": "material", "catalogItemId": "res-mat-rebar", "code": "MAT-004", "name": "Varilla Corrugada de Acero #4 (1/2\")", "uom": "kg", "quantity": 6.2, "wastePct": 4, "unitCost": 1.35},
                {"id": "c5", "category": "labor", "catalogItemId": "res-lab-mason", "code": "MO-001", "name": "Oficial Albañil / Acabados", "uom": "hr", "quantity": 0.35, "wastePct": 0, "unitCost": 24.00},
                {"id": "c6", "category": "labor", "catalogItemId": "res-lab-helper", "code": "MO-002", "name": "Ayudante General de Obra", "uom": "hr", "quantity": 0.65, "wastePct": 0, "unitCost": 14.50},
                {"id": "c7", "category": "equipment", "catalogItemId": "res-eq-mixer", "code": "EQP-001", "name": "Revolvedora de Concreto 1 Saco y Vibrador", "uom": "hr", "quantity": 0.18, "wastePct": 0, "unitCost": 16.00},
            ],
        },
        {
            "id": "tpl-drywall",
            "code": "PLT-CON-02",
            "name": "Muro Divisorio de Tablaroca Doble Cara",
            "domain": "construction",
            "uom": "m2",
            "description": "Bastidor metálico galvanizado con placa de yeso 1/2\" en ambas caras, encintado y resanado.",
            "components": [
                {"id": "c1", "category": "material", "catalogItemId": "res-mat-drywall", "code": "MAT-005", "name": "Panel de Yeso 1/2\" (1.22x2.44m)", "uom": "hoja", "quantity": 0.67, "wastePct": 8, "unitCost": 13.50},
                {"id": "c2", "category": "material", "catalogItemId": "res-mat-stud", "code": "MAT-006", "name": "Poste Metálico Galvanizado 3-5/8\" (3m)", "uom": "pza", "quantity": 0.85, "wastePct": 5, "unitCost": 6.40},
                {"id": "c3", "category": "labor", "catalogItemId": "res-lab-installer", "code": "MO-003", "name": "Especialista en Tablaroca y Acabados", "uom": "hr", "quantity": 0.55, "wastePct": 0, "unitCost": 26.00},
                {"id": "c4", "category": "labor", "catalogItemId": "res-lab-helper", "code": "MO-002", "name": "Ayudante General de Obra", "uom": "hr", "quantity": 0.30, "wastePct": 0, "unitCost": 14.50},
                {"id": "c5", "category": "equipment", "catalogItemId": "res-eq-scaffold", "code": "EQP-002", "name": "Andamio Rodante y Nivel Láser", "uom": "hr", "quantity": 0.30, "wastePct": 0, "unitCost": 5.50},
            ],
        },
        {
            "id": "tpl-tile-floor",
            "code": "PLT-CON-03",
            "name": "Suministro y Colocación de Piso Porcelánico 60x60cm",
            "domain": "construction",
            "uom": "m2",
            "description": "Instalación de loseta porcelánica comercial asentada con adhesivo polimérico.",
            "components": [
                {"id": "c1", "category": "material", "catalogItemId": "res-mat-tile", "code": "MAT-007", "name": "Piso Porcelánico 60x60cm", "uom": "m2", "quantity": 1.0, "wastePct": 7, "unitCost": 22.00},
                {"id": "c2", "category": "material", "catalogItemId": "res-mat-mortar", "code": "MAT-008", "name": "Adhesivo Pega-Porcelanato (20 kg)", "uom": "bulto", "quantity": 0.25, "wastePct": 5, "unitCost": 14.20},
                {"id": "c3", "category": "labor", "catalogItemId": "res-lab-mason", "code": "MO-001", "name": "Oficial Albañil / Acabados", "uom": "hr", "quantity": 0.60, "wastePct": 0, "unitCost": 24.00},
                {"id": "c4", "category": "labor", "catalogItemId": "res-lab-helper", "code": "MO-002", "name": "Ayudante General de Obra", "uom": "hr", "quantity": 0.40, "wastePct": 0, "unitCost": 14.50},
            ],
        },
        {
            "id": "tpl-mfg-workstation",
            "code": "PLT-MFG-01",
            "name": "Estación de Trabajo Modular en Acero Soldado",
            "domain": "manufacturing",
            "uom": "unidad",
            "description": "Soportes en corte láser, estructura tubular soldada, pintura electrostática y cubierta HPL.",
            "components": [
                {"id": "c1", "category": "material", "catalogItemId": "res-mat-tube", "code": "MFG-M02", "name": "Perfil Tubular Cuadrado 40x40x2mm", "uom": "m", "quantity": 8.4, "wastePct": 6, "unitCost": 7.80},
                {"id": "c2", "category": "material", "catalogItemId": "res-mat-steel-sheet", "code": "MFG-M01", "name": "Lámina de Acero Rolado en Frío Cal. 14", "uom": "kg", "quantity": 6.5, "wastePct": 8, "unitCost": 2.15},
                {"id": "c3", "category": "material", "catalogItemId": "res-mat-powder", "code": "MFG-M03", "name": "Pintura Electrostática en Polvo (Negro Mate)", "uom": "kg", "quantity": 0.45, "wastePct": 12, "unitCost": 18.50},
                {"id": "c4", "category": "material", "catalogItemId": "res-mat-laminate", "code": "MFG-M05", "name": "Cubierta Compacta HPL 18mm", "uom": "m2", "quantity": 1.28, "wastePct": 5, "unitCost": 54.00},
                {"id": "c5", "category": "material", "catalogItemId": "res-mat-fasteners", "code": "MFG-M04", "name": "Kit de Tornillería Inoxidable M8", "uom": "juego", "quantity": 1.0, "wastePct": 2, "unitCost": 4.25},
                {"id": "c6", "category": "labor", "catalogItemId": "res-lab-welder", "code": "MO-M01", "name": "Soldador Certificado MIG/TIG", "uom": "hr", "quantity": 1.8, "wastePct": 0, "unitCost": 28.50},
                {"id": "c7", "category": "labor", "catalogItemId": "res-lab-assembler", "code": "MO-M02", "name": "Técnico de Ensamble Mecánico", "uom": "hr", "quantity": 1.2, "wastePct": 0, "unitCost": 21.00},
                {"id": "c8", "category": "equipment", "catalogItemId": "res-eq-laser", "code": "EQP-M01", "name": "Cortadora Láser de Fibra (4 kW)", "uom": "hr", "quantity": 0.35, "wastePct": 0, "unitCost": 65.00},
                {"id": "c9", "category": "equipment", "catalogItemId": "res-eq-booth", "code": "EQP-M02", "name": "Horno de Curado y Cabina de Pintura", "uom": "hr", "quantity": 0.40, "wastePct": 0, "unitCost": 32.00},
            ],
        },
        {
            "id": "tpl-srv-sprint",
            "code": "PLT-SRV-01",
            "name": "Paquete de Migración de Carga Cloud (Por Servicio)",
            "domain": "services",
            "uom": "servicio",
            "description": "Migración integral de un servicio incluyendo arquitectura, IaC y auditoría de seguridad.",
            "components": [
                {"id": "c1", "category": "labor", "catalogItemId": "res-lab-engineer", "code": "MO-S01", "name": "Arquitecto Senior de Soluciones", "uom": "hr", "quantity": 8.0, "wastePct": 0, "unitCost": 95.00},
                {"id": "c2", "category": "labor", "catalogItemId": "res-lab-devops", "code": "MO-S02", "name": "Ingeniero Cloud & DevOps", "uom": "hr", "quantity": 18.0, "wastePct": 10, "unitCost": 72.00},
                {"id": "c3", "category": "subcontract", "catalogItemId": "res-sub-cloud", "code": "SUB-S01", "name": "Entorno Cloud de Pruebas y Auditoría de Seguridad", "uom": "unidad", "quantity": 1.0, "wastePct": 0, "unitCost": 450.00},
            ],
        },
    ]


def _seed_budgets() -> List[Dict[str, Any]]:
    templates = {t["id"]: t for t in _seed_templates()}
    return [
        {
            "id": "bdg-construction-01",
            "code": "COT-2026-014",
            "title": "Adecuación de Oficinas Corporativas Zona Norte (Fase 1)",
            "domain": "construction",
            "status": "sent",
            "clientName": "Elena Vance",
            "clientCompany": "Inmobiliaria Comercial Vance S.A.",
            "clientEmail": "evance@vancepropiedades.ejemplo",
            "clientAddress": "Av. Reforma 420, Piso 3",
            "currency": "USD",
            "issueDate": "2026-12-10",
            "validUntil": "2027-01-10",
            "pricingMode": "markup",
            "overheadPct": 14.0,
            "contingencyPct": 3.0,
            "profitPct": 18.0,
            "discountType": "percent",
            "discountValue": 2.0,
            "taxName": "IVA",
            "taxRate": 16.0,
            "taxIncluded": False,
            "notes": "Incluye suministro completo de materiales, mano de obra certificada, equipo y limpieza de obra.",
            "terms": "40% de anticipo al aprobar, 40% en avance de obra gris y 20% contra entrega final. Vigencia de 30 días.",
            "sections": [
                {
                    "id": "sec-c1",
                    "title": "01. Preliminares y Retiro de Escombro",
                    "items": [
                        {
                            "id": "item-c1",
                            "code": "APU-0101",
                            "name": "Demolición Interior Selectiva y Retiro de Escombro",
                            "description": "Desmantelamiento de muros divisorios no estructurales y acarreo fuera de obra.",
                            "uom": "lote",
                            "quantity": 4,
                            "itemType": "upa",
                            "overrideRates": False,
                            "components": [
                                {"id": "comp-1", "category": "labor", "catalogItemId": "res-lab-helper", "code": "MO-002", "name": "Ayudante General de Obra", "uom": "hr", "quantity": 12.0, "wastePct": 0, "unitCost": 14.50},
                                {"id": "comp-2", "category": "subcontract", "catalogItemId": "res-sub-haul", "code": "SUB-001", "name": "Acarreo y Retiro de Escombro en Camión", "uom": "viaje", "quantity": 1.0, "wastePct": 0, "unitCost": 185.00},
                            ],
                        }
                    ],
                },
                {
                    "id": "sec-c2",
                    "title": "02. Estructura y Pisos",
                    "items": [
                        {
                            "id": "item-c2",
                            "code": "APU-0201",
                            "name": templates["tpl-slab-concrete"]["name"],
                            "description": templates["tpl-slab-concrete"]["description"],
                            "uom": "m2",
                            "quantity": 145,
                            "itemType": "upa",
                            "overrideRates": False,
                            "components": templates["tpl-slab-concrete"]["components"],
                        },
                        {
                            "id": "item-c3",
                            "code": "APU-0202",
                            "name": templates["tpl-tile-floor"]["name"],
                            "description": templates["tpl-tile-floor"]["description"],
                            "uom": "m2",
                            "quantity": 145,
                            "itemType": "upa",
                            "overrideRates": False,
                            "components": templates["tpl-tile-floor"]["components"],
                        },
                    ],
                },
                {
                    "id": "sec-c3",
                    "title": "03. Muros Divisorios y Acabados",
                    "items": [
                        {
                            "id": "item-c4",
                            "code": "APU-0301",
                            "name": templates["tpl-drywall"]["name"],
                            "description": templates["tpl-drywall"]["description"],
                            "uom": "m2",
                            "quantity": 210,
                            "itemType": "upa",
                            "overrideRates": False,
                            "components": templates["tpl-drywall"]["components"],
                        }
                    ],
                },
            ],
        },
        {
            "id": "bdg-manufacturing-01",
            "code": "MFG-2026-008",
            "title": "Estaciones de Trabajo Industriales Modulares (Lote de 40 Unidades)",
            "domain": "manufacturing",
            "status": "approved",
            "clientName": "Marcos Chen",
            "clientCompany": "Kinetix Robótica Industrial",
            "clientEmail": "mchen@kinetix.ejemplo",
            "clientAddress": "Parque Industrial 880, Nave B",
            "currency": "USD",
            "issueDate": "2026-12-08",
            "validUntil": "2027-01-15",
            "pricingMode": "margin",
            "overheadPct": 18.0,
            "contingencyPct": 2.0,
            "profitPct": 28.0,
            "discountType": "none",
            "discountValue": 0.0,
            "taxName": "IVA",
            "taxRate": 16.0,
            "taxIncluded": False,
            "notes": "Margen bruto objetivo del 28% sobre lote de fabricación de 40 estaciones soldadas.",
            "terms": "50% anticipo con orden de compra, 50% a 15 días tras prueba de aceptación en planta.",
            "sections": [
                {
                    "id": "sec-m1",
                    "title": "01. Lista de Materiales (BOM) y Fabricación",
                    "items": [
                        {
                            "id": "item-m1",
                            "code": "BOM-100",
                            "name": templates["tpl-mfg-workstation"]["name"],
                            "description": templates["tpl-mfg-workstation"]["description"],
                            "uom": "unidad",
                            "quantity": 40,
                            "itemType": "upa",
                            "overrideRates": False,
                            "components": templates["tpl-mfg-workstation"]["components"],
                        },
                        {
                            "id": "item-m2",
                            "code": "EMB-105",
                            "name": "Embalaje en Tarima y Protección con Espuma",
                            "description": "Embalaje grado exportación para estaciones terminadas.",
                            "uom": "unidad",
                            "quantity": 40,
                            "itemType": "simple",
                            "simpleUnitCost": 38.00,
                            "overrideRates": True,
                            "overheadPct": 10.0,
                            "contingencyPct": 0.0,
                            "profitPct": 22.0,
                            "pricingMode": "margin",
                            "components": [],
                        },
                    ],
                }
            ],
        },
        {
            "id": "bdg-services-01",
            "code": "SRV-2026-021",
            "title": "Migración Empresarial a la Nube y Endurecimiento de Seguridad",
            "domain": "services",
            "status": "draft",
            "clientName": "Sofía Morales",
            "clientCompany": "FinBridge Pagos Digitales",
            "clientEmail": "smorales@finbridge.ejemplo",
            "clientAddress": "Torre Financiera 1550",
            "currency": "USD",
            "issueDate": "2026-12-13",
            "validUntil": "2027-01-30",
            "pricingMode": "markup",
            "overheadPct": 12.0,
            "contingencyPct": 5.0,
            "profitPct": 25.0,
            "discountType": "fixed",
            "discountValue": 500.0,
            "taxName": "IVA",
            "taxRate": 16.0,
            "taxIncluded": False,
            "notes": "Incluye 6 cargas de trabajo principales más taller ejecutivo de arquitectura.",
            "terms": "Facturación mensual por hito; pago a 10 días.",
            "sections": [
                {
                    "id": "sec-s1",
                    "title": "01. Migración de Cargas y Validación",
                    "items": [
                        {
                            "id": "item-s1",
                            "code": "SRV-01",
                            "name": templates["tpl-srv-sprint"]["name"],
                            "description": templates["tpl-srv-sprint"]["description"],
                            "uom": "servicio",
                            "quantity": 6,
                            "itemType": "upa",
                            "overrideRates": False,
                            "components": templates["tpl-srv-sprint"]["components"],
                        }
                    ],
                }
            ],
        },
        _seed_interior_design_budget(),
    ]


def _seed_interior_design_budget() -> Dict[str, Any]:
    """Cotización de diseño de interiores por m² (consultorio dental), en MXN.

    Replica la hoja de referencia: precios de lista, descuento del 30 % aplicado a cada
    precio unitario, netos redondeados al peso, IVA 16 % sobre el subtotal y anticipo del 50 %.
    Total esperado: $22,736.00 (subtotal neto $19,600.00 + IVA $3,136.00).
    """

    def line(item_id: str, code: str, name: str, uom: str, qty: float, price: float, desc: str = "") -> Dict[str, Any]:
        return {
            "id": item_id, "code": code, "name": name, "description": desc, "uom": uom,
            "quantity": qty, "itemType": "simple", "simpleUnitCost": price,
            "overrideRates": False, "components": [],
        }

    return {
        "id": "bdg-interiors-01",
        "code": "DIS-2026-031",
        "title": "Diseño de interiores: consultorio odontológico / estudio dental",
        "domain": "services",
        "status": "draft",
        "clientName": "",
        "clientCompany": "Consultorio dental (cliente de ejemplo)",
        "clientEmail": "",
        "clientAddress": "",
        "currency": "MXN",
        "issueDate": "2026-12-16",
        "validUntil": "2027-01-15",
        "pricingMode": "markup",
        "overheadPct": 0.0,
        "contingencyPct": 0.0,
        "profitPct": 0.0,
        "discountType": "percent",
        "discountValue": 30.0,
        "priceRounding": 1,
        "taxName": "IVA",
        "taxRate": 16.0,
        "taxIncluded": False,
        "surfaceM2": 110.0,
        "advancePct": 50.0,
        "marketMinPerM2": 540.0,
        "marketAvgPerM2": 663.0,
        "marketMaxPerM2": 820.0,
        "marketProjectMin": 25000.0,
        "marketProjectMax": 35000.0,
        "marketSource": "Cronoshare y Habitissimo, búsqueda del 15/12/2026. Referencia de mercado no oficial.",
        "notes": "Superficie de 110 m². Precios de lista con descuento aplicado a cada precio unitario.",
        "terms": "50% de anticipo al inicio de los trabajos de diseño y 50% contra la entrega definitiva de especificaciones e imágenes.",
        "sections": [
            {
                "id": "sec-d1",
                "title": "01. Servicios cobrados por m²",
                "items": [
                    line("item-d1", "DIS-01", "Levantamiento del espacio", "m2", 110, 50),
                    line("item-d2", "DIS-02", "Paleta de colores y selección de materiales", "m2", 110, 40),
                    line("item-d3", "DIS-03", "Especificación de mobiliario y elementos", "m2", 110, 50),
                ],
            },
            {
                "id": "sec-d2",
                "title": "02. Servicios por proyecto",
                "items": [
                    line("item-d4", "DIS-04", "Diseño conceptual y layout", "proyecto", 1, 5000),
                    line("item-d5", "DIS-05", "Modelado 3D en SketchUp (6 vistas)", "proyecto", 1, 5000),
                    line("item-d6", "DIS-06", "Asesoramiento y ajustes durante el proceso", "proyecto", 1, 2600),
                ],
            },
        ],
    }


def _is_empty(conn: sqlite3.Connection, table: str) -> bool:
    return conn.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() is None


def seed_if_empty() -> None:
    """Datos de ejemplo para empezar. Cada uno entra una sola vez: lo que alguien borra no vuelve al reiniciar."""
    now = utc_now()
    with get_conn() as conn:
        done = {r["id"] for r in conn.execute("SELECT id FROM seed_log")}

        def first_time(mark: str) -> bool:
            conn.execute("INSERT OR IGNORE INTO seed_log (id) VALUES (?)", (mark,))
            return mark not in done

        new_database = _is_empty(conn, "budgets")
        for b in _seed_budgets():
            # Los agregados después también entran en bases con datos; no tocan los presupuestos de nadie.
            if first_time(b["id"]) and (new_database or b["id"] in ADDED_SEED_BUDGETS):
                conn.execute(
                    "INSERT OR IGNORE INTO budgets (id, code, title, domain, status, payload, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (b["id"], b["code"], b["title"], b["domain"], b["status"], json.dumps(b), now),
                )
        if not new_database:
            # Actualizar registros semilla iniciales si siguen en su versión original en inglés
            en_titles = {
                "bdg-construction-01": "Northside Office Suite Build-Out (Phase 1)",
                "bdg-manufacturing-01": "Industrial Modular Workstations (Batch of 40 Units)",
                "bdg-services-01": "Enterprise Cloud Migration & Security Hardening",
            }
            for b in _seed_budgets():
                row = conn.execute("SELECT title FROM budgets WHERE id = ?", (b["id"],)).fetchone()
                if row and row["title"] == en_titles.get(b["id"]):
                    conn.execute(
                        "UPDATE budgets SET code = ?, title = ?, payload = ?, updated_at = ? WHERE id = ?",
                        (b["code"], b["title"], json.dumps(b), now, b["id"]),
                    )

        first = first_time("catalogo")
        if _is_empty(conn, "catalog_resources"):
            for r in _seed_catalog() if first else ():
                conn.execute(
                    """
                    INSERT INTO catalog_resources (id, code, name, category, domain, uom, unit_cost, supplier, notes, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (r["id"], r["code"], r["name"], r["category"], r["domain"], r["uom"], r["unit_cost"], r["supplier"], r["notes"], now),
                )
        else:
            row = conn.execute("SELECT name FROM catalog_resources WHERE id = 'res-mat-cement'").fetchone()
            if row and row["name"] == "Portland Cement Type I (50 kg bag)":
                for r in _seed_catalog():
                    conn.execute(
                        """
                        UPDATE catalog_resources
                        SET code = ?, name = ?, uom = ?, supplier = ?, notes = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (r["code"], r["name"], r["uom"], r["supplier"], r["notes"], now, r["id"]),
                    )

        first = first_time("plantillas")
        if _is_empty(conn, "upa_templates"):
            for t in _seed_templates() if first else ():
                conn.execute(
                    """
                    INSERT INTO upa_templates (id, code, name, domain, uom, description, components_json, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (t["id"], t["code"], t["name"], t["domain"], t["uom"], t["description"], json.dumps(t["components"]), now),
                )
        else:
            row = conn.execute("SELECT name FROM upa_templates WHERE id = 'tpl-slab-concrete'").fetchone()
            if row and row["name"] == "Reinforced Concrete Slab (f'c=210 kg/cm2, 12cm)":
                for t in _seed_templates():
                    conn.execute(
                        """
                        UPDATE upa_templates
                        SET code = ?, name = ?, uom = ?, description = ?, components_json = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (t["code"], t["name"], t["uom"], t["description"], json.dumps(t["components"]), now, t["id"]),
                    )


def _identity(budget: Dict[str, Any]) -> Tuple[str, str, str]:
    return (budget.get("title") or "", budget.get("clientName") or "", budget.get("clientCompany") or "")


@lru_cache(maxsize=1)
def _samples() -> Dict[str, Tuple[str, str, str]]:
    return {b["id"]: _identity(b) for b in _seed_budgets()}


def _is_sample(budget: Dict[str, Any]) -> bool:
    """Es de ejemplo mientras nadie lo haga suyo cambiándole el título o el cliente."""
    return _samples().get(str(budget.get("id"))) == _identity(budget)


def _from_row(row: sqlite3.Row) -> Dict[str, Any]:
    data = json.loads(row["payload"])
    data["updatedAt"] = row["updated_at"]
    if _is_sample(data):
        data["sample"] = True
    return data


def list_budgets(samples: bool = True) -> List[Dict[str, Any]]:
    """Todos los presupuestos, el más reciente primero. Los de ejemplo traen ``sample``; con ``samples=False`` no
    vienen, porque sus precios no son de nadie y no sirven de referencia."""
    with get_conn() as conn:
        rows = conn.execute("SELECT payload, updated_at FROM budgets ORDER BY updated_at DESC").fetchall()
    budgets = [_from_row(row) for row in rows]
    return budgets if samples else [b for b in budgets if not b.get("sample")]


class VersionConflict(Exception):
    """El presupuesto ya no es el que se tenía en pantalla: alguien guardó otra versión o lo eliminó.

    ``current`` es lo que hay guardado ahora, o None si ya no existe."""

    def __init__(self, current: Optional[Dict[str, Any]]):
        super().__init__("El presupuesto cambió mientras se editaba.")
        self.current = current


def read_budget(conn: sqlite3.Connection, budget_id: str) -> Optional[Dict[str, Any]]:
    row = conn.execute("SELECT payload, updated_at FROM budgets WHERE id = ?", (budget_id,)).fetchone()
    return _from_row(row) if row else None


def write_budget(conn: sqlite3.Connection, budget: Dict[str, Any]) -> Dict[str, Any]:
    now = utc_now()
    budget_id = budget.get("id") or f"bdg-{uuid.uuid4().hex[:8]}"
    budget["id"] = budget_id
    budget["updatedAt"] = now
    budget.pop("sample", None)  # se calcula al leer
    conn.execute(
        """
        INSERT INTO budgets (id, code, title, domain, status, payload, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            code=excluded.code,
            title=excluded.title,
            domain=excluded.domain,
            status=excluded.status,
            payload=excluded.payload,
            updated_at=excluded.updated_at
        """,
        (
            budget_id,
            budget.get("code", "COT-NUEVA"),
            budget.get("title", "Presupuesto sin título"),
            budget.get("domain", "general"),
            budget.get("status", "draft"),
            json.dumps(budget),
            now,
        ),
    )
    if _is_sample(budget):
        budget["sample"] = True
    return budget


@contextmanager
def locked_budget(budget_id: str, base_version: Optional[str]) -> Iterator[Tuple[sqlite3.Connection, Dict[str, Any]]]:
    """Abre una transacción sobre el presupuesto solo si sigue en la versión que se tenía en pantalla.

    ``base_version`` es el ``updatedAt`` con el que se empezó a editar. Nadie más puede guardar entre la
    comparación y el cambio; si la versión ya no coincide lanza VersionConflict y no se toca nada. Con eso, dos
    personas que editan lo mismo no se pisan: la segunda recibe el aviso en vez de borrar lo de la primera."""
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        current = read_budget(conn, budget_id)
        if current is None or not base_version or current["updatedAt"] != base_version:
            raise VersionConflict(current)
        yield conn, current


def get_budget(budget_id: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        return read_budget(conn, budget_id)


def budget_versions() -> Dict[str, str]:
    """Versión guardada de cada presupuesto. Es barata: la interfaz la consulta seguido para ver si algo cambió."""
    with get_conn() as conn:
        return {r["id"]: r["updated_at"] for r in conn.execute("SELECT id, updated_at FROM budgets")}


def _new_code(conn: sqlite3.Connection, budget: Dict[str, Any]) -> str:
    """Folio de un presupuesto nuevo, que no repite el de ningún otro.

    Con solo la serie («COT») da el número que sigue al más alto de ese año. El último queda anotado: si se borra un
    presupuesto su número no se vuelve a dar, porque esa cotización pudo haberse mandado. Los de ejemplo no cuentan.
    A un folio completo que ya existe, como el de una copia, le agrega -2, -3…"""
    code = str(budget.get("code") or "COT").strip()
    rows = conn.execute("SELECT id, code, payload FROM budgets").fetchall()
    taken = {row["code"].strip() for row in rows}
    if not _SERIES.match(code):
        free, copy = code, 2
        while free in taken:
            free, copy = f"{code}-{copy}", copy + 1
        return free

    issued = str(budget.get("issueDate") or "")[:4]
    series = f"{code}-{issued if issued.isdigit() else utc_now()[:4]}"
    numbered = re.compile(rf"{series}-(\d{{1,5}})(?!\d)")
    last = conn.execute("SELECT value FROM settings WHERE key = ?", (f"folio:{series}",)).fetchone()
    number = int(last["value"]) if last else 0
    for row in rows:
        used = numbered.match(row["code"].strip())
        if used and not (row["id"] in _samples() and _is_sample(json.loads(row["payload"]))):
            number = max(number, int(used.group(1)))
    number += 1
    while f"{series}-{number:03d}" in taken:
        number += 1
    conn.execute(
        """
        INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        """,
        (f"folio:{series}", str(number), utc_now()),
    )
    return f"{series}-{number:03d}"


def create_budget(budget: Dict[str, Any]) -> Dict[str, Any]:
    """Guarda un presupuesto nuevo con un folio que no repite otro. Si ya hay uno con ese id no lo reemplaza: lanza
    VersionConflict."""
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = read_budget(conn, str(budget["id"])) if budget.get("id") else None
        if existing:
            raise VersionConflict(existing)
        budget["code"] = _new_code(conn, budget)
        return write_budget(conn, budget)


def save_budget(budget: Dict[str, Any]) -> Dict[str, Any]:
    """Crea o reemplaza sin comparar versiones (datos de ejemplo y pruebas). La API usa create_budget y locked_budget."""
    with get_conn() as conn:
        return write_budget(conn, budget)


def _delete_budget(conn: sqlite3.Connection, budget_id: str) -> bool:
    for table in ("budget_revisions", "quote_shares", "budget_audits"):
        conn.execute(f"DELETE FROM {table} WHERE budget_id = ?", (budget_id,))
    return conn.execute("DELETE FROM budgets WHERE id = ?", (budget_id,)).rowcount > 0


def delete_budget(budget_id: str) -> bool:
    """Elimina el presupuesto con sus versiones congeladas, sus enlaces para clientes y sus revisiones de precios."""
    with get_conn() as conn:
        return _delete_budget(conn, budget_id)


def delete_samples() -> List[str]:
    """Elimina los presupuestos de ejemplo que nadie ha hecho suyos y devuelve cuáles fueron."""
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        rows = conn.execute("SELECT payload, updated_at FROM budgets").fetchall()
        ids = [b["id"] for b in map(_from_row, rows) if b.get("sample")]
        for budget_id in ids:
            _delete_budget(conn, budget_id)
    return ids


def list_catalog() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM catalog_resources ORDER BY category, code, name").fetchall()
    return [
        {
            "id": r["id"],
            "code": r["code"],
            "name": r["name"],
            "category": r["category"],
            "domain": r["domain"],
            "uom": r["uom"],
            "unitCost": r["unit_cost"],
            "currency": r["currency"],
            "supplier": r["supplier"],
            "notes": r["notes"],
            "updatedAt": r["updated_at"],
        }
        for r in rows
    ]


def _currency_for(conn: sqlite3.Connection, table: str, row_id: str, sent: Any) -> str:
    """La moneda que mandan; si no viene se conserva la guardada, y un registro sin moneda está en dólares."""
    if sent:
        return str(sent).strip().upper()
    saved = conn.execute(f"SELECT currency FROM {table} WHERE id = ?", (row_id,)).fetchone()
    return saved["currency"] if saved else "USD"


def _sync_budgets(
    conn: sqlite3.Connection, item: Dict[str, Any], rates: Dict[str, Any], author: Optional[Dict[str, str]]
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Lleva el insumo a los presupuestos que lo usan, con el costo en la moneda de cada uno.

    Devuelve los que cambiaron y los que se quedaron igual porque falta un tipo de cambio."""
    synced, pending = [], []
    for row in conn.execute("SELECT id, payload, updated_at FROM budgets").fetchall():
        b = json.loads(row["payload"])
        uses = [
            comp
            for sec in b.get("sections", [])
            for line in sec.get("items", [])
            for comp in line.get("components") or []
            if comp.get("catalogItemId") == item["id"]
        ]
        if not uses:
            continue
        currency = b.get("currency") or "USD"
        cost = convert_cost(item["unitCost"], item["currency"], currency, rates)
        if cost is None:
            pending.append({"id": row["id"], "code": b.get("code") or "", "currency": currency})
            continue
        linked = {"unitCost": cost, "name": item["name"], "uom": item["uom"], "code": item["code"]}
        if all(comp.get(k) == v for comp in uses for k, v in linked.items()):
            continue
        for comp in uses:
            comp.update(linked)
        b["updatedVia"] = "catalog"
        if author:
            b["updatedBy"], b["updatedByName"] = author.get("email", ""), author.get("name", "")
        conn.execute(
            "UPDATE budgets SET payload = ?, updated_at = ? WHERE id = ?", (json.dumps(b), item["updatedAt"], row["id"])
        )
        synced.append({"id": row["id"], "from": row["updated_at"], "to": item["updatedAt"], "unitCost": cost})
    return synced, pending


def save_catalog_item(
    item: Dict[str, Any],
    sync_budgets: bool = False,
    author: Optional[Dict[str, str]] = None,
    rates: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Guarda el insumo. Con sync_budgets lleva su precio a los presupuestos que lo usan, convertido a la moneda de
    cada uno, y devuelve en ``syncedBudgets`` de qué versión a cuál pasó cada uno, para que la interfaz no lo confunda
    con otra persona. En ``pendingBudgets`` van los que no cambiaron porque falta un tipo de cambio."""
    with get_conn() as conn:
        saved = _write_catalog_item(conn, item, utc_now())
        if sync_budgets:
            saved["syncedBudgets"], saved["pendingBudgets"] = _sync_budgets(conn, saved, rates or {}, author)
    return saved


def save_catalog_items(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Guarda varios insumos juntos: todos o ninguno. No toca los presupuestos.

    LookupError con el nombre del que traiga un id que ya no existe: alguien lo eliminó mientras tanto."""
    now = utc_now()
    with get_conn() as conn:
        known = {r["id"] for r in conn.execute("SELECT id FROM catalog_resources")}
        for item in items:
            if item.get("id") and item["id"] not in known:
                raise LookupError(item["name"])
        return [_write_catalog_item(conn, item, now) for item in items]


def _write_catalog_item(conn: sqlite3.Connection, item: Dict[str, Any], now: str) -> Dict[str, Any]:
    item_id = item.get("id") or f"res-{uuid.uuid4().hex[:8]}"
    saved = {
        "id": item_id,
        "code": item.get("code", ""),
        "name": item.get("name", "Insumo sin nombre"),
        "category": item.get("category", "material"),
        "domain": item.get("domain", "general"),
        "uom": item.get("uom", "unidad"),
        "unitCost": float(item.get("unitCost", 0) or 0),
        "currency": _currency_for(conn, "catalog_resources", item_id, item.get("currency")),
        "supplier": item.get("supplier", ""),
        "notes": item.get("notes", ""),
        "updatedAt": now,
    }
    conn.execute(
        """
        INSERT INTO catalog_resources
            (id, code, name, category, domain, uom, unit_cost, currency, supplier, notes, updated_at)
        VALUES (:id, :code, :name, :category, :domain, :uom, :unitCost, :currency, :supplier, :notes, :updatedAt)
        ON CONFLICT(id) DO UPDATE SET
            code=excluded.code,
            name=excluded.name,
            category=excluded.category,
            domain=excluded.domain,
            uom=excluded.uom,
            unit_cost=excluded.unit_cost,
            currency=excluded.currency,
            supplier=excluded.supplier,
            notes=excluded.notes,
            updated_at=excluded.updated_at
        """,
        saved,
    )
    return saved


def delete_catalog_item(item_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM catalog_resources WHERE id = ?", (item_id,))
        return cur.rowcount > 0


def list_templates() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM upa_templates ORDER BY domain, code, name").fetchall()
    return [
        {
            "id": r["id"],
            "code": r["code"],
            "name": r["name"],
            "domain": r["domain"],
            "uom": r["uom"],
            "description": r["description"],
            "components": json.loads(r["components_json"]),
            "currency": r["currency"],
            "updatedAt": r["updated_at"],
        }
        for r in rows
    ]


def save_template(tpl: Dict[str, Any]) -> Dict[str, Any]:
    now = utc_now()
    tpl_id = tpl.get("id") or f"tpl-{uuid.uuid4().hex[:8]}"
    saved = {
        "id": tpl_id,
        "code": tpl.get("code", "PLT-NUEVA"),
        "name": tpl.get("name", "Plantilla sin título"),
        "domain": tpl.get("domain", "general"),
        "uom": tpl.get("uom", "unidad"),
        "description": tpl.get("description", ""),
        "components": tpl.get("components", []),
        "updatedAt": now,
    }
    with get_conn() as conn:
        saved["currency"] = _currency_for(conn, "upa_templates", tpl_id, tpl.get("currency"))
        conn.execute(
            """
            INSERT INTO upa_templates (id, code, name, domain, uom, description, components_json, currency, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                code=excluded.code,
                name=excluded.name,
                domain=excluded.domain,
                uom=excluded.uom,
                description=excluded.description,
                components_json=excluded.components_json,
                currency=excluded.currency,
                updated_at=excluded.updated_at
            """,
            (
                saved["id"],
                saved["code"],
                saved["name"],
                saved["domain"],
                saved["uom"],
                saved["description"],
                json.dumps(saved["components"]),
                saved["currency"],
                now,
            ),
        )
    return saved


def delete_template(tpl_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM upa_templates WHERE id = ?", (tpl_id,))
        return cur.rowcount > 0


def _historical_doc(r: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": r["id"],
        "filename": r["filename"],
        "sourceType": r["source_type"],
        "title": r["title"],
        "client": r["client"],
        "domain": r["domain"],
        "currency": r["currency"],
        "surfaceM2": r["surface_m2"],
        "grandTotal": r["grand_total"],
        "extractor": r["extractor"],
        "notes": r["notes"],
        "createdAt": r["created_at"],
    }


def _historical_item(r: sqlite3.Row) -> Dict[str, Any]:
    estimated = r["cost_estimated"]
    return {
        "id": r["id"],
        "docId": r["doc_id"],
        "sectionTitle": r["section_title"],
        "code": r["code"],
        "name": r["name"],
        "description": r["description"],
        "uom": r["uom"],
        "quantity": r["quantity"],
        "unitCost": r["unit_cost"],
        "costEstimated": None if estimated is None else bool(estimated),
        "unitPrice": r["unit_price"],
        "netUnitPrice": r["net_unit_price"],
        "lineTotal": r["line_total"],
        "components": json.loads(r["components_json"]),
        "createdAt": r["created_at"],
    }


def list_historical_docs() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT d.*, COUNT(i.id) AS item_count
            FROM historical_docs d
            LEFT JOIN historical_items i ON i.doc_id = d.id
            GROUP BY d.id
            ORDER BY d.created_at DESC
            """
        ).fetchall()
    return [{**_historical_doc(r), "itemCount": r["item_count"]} for r in rows]


def get_historical_doc(doc_id: str) -> Optional[Dict[str, Any]]:
    """Un documento de la Memoria con sus partidas en ``items``, en el orden en que venían. None si no existe."""
    with get_conn() as conn:
        doc = conn.execute("SELECT * FROM historical_docs WHERE id = ?", (doc_id,)).fetchone()
        items = conn.execute("SELECT * FROM historical_items WHERE doc_id = ? ORDER BY rowid", (doc_id,)).fetchall()
    return {**_historical_doc(doc), "items": [_historical_item(r) for r in items]} if doc else None


def list_historical_items() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT i.*, d.filename AS doc_filename, d.title AS doc_title, d.client AS doc_client, d.currency AS doc_currency
            FROM historical_items i
            JOIN historical_docs d ON d.id = i.doc_id
            ORDER BY i.created_at DESC
            """
        ).fetchall()
    return [
        {
            **_historical_item(r),
            "docFilename": r["doc_filename"],
            "docTitle": r["doc_title"],
            "client": r["doc_client"],
            "currency": r["doc_currency"],
        }
        for r in rows
    ]


def save_historical_doc(doc: Dict[str, Any]) -> Dict[str, Any]:
    now = utc_now()
    doc_id = doc.get("id") or f"hdoc-{uuid.uuid4().hex[:8]}"
    items = doc.get("items") or []
    grand_total = float(doc.get("grandTotal") or sum(float(it.get("lineTotal") or 0) for it in items))
    saved_doc = {
        "id": doc_id,
        "filename": doc.get("filename") or "documento",
        "sourceType": doc.get("sourceType") or "xlsx",
        "title": doc.get("title") or "Documento histórico",
        "client": doc.get("client") or "",
        "domain": doc.get("domain") or "general",
        "currency": doc.get("currency") or "USD",
        "surfaceM2": float(doc["surfaceM2"]) if doc.get("surfaceM2") not in (None, "") else None,
        "grandTotal": round(grand_total, 2),
        "extractor": doc.get("extractor") or "",
        "notes": doc.get("notes") or "",
        "createdAt": now,
        "itemCount": len(items),
    }
    with get_conn() as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute(
            """
            INSERT INTO historical_docs (id, filename, source_type, title, client, domain, currency, surface_m2, grand_total, extractor, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                filename=excluded.filename,
                source_type=excluded.source_type,
                title=excluded.title,
                client=excluded.client,
                domain=excluded.domain,
                currency=excluded.currency,
                surface_m2=excluded.surface_m2,
                grand_total=excluded.grand_total,
                extractor=excluded.extractor,
                notes=excluded.notes
            """,
            (
                saved_doc["id"],
                saved_doc["filename"],
                saved_doc["sourceType"],
                saved_doc["title"],
                saved_doc["client"],
                saved_doc["domain"],
                saved_doc["currency"],
                saved_doc["surfaceM2"],
                saved_doc["grandTotal"],
                saved_doc["extractor"],
                saved_doc["notes"],
                now,
            ),
        )
        conn.execute("DELETE FROM historical_items WHERE doc_id = ?", (doc_id,))
        for idx, it in enumerate(items):
            item_id = it.get("id") or f"hitem-{uuid.uuid4().hex[:8]}-{idx}"
            conn.execute(
                """
                INSERT INTO historical_items (
                    id, doc_id, section_title, code, name, description, uom, quantity,
                    unit_cost, cost_estimated, unit_price, net_unit_price, line_total, components_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item_id,
                    doc_id,
                    it.get("sectionTitle") or "01. Partidas",
                    it.get("code") or "",
                    it.get("name") or "Partida sin nombre",
                    it.get("description") or "",
                    it.get("uom") or "unidad",
                    float(it.get("quantity") or 1),
                    float(it.get("unitCost") or 0),
                    None if it.get("costEstimated") is None else int(bool(it["costEstimated"])),
                    float(it.get("unitPrice") or 0),
                    float(it["netUnitPrice"]) if it.get("netUnitPrice") not in (None, "") else None,
                    float(it.get("lineTotal") or 0),
                    json.dumps(it.get("components") or []),
                    now,
                ),
            )
    return saved_doc


def delete_historical_doc(doc_id: str) -> bool:
    with get_conn() as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("DELETE FROM historical_items WHERE doc_id = ?", (doc_id,))
        cur = conn.execute("DELETE FROM historical_docs WHERE id = ?", (doc_id,))
        return cur.rowcount > 0


# ----------------------------------------------------------------------------
# Lista de acceso (inicio de sesión con Google)
# ----------------------------------------------------------------------------

def _user_row(r: sqlite3.Row) -> Dict[str, Any]:
    return {
        "email": r["email"],
        "role": r["role"],
        "name": r["name"] or "",
        "picture": r["picture"] or "",
        "addedBy": r["added_by"] or "",
        "createdAt": r["created_at"],
        "lastLogin": r["last_login"],
    }


def list_users() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY role, email").fetchall()
    return [_user_row(r) for r in rows]


def get_user(email: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    return _user_row(row) if row else None


def save_user(email: str, role: str, added_by: str) -> Dict[str, Any]:
    """Agrega o actualiza una cuenta en la lista de acceso."""
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO users (email, role, added_by, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(email) DO UPDATE SET role = excluded.role, added_by = excluded.added_by
            """,
            (email, role, added_by, utc_now()),
        )
    return get_user(email)  # type: ignore[return-value]


def delete_user(email: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM users WHERE email = ?", (email,))
        return cur.rowcount > 0


def record_login(email: str, name: str, picture: str, env_admin: bool) -> None:
    """Guarda nombre, foto y último acceso. Para administradores de ARCA_ADMINS crea la fila si falta."""
    now = utc_now()
    with get_conn() as conn:
        updated = conn.execute(
            "UPDATE users SET name = ?, picture = ?, last_login = ? WHERE email = ?",
            (name, picture, now, email),
        ).rowcount
        if not updated and env_admin:
            conn.execute(
                "INSERT INTO users (email, role, name, picture, added_by, created_at, last_login) "
                "VALUES (?, 'admin', ?, ?, 'env', ?, ?)",
                (email, name, picture, now, now),
            )


def get_setting(key: str) -> Optional[Dict[str, Any]]:
    """Devuelve {key, value, updated_at, updated_by} o None si el ajuste no existe."""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT key, value, updated_at, updated_by FROM settings WHERE key = ?", (key,)
        ).fetchone()
    return dict(row) if row else None


def set_setting(key: str, value: str, updated_by: str = "") -> Dict[str, Any]:
    now = utc_now()
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, "
            "updated_by = excluded.updated_by",
            (key, value, now, updated_by),
        )
    return {"key": key, "value": value, "updated_at": now, "updated_by": updated_by}
