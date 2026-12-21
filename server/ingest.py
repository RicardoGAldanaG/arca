"""Extractor estructurado de cotizaciones y presupuestos en XLSX, CSV y PDF.

Funciona 100% con la librería estándar de Python y, si está configurada la
variable de entorno GEMINI_API_KEY, puede apoyarse en Gemini para PDFs complejos
o escaneados.
"""

from __future__ import annotations
import base64
import csv
import io
import json
import os
import re
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import zlib
from typing import Any, Dict, List, Optional, Tuple


UOM_ALIASES = {
    "m2": "m2", "m²": "m2", "sqm": "m2", "mt2": "m2", "metros cuadrados": "m2",
    "m3": "m3", "m³": "m3", "cbm": "m3", "mt3": "m3",
    "m": "m", "ml": "ml", "metro": "m", "metros": "m",
    "kg": "kg", "kgs": "kg", "kilo": "kg", "ton": "ton", "t": "ton",
    "pza": "pza", "pzas": "pza", "pieza": "pza", "piezas": "pza", "pcs": "pza",
    "unidad": "unidad", "unidades": "unidad", "u": "unidad", "und": "unidad", "unit": "unidad", "ea": "unidad",
    "lote": "lote", "lot": "lote", "gl": "lote", "global": "lote", "sg": "lote",
    "juego": "juego", "jgo": "juego", "set": "juego", "kit": "juego",
    "hr": "hr", "hrs": "hr", "h": "hr", "hora": "hr", "horas": "hr",
    "día": "día", "dia": "día", "días": "día", "dias": "día", "day": "día", "jornal": "día",
    "servicio": "servicio", "srv": "servicio", "service": "servicio",
    "bulto": "bulto", "saco": "bulto", "bag": "bulto",
    "hoja": "hoja", "placa": "hoja", "sheet": "hoja",
    "viaje": "viaje", "trip": "viaje",
    "l": "L", "lt": "L", "lts": "L", "litro": "L",
}

KNOWN_UOMS = set(UOM_ALIASES.keys()) | set(UOM_ALIASES.values())


def normalize_uom(raw: str) -> str:
    val = (raw or "").strip()
    if not val:
        return "unidad"
    low = val.lower().rstrip(".")
    return UOM_ALIASES.get(low, val)


def parse_number(raw: Any) -> Optional[float]:
    if raw is None:
        return None
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return float(raw)
    s = str(raw).strip()
    if not s:
        return None
    # Quita símbolos monetarios, espacios y separadores de miles comunes
    cleaned = re.sub(r"[$€£\s]", "", s)
    cleaned = re.sub(r"(USD|MXN|EUR|COP|PEN|CAD|GBP)", "", cleaned, flags=re.IGNORECASE).strip()
    if not cleaned or cleaned in {"-", "—", "N/A"}:
        return None
    # Maneja formatos 1,234.56 o 1.234,56
    if "," in cleaned and "." in cleaned:
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif "," in cleaned:
        parts = cleaned.split(",")
        if len(parts) == 2 and len(parts[1]) in (1, 2):
            cleaned = cleaned.replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    try:
        return float(cleaned)
    except ValueError:
        return None


def _col_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _read_xlsx_sheets(data: bytes) -> List[Tuple[str, List[List[str]]]]:
    """Lee todas las hojas de un .xlsx usando únicamente zipfile + ElementTree."""
    sheets: List[Tuple[str, List[List[str]]]] = []
    with zipfile.ZipFile(io.BytesIO(data), "r") as zf:
        names = set(zf.namelist())
        shared_strings: List[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    text_parts = [
                        el.text or ""
                        for el in si.iter()
                        if el.tag.endswith("}t") or el.tag == "t"
                    ]
                    shared_strings.append("".join(text_parts))

        # Mapa de rId -> target worksheet path
        rels_map: Dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rels_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
            for rel in rels_root:
                rid = rel.attrib.get("Id", "")
                target = rel.attrib.get("Target", "")
                if rid and target:
                    if not target.startswith("xl/"):
                        target = "xl/" + target.lstrip("/")
                    rels_map[rid] = target

        sheet_entries: List[Tuple[str, str]] = []
        if "xl/workbook.xml" in names:
            wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
            for el in wb_root.iter():
                if el.tag.endswith("}sheet") or el.tag == "sheet":
                    title = el.attrib.get("name", "Hoja")
                    rid = next(
                        (v for k, v in el.attrib.items() if k.endswith("}id") or k == "r:id"),
                        "",
                    )
                    target = rels_map.get(rid, "")
                    if target in names:
                        sheet_entries.append((title, target))

        if not sheet_entries:
            for n in sorted(names):
                if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"):
                    sheet_entries.append((n.split("/")[-1], n))

        for title, path in sheet_entries:
            ws_root = ET.fromstring(zf.read(path))
            rows: List[List[str]] = []
            for row_el in ws_root.iter():
                if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                    continue
                row_vals: Dict[int, str] = {}
                max_col = -1
                seq_col = 0
                for c_el in row_el:
                    if not (c_el.tag.endswith("}c") or c_el.tag == "c"):
                        continue
                    ref = c_el.attrib.get("r", "")
                    col_idx = _col_index(ref) if ref else seq_col
                    seq_col = col_idx + 1
                    ctype = c_el.attrib.get("t", "")
                    val = ""
                    if ctype == "inlineStr":
                        val = "".join(
                            t.text or ""
                            for t in c_el.iter()
                            if t.tag.endswith("}t") or t.tag == "t"
                        )
                    else:
                        v_el = next(
                            (ch for ch in c_el if ch.tag.endswith("}v") or ch.tag == "v"),
                            None,
                        )
                        if v_el is not None and v_el.text is not None:
                            if ctype == "s":
                                try:
                                    val = shared_strings[int(v_el.text)]
                                except (ValueError, IndexError):
                                    val = v_el.text
                            else:
                                val = v_el.text
                    if val != "":
                        row_vals[col_idx] = val.strip()
                        max_col = max(max_col, col_idx)
                if max_col >= 0:
                    rows.append([row_vals.get(i, "") for i in range(max_col + 1)])
            sheets.append((title, rows))
    return sheets


def _match_header_col(headers: List[str], patterns: List[str]) -> Optional[int]:
    for idx, h in enumerate(headers):
        norm = re.sub(r"\s+", " ", (h or "").strip().lower())
        for pat in patterns:
            if re.search(pat, norm):
                return idx
    return None


def _extract_items_from_rows(
    rows: List[List[str]],
    default_section: str = "01. Partidas Extraídas",
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    meta: Dict[str, Any] = {}
    items: List[Dict[str, Any]] = []
    if not rows:
        return items, meta

    # Busca metadatos en las primeras filas antes de la tabla
    header_idx: Optional[int] = None
    col_map: Dict[str, Optional[int]] = {}
    for i, row in enumerate(rows[:30]):
        joined = " ".join(c for c in row if c).strip()
        low = joined.lower()
        if "moneda" in low or "currency" in low:
            for c in row:
                if re.fullmatch(r"(USD|MXN|EUR|COP|PEN|CAD|GBP)", c.strip(), re.I):
                    meta["currency"] = c.strip().upper()
        if "cliente" in low or "client" in low:
            vals = [c.strip() for c in row if c.strip() and "cliente" not in c.lower() and "client" not in c.lower()]
            if vals:
                meta.setdefault("client", vals[0])
        if ("superficie" in low or "m2" in low or "m²" in low) and len(row) <= 5:
            for c in row:
                num = parse_number(c)
                if num and 5 <= num <= 100000:
                    meta.setdefault("surfaceM2", num)

        headers = [c.strip() for c in row]
        name_col = _match_header_col(
            headers,
            [r"\bconcepto\b", r"\bdescripci[oó]n\b", r"\bpartida\b", r"\bline item\b", r"\bitem\b", r"\bnombre\b", r"\bactividad\b"],
        )
        price_col = _match_header_col(
            headers,
            [r"precio\s*(unit|neto|lista|p\.?u\.?)?", r"\bp\.?\s*u\.?\b", r"unit\s*price", r"costo\s*unit", r"unit\s*cost", r"importe", r"subtotal", r"total"],
        )
        if name_col is not None and price_col is not None:
            header_idx = i
            col_map = {
                "section": _match_header_col(headers, [r"\bsecci[oó]n\b", r"\bcap[ií]tulo\b", r"\bsection\b", r"\brubro\b"]),
                "code": _match_header_col(headers, [r"\bc[oó]digo\b", r"\bclave\b", r"\bcode\b", r"^#$", r"^no\.?$"]),
                "name": name_col,
                "uom": _match_header_col(headers, [r"\bunidad\b", r"\bum\b", r"\buom\b", r"\bu\.?m\.?\b"]),
                "qty": _match_header_col(headers, [r"\bcantidad\b", r"\bcant\.?\b", r"\bqty\b", r"\bquantity\b", r"\bvolumen\b"]),
                "unitCost": _match_header_col(headers, [r"costo\s*(directo|total)?\s*unit", r"direct\s*unit\s*cost", r"total\s*unit\s*cost", r"costo\s*unit"]),
                "unitPrice": _match_header_col(headers, [r"precio\s*unit", r"p\.?\s*u\.?", r"unit\s*price"]),
                "netUnitPrice": _match_header_col(headers, [r"precio\s*unit.*neto", r"precio\s*neto"]),
                "lineTotal": _match_header_col(headers, [r"importe", r"subtotal", r"total\s*partida"]),
            }
            break

    if header_idx is None:
        return items, meta

    current_section = default_section
    for row in rows[header_idx + 1 :]:
        if not any(c.strip() for c in row):
            continue
        def cell(key: str) -> str:
            idx = col_map.get(key)
            return row[idx].strip() if idx is not None and idx < len(row) else ""

        name = cell("name")
        code = cell("code")
        # Detener si llegamos al bloque de resumen financiero
        low_row = " ".join(row).lower()
        if any(marker in low_row for marker in ("resumen financiero", "total general", "subtotal antes", "grand total", "gran total")):
            if "total general" in low_row or "grand total" in low_row:
                for c in reversed(row):
                    val = parse_number(c)
                    if val is not None and val > 0:
                        meta["grandTotal"] = val
                        break
            continue

        if not name:
            continue

        sec_val = cell("section")
        if sec_val:
            current_section = sec_val

        qty = parse_number(cell("qty"))
        u_cost = parse_number(cell("unitCost"))
        u_price = parse_number(cell("unitPrice"))
        net_price = parse_number(cell("netUnitPrice"))
        line_total = parse_number(cell("lineTotal"))
        uom = normalize_uom(cell("uom"))

        # Si una fila solo tiene nombre sin cantidades ni precios, puede ser encabezado de sección
        if qty is None and u_cost is None and u_price is None and line_total is None:
            if len(name) <= 80:
                current_section = name
            continue

        qty_val = qty if qty is not None else 1.0
        if u_price is None and line_total is not None and qty_val > 0:
            u_price = round(line_total / qty_val, 4)
        if u_price is None and u_cost is not None:
            u_price = u_cost
        if u_cost is None and u_price is not None:
            u_cost = round(u_price * 0.75, 4)
        if line_total is None and u_price is not None:
            line_total = round((net_price if net_price is not None else u_price) * qty_val, 2)

        items.append(
            {
                "sectionTitle": current_section,
                "code": code or f"HIS-{len(items) + 1:03d}",
                "name": name,
                "description": "",
                "uom": uom,
                "quantity": qty_val,
                "unitCost": round(u_cost or 0.0, 4),
                "unitPrice": round(u_price or 0.0, 4),
                "netUnitPrice": round(net_price, 4) if net_price is not None else None,
                "lineTotal": round(line_total or 0.0, 2),
                "components": [],
            }
        )
    return items, meta


def _attach_upa_components(items: List[Dict[str, Any]], rows: List[List[str]]) -> None:
    """Enriquece partidas con sus insumos APU si el Excel trae una hoja de Desglose APU."""
    if not rows or not items:
        return
    header_idx = None
    col_map: Dict[str, Optional[int]] = {}
    for i, row in enumerate(rows[:15]):
        headers = [c.strip() for c in row]
        res_col = _match_header_col(headers, [r"nombre\s*del\s*insumo", r"resource\s*name", r"\binsumo\b", r"componente"])
        item_col = _match_header_col(headers, [r"concepto\s*/?\s*partida", r"line\s*item", r"c[oó]digo\s*partida", r"item\s*code"])
        if res_col is not None and item_col is not None:
            header_idx = i
            col_map = {
                "itemCode": _match_header_col(headers, [r"c[oó]digo\s*partida", r"item\s*code"]),
                "itemName": _match_header_col(headers, [r"concepto\s*/?\s*partida", r"line\s*item"]),
                "category": _match_header_col(headers, [r"categor[ií]a", r"category"]),
                "code": _match_header_col(headers, [r"c[oó]digo\s*insumo", r"resource\s*code"]),
                "name": res_col,
                "uom": _match_header_col(headers, [r"unidad\s*insumo", r"resource\s*uom", r"\bunidad\b"]),
                "qty": _match_header_col(headers, [r"rendimiento", r"qty\s*per\s*unit", r"cant"]),
                "wastePct": _match_header_col(headers, [r"desperdicio", r"waste"]),
                "unitCost": _match_header_col(headers, [r"costo\s*unit.*insumo", r"resource\s*unit\s*cost", r"costo\s*unit"]),
            }
            break

    if header_idx is None:
        return

    by_code = {it["code"].lower(): it for it in items if it.get("code")}
    by_name = {it["name"].lower(): it for it in items if it.get("name")}
    cat_map = {
        "material": "material", "materiales": "material",
        "labor": "labor", "mano de obra": "labor",
        "equipment": "equipment", "equipo": "equipment", "equipos": "equipment",
        "subcontract": "subcontract", "subcontrato": "subcontract", "subcontratos": "subcontract",
    }

    for row in rows[header_idx + 1 :]:
        if not any(c.strip() for c in row):
            continue
        def cell(key: str) -> str:
            idx = col_map.get(key)
            return row[idx].strip() if idx is not None and idx < len(row) else ""

        target = by_code.get(cell("itemCode").lower()) or by_name.get(cell("itemName").lower())
        res_name = cell("name")
        if not target or not res_name:
            continue
        cat_raw = cell("category").lower()
        category = cat_map.get(cat_raw, "material")
        target["components"].append(
            {
                "id": f"comp-{len(target['components']) + 1}",
                "category": category,
                "code": cell("code"),
                "name": res_name,
                "uom": normalize_uom(cell("uom")),
                "quantity": parse_number(cell("qty")) or 1.0,
                "wastePct": parse_number(cell("wastePct")) or 0.0,
                "unitCost": parse_number(cell("unitCost")) or 0.0,
            }
        )


def parse_xlsx_budget(data: bytes, filename: str) -> Dict[str, Any]:
    sheets = _read_xlsx_sheets(data)
    all_items: List[Dict[str, Any]] = []
    merged_meta: Dict[str, Any] = {}
    upa_candidates: List[List[List[str]]] = []

    for title, rows in sheets:
        low_title = title.lower()
        if "desglose" in low_title or "apu" in low_title or "upa" in low_title or "explosion" in low_title or "explosión" in low_title:
            upa_candidates.append(rows)
            continue
        items, meta = _extract_items_from_rows(rows, default_section=title or "01. Partidas")
        all_items.extend(items)
        for k, v in meta.items():
            merged_meta.setdefault(k, v)

    # Si ninguna hoja no-APU tuvo partidas, intenta todas
    if not all_items:
        for title, rows in sheets:
            items, meta = _extract_items_from_rows(rows, default_section=title or "01. Partidas")
            all_items.extend(items)
            for k, v in meta.items():
                merged_meta.setdefault(k, v)

    for rows in upa_candidates:
        _attach_upa_components(all_items, rows)

    return {
        "filename": filename,
        "sourceType": "xlsx",
        "extractor": "Parser XLSX local (Python)",
        "title": merged_meta.get("title") or os.path.splitext(filename)[0].replace("_", " "),
        "client": merged_meta.get("client", ""),
        "currency": merged_meta.get("currency", "USD"),
        "surfaceM2": merged_meta.get("surfaceM2"),
        "grandTotal": merged_meta.get("grandTotal") or round(sum(it["lineTotal"] for it in all_items), 2),
        "items": all_items,
        "warnings": [] if all_items else ["No se detectaron columnas estándar de partidas en las hojas del Excel."],
    }


def parse_csv_budget(data: bytes, filename: str) -> Dict[str, Any]:
    text = ""
    for enc in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    sample = text[:2048]
    delimiter = ";" if sample.count(";") > sample.count(",") else ("\t" if sample.count("\t") > sample.count(",") else ",")
    rows = [[c.strip() for c in r] for r in csv.reader(io.StringIO(text), delimiter=delimiter)]
    items, meta = _extract_items_from_rows(rows, default_section="01. Partidas CSV")
    return {
        "filename": filename,
        "sourceType": "csv",
        "extractor": "Parser CSV local (Python)",
        "title": os.path.splitext(filename)[0].replace("_", " "),
        "client": meta.get("client", ""),
        "currency": meta.get("currency", "USD"),
        "surfaceM2": meta.get("surfaceM2"),
        "grandTotal": meta.get("grandTotal") or round(sum(it["lineTotal"] for it in items), 2),
        "items": items,
        "warnings": [] if items else ["No se detectaron columnas de concepto y precio/importe en el CSV."],
    }


def _decode_pdf_literal(raw: bytes) -> str:
    out = bytearray()
    i = 0
    n = len(raw)
    while i < n:
        b = raw[i]
        if b == 0x5C and i + 1 < n:  # backslash
            nxt = raw[i + 1]
            if nxt in (0x6E, 0x72, 0x74):
                out.append({0x6E: 10, 0x72: 13, 0x74: 9}[nxt])
                i += 2
                continue
            if nxt in (0x28, 0x29, 0x5C):
                out.append(nxt)
                i += 2
                continue
            if 0x30 <= nxt <= 0x37:
                oct_digits = raw[i + 1 : i + 4]
                m = re.match(rb"[0-7]{1,3}", oct_digits)
                if m:
                    out.append(int(m.group(0), 8) & 0xFF)
                    i += 1 + len(m.group(0))
                    continue
        out.append(b)
        i += 1
    try:
        if out.startswith(b"\xfe\xff"):
            return out[2:].decode("utf-16-be", errors="replace")
        return out.decode("cp1252", errors="replace")
    except Exception:
        return out.decode("latin-1", errors="replace")


def _extract_pdf_text_lines(data: bytes) -> List[str]:
    """Extrae líneas de texto de streams PDF (comprimidos o sin comprimir) en Python puro."""
    streams: List[bytes] = []
    for m in re.finditer(rb"stream\r?\n(.*?)\r?\n?endstream", data, re.DOTALL):
        raw_stream = m.group(1)
        try:
            streams.append(zlib.decompress(raw_stream))
        except zlib.error:
            streams.append(raw_stream)

    lines: List[str] = []
    for st in streams:
        if b"BT" not in st and b"Tj" not in st and b"TJ" not in st:
            continue
        for block in re.finditer(rb"BT(.*?)ET", st, re.DOTALL):
            bdata = block.group(1)
            cur_line: List[str] = []
            for tok in re.finditer(rb"(\((?:\\.|[^\\()])*\))\s*Tj|\[(.*?)\]\s*TJ|(?:Td|TD|T\*|Tm)", bdata, re.DOTALL):
                if tok.group(1) is not None:
                    lit = tok.group(1)[1:-1]
                    cur_line.append(_decode_pdf_literal(lit))
                elif tok.group(2) is not None:
                    arr = tok.group(2)
                    parts: List[str] = []
                    for item in re.finditer(rb"\((?:\\.|[^\\()])*\)|-?\d+(?:\.\d+)?", arr):
                        raw_item = item.group(0)
                        if raw_item.startswith(b"("):
                            parts.append(_decode_pdf_literal(raw_item[1:-1]))
                        else:
                            try:
                                if float(raw_item) < -180:
                                    parts.append(" ")
                            except ValueError:
                                pass
                    cur_line.append("".join(parts))
                else:
                    text_line = " ".join("".join(cur_line).split())
                    if text_line:
                        lines.append(text_line)
                    cur_line = []
            if cur_line:
                text_line = " ".join("".join(cur_line).split())
                if text_line:
                    lines.append(text_line)
    return lines


def _extract_items_from_pdf_lines(lines: List[str]) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    meta: Dict[str, Any] = {}
    current_section = "01. Partidas PDF"
    money_re = re.compile(r"([$€£]?\s*\d{1,3}(?:,\d{3})*(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)")

    for line in lines:
        low = line.lower()
        if "moneda" in low or "currency" in low:
            m = re.search(r"\b(USD|MXN|EUR|COP|PEN|CAD|GBP)\b", line, re.I)
            if m:
                meta["currency"] = m.group(1).upper()
        if any(skip in low for skip in ("subtotal", "descuento", "total general", "gran total", "iva ", "vat ", "página ", "page ")):
            if "total general" in low or "gran total" in low:
                nums = [parse_number(x) for x in money_re.findall(line)]
                nums = [n for n in nums if n is not None and n > 0]
                if nums:
                    meta["grandTotal"] = nums[-1]
            continue

        # Patrón típico: [CODIGO] DESCRIPCION UNIDAD CANTIDAD PRECIO_UNIT [IMPORTE]
        tokens = line.split()
        if len(tokens) < 4:
            if 4 <= len(line) <= 70 and re.match(r"^(\d+[\.\)]\s*|[A-ZÁÉÍÓÚÑ0-9\s/-]+)$", line):
                current_section = line
            continue

        # Busca UOM en los tokens
        uom_idx = None
        for idx in range(1, len(tokens) - 1):
            t_clean = tokens[idx].lower().rstrip(".,:")
            if t_clean in KNOWN_UOMS:
                # Verifica que después haya al menos 2 números (cantidad, precio/importe)
                tail_nums = [parse_number(t) for t in tokens[idx + 1 :]]
                valid_nums = [n for n in tail_nums if n is not None]
                if len(valid_nums) >= 2:
                    uom_idx = idx
                    break

        if uom_idx is not None:
            head = tokens[:uom_idx]
            code = ""
            if len(head) >= 2 and re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{1,14}$", head[0]) and any(ch.isdigit() for ch in head[0]):
                code = head[0]
                name = " ".join(head[1:])
            else:
                name = " ".join(head)
            uom = normalize_uom(tokens[uom_idx])
            nums = [n for n in (parse_number(t) for t in tokens[uom_idx + 1 :]) if n is not None]
            if name and len(nums) >= 2:
                qty = nums[0] if nums[0] > 0 else 1.0
                if len(nums) >= 3:
                    unit_price = nums[-2]
                    line_total = nums[-1]
                else:
                    unit_price = nums[1]
                    line_total = round(qty * unit_price, 2)
                items.append(
                    {
                        "sectionTitle": current_section,
                        "code": code or f"PDF-{len(items) + 1:03d}",
                        "name": name,
                        "description": "",
                        "uom": uom,
                        "quantity": qty,
                        "unitCost": round(unit_price * 0.75, 4),
                        "unitPrice": round(unit_price, 4),
                        "netUnitPrice": None,
                        "lineTotal": round(line_total, 2),
                        "components": [],
                    }
                )
    return items, meta


def _extract_pdf_with_gemini(data: bytes, filename: str, api_key: str) -> Optional[Dict[str, Any]]:
    """Usa Gemini REST API (si hay GEMINI_API_KEY) para extraer PDFs escaneados o complejos."""
    model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    prompt = (
        "Extrae la estructura de este presupuesto o cotización en JSON estricto con las llaves: "
        "title (string), client (string), currency (string de 3 letras, ej. MXN o USD), "
        "surfaceM2 (number o null), grandTotal (number o null), y items (array de objetos con: "
        "sectionTitle, code, name, description, uom, quantity, unitCost, unitPrice, lineTotal, "
        "components (array opcional de insumos con category en [material,labor,equipment,subcontract], code, name, uom, quantity, wastePct, unitCost)). "
        "No inventes partidas ni precios que no aparezcan en el documento."
    )
    payload = {
        "contents": [
            {
                "parts": [
                    {"inline_data": {"mime_type": "application/pdf", "data": base64.b64encode(data).decode("ascii")}},
                    {"text": prompt},
                ]
            }
        ],
        "generationConfig": {"response_mime_type": "application/json", "temperature": 0.1},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            result = json.loads(resp.read().decode("utf-8"))
        text = result["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(text)
        raw_items = parsed.get("items") or []
        norm_items = []
        for idx, it in enumerate(raw_items, start=1):
            qty = float(it.get("quantity") or 1)
            u_price = float(it.get("unitPrice") or 0)
            u_cost = float(it.get("unitCost") or (u_price * 0.75))
            l_tot = float(it.get("lineTotal") or (qty * u_price))
            norm_items.append(
                {
                    "sectionTitle": it.get("sectionTitle") or "01. Partidas PDF",
                    "code": it.get("code") or f"PDF-{idx:03d}",
                    "name": it.get("name") or "Partida sin nombre",
                    "description": it.get("description") or "",
                    "uom": normalize_uom(it.get("uom") or "unidad"),
                    "quantity": qty,
                    "unitCost": round(u_cost, 4),
                    "unitPrice": round(u_price, 4),
                    "netUnitPrice": None,
                    "lineTotal": round(l_tot, 2),
                    "components": it.get("components") or [],
                }
            )
        return {
            "filename": filename,
            "sourceType": "pdf",
            "extractor": f"Gemini AI ({model}) + PDF",
            "title": parsed.get("title") or os.path.splitext(filename)[0],
            "client": parsed.get("client") or "",
            "currency": (parsed.get("currency") or "USD").upper(),
            "surfaceM2": parsed.get("surfaceM2"),
            "grandTotal": parsed.get("grandTotal") or round(sum(x["lineTotal"] for x in norm_items), 2),
            "items": norm_items,
            "warnings": [],
        }
    except Exception:
        return None


def parse_pdf_budget(data: bytes, filename: str) -> Dict[str, Any]:
    api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or ""
    if api_key:
        ai_res = _extract_pdf_with_gemini(data, filename, api_key)
        if ai_res and ai_res.get("items"):
            return ai_res

    lines = _extract_pdf_text_lines(data)
    items, meta = _extract_items_from_pdf_lines(lines)
    warnings: List[str] = []
    if not lines:
        warnings.append(
            "El PDF no contiene texto seleccionable (puede ser un documento escaneado). "
            "Configura GEMINI_API_KEY en el servidor para extraer PDFs escaneados automáticamente o captura/importa en Excel/CSV."
        )
    elif not items:
        warnings.append(
            "Se leyó el texto del PDF pero no se detectó una tabla estándar con Unidad + Cantidad + Precio. "
            "Puedes revisar el texto extraído o importar la versión en Excel/CSV."
        )

    return {
        "filename": filename,
        "sourceType": "pdf",
        "extractor": "Parser PDF local (Python)",
        "title": os.path.splitext(filename)[0].replace("_", " "),
        "client": meta.get("client", ""),
        "currency": meta.get("currency", "USD"),
        "surfaceM2": meta.get("surfaceM2"),
        "grandTotal": meta.get("grandTotal") or round(sum(it["lineTotal"] for it in items), 2),
        "items": items,
        "rawPreviewLines": lines[:40],
        "warnings": warnings,
    }


def extract_document(data: bytes, filename: str) -> Dict[str, Any]:
    ext = os.path.splitext(filename.lower())[1]
    if ext == ".xlsx":
        return parse_xlsx_budget(data, filename)
    if ext in (".csv", ".tsv", ".txt"):
        return parse_csv_budget(data, filename)
    if ext == ".pdf":
        return parse_pdf_budget(data, filename)
    raise ValueError(f"Formato no compatible ({ext or 'sin extensión'}). Usa .xlsx, .csv o .pdf.")
