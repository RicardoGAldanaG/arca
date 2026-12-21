"""Generador de archivos Excel (.xlsx) multi-hoja usando solo la librería estándar de Python."""

from __future__ import annotations
import io
import zipfile
from typing import Any, Dict, List
from xml.sax.saxutils import escape

from pricing import compute_budget, round_money

CAT_LABELS = {
    "material": "Materiales",
    "labor": "Mano de Obra",
    "equipment": "Equipos",
    "subcontract": "Subcontratos",
}


def _col_letter(idx: int) -> str:
    result = ""
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        result = chr(65 + rem) + result
    return result


def _sheet_xml(rows: List[List[Any]]) -> str:
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        "<sheetData>",
    ]
    for r_idx, row in enumerate(rows, start=1):
        lines.append(f'<row r="{r_idx}">')
        for c_idx, val in enumerate(row):
            if val is None or val == "":
                continue
            ref = f"{_col_letter(c_idx)}{r_idx}"
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                lines.append(f'<c r="{ref}" t="n"><v>{val}</v></c>')
            else:
                text = escape(str(val))
                lines.append(f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>')
        lines.append("</row>")
    lines.append("</sheetData></worksheet>")
    return "".join(lines)


def build_budget_xlsx(budget: Dict[str, Any]) -> bytes:
    computed = compute_budget(budget)
    summary = computed["summary"]
    currency = computed.get("currency", "USD")

    # Hoja 1: Cotización y Presupuesto
    quote_rows: List[List[Any]] = [
        ["Presupuesto / Cotización", computed.get("code", ""), computed.get("title", "")],
        ["Cliente", computed.get("clientName", ""), computed.get("clientCompany", "")],
        ["Sector", computed.get("domain", ""), "Estado", computed.get("status", "")],
        ["Moneda", currency, "Modo de Utilidad", computed.get("pricingMode", "markup")],
        ["Fecha de Emisión", computed.get("issueDate", ""), "Válida Hasta", computed.get("validUntil", "")],
        [],
        [
            "Sección",
            "Código",
            "Concepto / Partida",
            "Unidad",
            "Cantidad",
            "Costo Directo Unit.",
            "Indirectos / Unit.",
            "Imprevistos / Unit.",
            "Costo Total Unit.",
            "Utilidad / Unit.",
            "Precio Unitario",
            "Precio Unit. Neto",
            "Costo Total Partida",
            "Utilidad Total Partida",
            "Importe Lista",
            "Importe Neto",
        ],
    ]

    upa_rows: List[List[Any]] = [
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
    ]

    resource_totals: Dict[str, Dict[str, Any]] = {}

    for sec in computed.get("sections", []):
        sec_title = sec.get("title", "")
        for item in sec.get("items", []):
            c = item["computed"]
            quote_rows.append(
                [
                    sec_title,
                    item.get("code", ""),
                    item.get("name", ""),
                    item.get("uom", ""),
                    item.get("quantity", 0),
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
            if item.get("itemType", "upa") == "upa":
                for comp in item.get("components", []):
                    ext_qty = comp["effectiveQty"] * item["quantity"]
                    ext_cost = comp["totalCost"] * item["quantity"]
                    cat_name = CAT_LABELS.get(comp.get("category", "material"), comp.get("category", ""))
                    upa_rows.append(
                        [
                            sec_title,
                            item.get("code", ""),
                            item.get("name", ""),
                            item.get("uom", ""),
                            item.get("quantity", 0),
                            cat_name,
                            comp.get("code", ""),
                            comp.get("name", ""),
                            comp.get("uom", ""),
                            comp.get("quantity", 0),
                            comp.get("wastePct", 0),
                            comp.get("effectiveQty", 0),
                            comp.get("unitCost", 0),
                            comp.get("totalCost", 0),
                            round_money(ext_cost, 4),
                        ]
                    )
                    key = f"{comp.get('category')}::{comp.get('code')}::{comp.get('name')}::{comp.get('uom')}"
                    if key not in resource_totals:
                        resource_totals[key] = {
                            "category": cat_name,
                            "code": comp.get("code", ""),
                            "name": comp.get("name", ""),
                            "uom": comp.get("uom", ""),
                            "unitCost": comp.get("unitCost", 0),
                            "totalQty": 0.0,
                            "totalCost": 0.0,
                        }
                    resource_totals[key]["totalQty"] += ext_qty
                    resource_totals[key]["totalCost"] += ext_cost

    quote_rows.extend(
        [
            [],
            ["Resumen Financiero", "", "", "", "", "", "", "", "", "", "", "", "", "", "Monto", currency],
            ["Total Materiales Directos", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["directMaterials"]],
            ["Total Mano de Obra Directa", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["directLabor"]],
            ["Total Maquinaria y Equipos", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["directEquipment"]],
            ["Total Subcontratos / Otros", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["directSubcontract"]],
            ["Costo Directo Total", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["directCostTotal"]],
            ["Indirectos Totales", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["overheadTotal"]],
            ["Imprevistos Totales", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["contingencyTotal"]],
            ["Costo Total (Punto de Equilibrio)", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["breakEvenCostTotal"]],
            ["Subtotal Antes de Descuento", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["subtotalBeforeDiscount"]],
            ["Descuento", "", "", "", "", "", "", "", "", "", "", "", "", "", -summary["discountAmount"]],
            ["Subtotal Neto", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["netSubtotal"]],
            [f"{computed.get('taxName', 'IVA')} ({computed.get('taxRate', 0)}%)", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["taxAmount"]],
            ["TOTAL GENERAL", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["grandTotal"]],
            ["Utilidad Neta", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["netProfit"]],
            ["Margen Bruto %", "", "", "", "", "", "", "", "", "", "", "", "", "", summary["grossMarginPct"]],
        ]
    )

    explosion_rows: List[List[Any]] = [
        ["Categoría", "Código", "Nombre del Insumo", "Unidad", "Cantidad Total Proyecto", "Costo Unit. Prom.", "Costo Total Proyecto"]
    ]
    for res in sorted(resource_totals.values(), key=lambda r: (r["category"], -r["totalCost"])):
        avg_cost = (res["totalCost"] / res["totalQty"]) if res["totalQty"] > 0 else res["unitCost"]
        explosion_rows.append(
            [
                res["category"],
                res["code"],
                res["name"],
                res["uom"],
                round_money(res["totalQty"], 4),
                round_money(avg_cost, 4),
                round_money(res["totalCost"], 2),
            ]
        )

    sheets = [
        ("Cotización y Presupuesto", quote_rows),
        ("Desglose APU", upa_rows),
        ("Explosión de Insumos", explosion_rows),
    ]

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        content_types = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
            '<Default Extension="xml" ContentType="application/xml"/>',
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        ]
        for idx in range(1, len(sheets) + 1):
            content_types.append(
                f'<Override PartName="/xl/worksheets/sheet{idx}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            )
        content_types.append("</Types>")
        zf.writestr("[Content_Types].xml", "".join(content_types))

        zf.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>",
        )

        wb_sheets = []
        wb_rels = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        ]
        for idx, (title, rows) in enumerate(sheets, start=1):
            safe_title = escape(title[:31])
            wb_sheets.append(f'<sheet name="{safe_title}" sheetId="{idx}" r:id="rId{idx}"/>')
            wb_rels.append(
                f'<Relationship Id="rId{idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{idx}.xml"/>'
            )
            zf.writestr(f"xl/worksheets/sheet{idx}.xml", _sheet_xml(rows))
        wb_rels.append("</Relationships>")

        zf.writestr(
            "xl/workbook.xml",
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f'<sheets>{"".join(wb_sheets)}</sheets></workbook>',
        )
        zf.writestr("xl/_rels/workbook.xml.rels", "".join(wb_rels))

    return buf.getvalue()
