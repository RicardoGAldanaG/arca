"""Cuantificación desde planos, imágenes y modelos 3D.

- PDF e imágenes (planos, fotos, renders, croquis): Gemini los lee y devuelve cantidades de obra
  con la operación que las justifica.
- Modelos 3D, IFC y DXF: el navegador mide la geometría y manda un resumen; Gemini lo interpreta
  como partidas. Sin IA, la interfaz usa las partidas que armó el navegador.
- En todos los casos se buscan precios de referencia en la Memoria (presupuestos, plantillas,
  catálogo y documentos históricos).
"""

from __future__ import annotations

import base64
import binascii
import json
import math
from typing import Any, Dict, List, Optional, Tuple

import gemini
import materials
import rag
from ingest import normalize_uom

MAX_MEDIA_BYTES = 7 * 1024 * 1024  # el archivo viaja en base64 dentro de un cuerpo JSON de máximo 10 MB
MAX_SUMMARY_CHARS = 200_000
MAX_ITEMS = 150
MAX_NOTES = 2000
MAX_RULES = 6000
RULES_KEY = "takeoff_rules"
MIN_PRICE_SCORE = 2.0
#: Referencias de precio por partida, elegidas entre las más parecidas de la Memoria.
PRICE_CANDIDATES = 4
PRICE_POOL = 30
#: Secciones de respaldo que no ayudan a buscar precios (se comparan sin acentos).
_GENERIC_SECTIONS = {"cuantificacion", "componentes del modelo", "elementos del plano", "superficies"}
#: Palabras que no dicen qué trabajo es (para hallar el «núcleo» de un concepto).
_HEAD_SKIP = set(
    rag.tokenize(
        "suministro colocacion instalacion aplicacion fabricacion habilitado elaboracion montaje area areas "
        "sombreada sombreado cerrada cerradas capa superficie superficies acabado acabados elemento elementos "
        "componente componentes pieza piezas modelo plano total parte trabajo trabajos servicio servicios partida "
        "concepto ejecucion construccion mano obra incluye mm cm ml pza kg lote"
    )
)

DOCUMENT_TYPES = [
    "plano_arquitectonico",
    "plano_de_instalaciones",
    "plano_de_mobiliario",
    "corte_o_fachada",
    "foto_de_obra",
    "render",
    "croquis",
    "modelo_3d",
    "dibujo_cad",
    "otro",
]
CONFIDENCE = ("alta", "media", "baja")
DOMAIN_LABELS = {
    "construction": "Construcción / ingeniería",
    "manufacturing": "Manufactura / fabricación de muebles",
    "services": "Servicios / diseño de interiores",
    "general": "General",
}
# Unidades que se consideran la misma al sugerir precios.
_UOM_GROUPS = ({"m", "ml"}, {"pza", "unidad"})

SYSTEM_PROMPT = """Eres el asistente de cuantificación de ARCA, una app de presupuestos de obra, interiorismo y fabricación de muebles en México.
Tu trabajo: leer planos, fotos, renders, croquis o resúmenes de modelos 3D y convertirlos en cantidades de obra (generadores) listas para presupuestar.

Reglas:
1. Usa unidades métricas: m2, ml, m3, pza, kg, lote, servicio. Escribe números con punto decimal y sin separador de miles.
2. Lee primero la escala, las cotas y los textos. Las cotas escritas mandan sobre lo que se ve a ojo. Si hay escala gráfica o numérica, úsala.
3. En "basis" explica de dónde sale cada cantidad, con la operación (por ejemplo: "4.20 × 3.15 m según cotas = 13.23 m2").
4. No inventes. Si no hay escala ni cotas, no calcules áreas ni longitudes: cuenta piezas y explica en "warnings" qué falta.
5. "confidence": "alta" si sale de cotas o datos explícitos; "media" si se dedujo con la escala o medidas típicas; "baja" si es estimación visual.
6. En fotos y renders identifica elementos, materiales y acabados. Solo estima medidas si hay una referencia de tamaño (puerta, azulejo, persona) y márcalas con confianza baja.
7. Nombra cada concepto como partida de presupuesto, en español ("Muro de tablaroca 12.7 mm a 2 caras", "Piso porcelánico 60×60 cm"). Incluye el material si el archivo lo dice o se ve con claridad; si no, no lo supongas. Si un nombre del vocabulario de la empresa corresponde al mismo trabajo y material, úsalo tal cual.
8. En "section" propone el capítulo del presupuesto (Preliminares, Albañilería, Acabados, Carpintería, Instalación eléctrica, Mobiliario, etc.).
9. Usa "space" cuando la cantidad sea de un espacio concreto y no repitas la misma cantidad dos veces.
10. Responde solo con JSON que siga el esquema."""

TASK_MEDIA = (
    "Analiza este archivo ({kind}, nombre «{filename}») y devuelve las cantidades de obra que se pueden obtener de él. "
    "Indica qué tipo de documento es, su escala, sus espacios con área y las partidas cuantificadas."
)
TASK_SUMMARY = (
    "ARCA midió un modelo 3D, IFC o dibujo DXF y te manda el resumen en JSON. Las medidas ya están calculadas con la "
    "geometría: no las cambies. Conviértelas en partidas de presupuesto con nombre claro. Puedes derivar cantidades "
    "(muros a dos caras, pintura, zoclo, canto de tableros) explicando la operación en basis. Los nombres de capas, "
    "bloques y componentes los puso quien dibujó: interprétalos. Usa documentType \"modelo_3d\" o \"dibujo_cad\"."
)

_ITEM_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "concept": {"type": "STRING"},
        "section": {"type": "STRING"},
        "uom": {"type": "STRING"},
        "quantity": {"type": "NUMBER"},
        "basis": {"type": "STRING"},
        "space": {"type": "STRING", "nullable": True},
        "confidence": {"type": "STRING", "enum": list(CONFIDENCE)},
    },
    "required": ["concept", "section", "uom", "quantity", "basis", "confidence"],
    "propertyOrdering": ["concept", "section", "uom", "quantity", "basis", "space", "confidence"],
}

RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "documentType": {"type": "STRING", "enum": DOCUMENT_TYPES},
        "summary": {"type": "STRING"},
        "scale": {"type": "STRING", "nullable": True},
        "totalAreaM2": {"type": "NUMBER", "nullable": True},
        "spaces": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "name": {"type": "STRING"},
                    "areaM2": {"type": "NUMBER", "nullable": True},
                    "perimeterM": {"type": "NUMBER", "nullable": True},
                    "heightM": {"type": "NUMBER", "nullable": True},
                },
                "required": ["name"],
                "propertyOrdering": ["name", "areaM2", "perimeterM", "heightM"],
            },
        },
        "items": {"type": "ARRAY", "items": _ITEM_SCHEMA},
        "warnings": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
    "required": ["documentType", "summary", "spaces", "items", "warnings"],
    "propertyOrdering": ["documentType", "summary", "scale", "totalAreaM2", "spaces", "items", "warnings"],
}


class TakeoffError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def config(rules_setting: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    setting = rules_setting or {}
    return {
        "aiEnabled": gemini.enabled(),
        "fastModel": gemini.model_for("rapido"),
        "proModel": gemini.model_for("preciso"),
        "rules": setting.get("value", ""),
        "rulesUpdatedAt": setting.get("updated_at"),
        "rulesUpdatedBy": setting.get("updated_by") or "",
        "maxMediaMB": MAX_MEDIA_BYTES // (1024 * 1024),
    }


def sniff_media(content_b64: str) -> Optional[str]:
    """Reconoce el tipo real por sus primeros bytes (no se confía en la extensión ni en el tipo declarado)."""
    try:
        head = base64.b64decode(content_b64[:24])
    except (binascii.Error, ValueError):
        return None
    if head.startswith(b"%PDF"):
        return "application/pdf"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[4:8] == b"ftyp" and head[8:12] in (b"heic", b"heix", b"hevc", b"heim", b"heis", b"mif1", b"msf1"):
        return "image/heic"
    return None


def decoded_size(content_b64: str) -> int:
    n = len(content_b64)
    return n * 3 // 4 - content_b64[-2:].count("=") if n else 0


def vocabulary(templates: List[Dict[str, Any]], catalog: List[Dict[str, Any]], limit: int = 160) -> List[str]:
    """Nombres de plantillas APU y del catálogo (con unidad) para que la IA use el lenguaje de la empresa."""
    out: List[str] = []
    seen = set()
    for row in list(templates) + list(catalog):
        name = str(row.get("name") or "").strip()[:90]
        key = name.lower()
        if not name or key in seen:
            continue
        seen.add(key)
        out.append(f"{name} ({row.get('uom') or 'unidad'})")
        if len(out) >= limit:
            break
    return out


def analyze(
    body: Dict[str, Any],
    *,
    rules: str,
    templates: List[Dict[str, Any]],
    catalog: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Ejecuta el análisis pedido por la interfaz. mode: 'media' (PDF/imagen), 'summary' (modelo medido) o 'prices'."""
    mode = str(body.get("mode") or "media")
    if mode == "prices":
        return _result(source="local", items=normalize_items(body.get("items")), document_type=body.get("documentType"))

    notes = str(body.get("notes") or "")[:MAX_NOTES]
    domain = str(body.get("domain") or "general")
    currency = str(body.get("currency") or "MXN").upper()[:3]
    quality = "preciso" if body.get("quality") == "preciso" else "rapido"
    context = _context_text(notes, rules, domain, currency, vocabulary(templates, catalog))

    if mode == "summary":
        summary = body.get("modelSummary")
        if not isinstance(summary, dict):
            raise TakeoffError("Falta el resumen del modelo.")
        summary_json = json.dumps(summary, ensure_ascii=False)
        if len(summary_json) > MAX_SUMMARY_CHARS:
            raise TakeoffError("El resumen del modelo es demasiado grande para interpretarlo con IA.", 413)
        parts: List[Dict[str, Any]] = [
            {"text": f"{TASK_SUMMARY}\n\n{context}\n\nResumen medido por ARCA (JSON):\n{summary_json}"}
        ]
    elif mode == "media":
        content = str(body.get("contentBase64") or "")
        if content.startswith("data:") and "," in content[:120]:
            content = content.split(",", 1)[1]
        if not content:
            raise TakeoffError("Falta el archivo.")
        mime = sniff_media(content)
        if not mime:
            raise TakeoffError("Para leer con IA usa un PDF o una imagen PNG, JPG, WEBP o HEIC.", 415)
        if decoded_size(content) > MAX_MEDIA_BYTES:
            raise TakeoffError(
                f"El archivo pesa más de {MAX_MEDIA_BYTES // (1024 * 1024)} MB. Exporta solo las hojas necesarias o reduce la imagen.",
                413,
            )
        kind = "plano o documento PDF" if mime == "application/pdf" else "imagen"
        filename = str(body.get("filename") or "archivo")[:120]
        parts = [gemini.inline_part(mime, content), {"text": TASK_MEDIA.format(kind=kind, filename=filename) + "\n\n" + context}]
    else:
        raise TakeoffError("Tipo de análisis desconocido.")

    model = gemini.model_for(quality)
    res = gemini.generate_json(
        parts,
        model=model,
        schema=RESPONSE_SCHEMA,
        system=SYSTEM_PROMPT,
        timeout=240 if quality == "preciso" else 150,
    )
    raw = res["data"]
    if not isinstance(raw, dict):
        raise gemini.GeminiError("Gemini devolvió una respuesta inesperada.", 502)
    out = _result(
        source="ia",
        items=normalize_items(raw.get("items")),
        document_type=raw.get("documentType"),
        summary=raw.get("summary"),
        scale=raw.get("scale"),
        total_area=raw.get("totalAreaM2"),
        spaces=raw.get("spaces"),
        warnings=raw.get("warnings"),
    )
    out["model"] = res.get("model") or model
    out["usage"] = res.get("usage") or {}
    return out


def attach_prices(
    items: List[Dict[str, Any]],
    *,
    historical_items: List[Dict[str, Any]],
    budgets: List[Dict[str, Any]],
    templates: List[Dict[str, Any]],
    catalog: List[Dict[str, Any]],
) -> None:
    """Agrega a cada partida hasta 4 referencias de la Memoria y cuál conviene usar (misma unidad, trabajo y material)."""
    references = find_references(
        items, historical_items=historical_items, budgets=budgets, templates=templates, catalog=catalog
    )
    for it, (slim, usable) in zip(items, references):
        # Las que sirven van primero: así no las tapan otras parecidas de otro material.
        order = usable + [i for i in range(len(slim)) if i not in usable]
        it["candidates"] = [slim[i] for i in order[:PRICE_CANDIDATES]]
        it["suggestedIndex"] = 0 if usable else None


def find_references(
    items: List[Dict[str, Any]],
    *,
    historical_items: List[Dict[str, Any]],
    budgets: List[Dict[str, Any]],
    templates: List[Dict[str, Any]],
    catalog: List[Dict[str, Any]],
) -> List[Tuple[List[Dict[str, Any]], List[int]]]:
    """Por cada partida ({concept, uom, section}): lo parecido que hay en la Memoria y los índices de lo que sirve
    para comparar su precio, lo mejor primero (misma unidad, trabajo y material)."""
    if not items:
        return []
    corpus = (historical_items, budgets, templates, catalog)
    ranked = rag.search_many([(it["concept"], it["uom"]) for it in items], *corpus, limit=PRICE_POOL)
    # Nombres medidos como «Áreas cerradas (capa AREAS)» casi no coinciden: se reintenta agregando la sección.
    retry = [
        i
        for i, (it, found) in enumerate(zip(items, ranked))
        if (not found or found[0]["score"] < MIN_PRICE_SCORE)
        and it.get("section")
        and rag.normalize_text(str(it["section"])) not in _GENERIC_SECTIONS
    ]
    if retry:
        again = rag.search_many(
            [(f'{items[i]["concept"]} {items[i]["section"]}', items[i]["uom"]) for i in retry], *corpus, limit=PRICE_POOL
        )
        for i, found in zip(retry, again):
            if found and (not ranked[i] or found[0]["score"] > ranked[i][0]["score"]):
                ranked[i] = found
    out: List[Tuple[List[Dict[str, Any]], List[int]]] = []
    for it, found in zip(items, ranked):
        slim = [_slim_match(c) for c in found]
        for c in slim:
            c["material"] = materials.compare(it["concept"], c["name"], c["description"])
        section = str(it.get("section") or "")
        head = _heads(it["concept"]) or ([] if rag.normalize_text(section) in _GENERIC_SECTIONS else _heads(section))
        out.append((slim, _usable(slim, it["uom"], head[0] if head else "")))
    return out


def _heads(text: str, count: int = 1) -> List[str]:
    """Primeras palabras con significado, que dicen qué trabajo es: «Pintura vinílica en muros» → [pintura]."""
    found: List[str] = []
    for token in rag.tokenize(text):
        if token not in _HEAD_SKIP and not any(ch.isdigit() for ch in token):
            found.append(token)
            if len(found) == count:
                break
    return found


def _usable(slim: List[Dict[str, Any]], uom: str, head: str = "") -> List[int]:
    """Referencias que se pueden sugerir, la mejor primero: misma unidad, buena coincidencia, el mismo trabajo y el
    mismo material.

    - Trabajo: la palabra principal del concepto debe estar al inicio del nombre de la referencia. Un muro no toma
      «Pintura vinílica en muros» ni la pintura un «Muro de tablaroca», pero «Inodoro (WC)» sí sirve para un WC.
    - Material: una cubierta de granito no toma el precio de una de HPL ni el de una que no dice de qué es. Si es la
      partida la que no lo dice, se sugiere y la interfaz pide confirmarlo. Con el mismo trabajo y material basta,
      aunque los nombres se parezcan poco: «Cubierta de cuarzo» y «Cubierta Silestone».
    - Una partida completa (presupuesto, histórico o APU) gana a un insumo suelto del catálogo, que es solo el material.
    """
    fits = [
        i
        for i, c in enumerate(slim)
        if (c["score"] >= MIN_PRICE_SCORE or (head and c.get("material") == "same"))
        and same_uom(c["uom"], uom)
        and (not head or head in _heads(c["name"], 2))
        and c.get("material") not in ("different", "ref_unknown")
    ]
    return sorted(fits, key=lambda i: slim[i]["sourceKind"] == "catalog")


def normalize_items(raw_items: Any) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for it in (raw_items if isinstance(raw_items, list) else [])[:MAX_ITEMS]:
        if not isinstance(it, dict):
            continue
        concept = _text(it.get("concept") or it.get("name"), 200)
        qty = _num(it.get("quantity"))
        if not concept or qty is None or qty <= 0:
            continue
        confidence = str(it.get("confidence") or "media").lower()
        items.append(
            {
                "concept": concept,
                "section": _text(it.get("section"), 80) or "Cuantificación",
                "uom": _uom(it.get("uom")),
                "quantity": round(qty, 3),
                "basis": _text(it.get("basis"), 400),
                "space": _text(it.get("space"), 120) or None,
                "confidence": confidence if confidence in CONFIDENCE else "media",
            }
        )
    return items


def same_uom(a: str, b: str) -> bool:
    ua, ub = _uom(a), _uom(b)
    return ua == ub or any(ua in g and ub in g for g in _UOM_GROUPS)


def _result(
    *,
    source: str,
    items: List[Dict[str, Any]],
    document_type: Any = None,
    summary: Any = None,
    scale: Any = None,
    total_area: Any = None,
    spaces: Any = None,
    warnings: Any = None,
) -> Dict[str, Any]:
    doc_type = str(document_type or "otro")
    clean_spaces = []
    for sp in (spaces if isinstance(spaces, list) else [])[:100]:
        if not isinstance(sp, dict) or not _text(sp.get("name"), 120):
            continue
        clean_spaces.append(
            {
                "name": _text(sp.get("name"), 120),
                "areaM2": _positive(sp.get("areaM2")),
                "perimeterM": _positive(sp.get("perimeterM")),
                "heightM": _positive(sp.get("heightM")),
            }
        )
    return {
        "source": source,
        "documentType": doc_type if doc_type in DOCUMENT_TYPES else "otro",
        "summary": _text(summary, 1500),
        "scale": _text(scale, 120) or None,
        "totalAreaM2": _positive(total_area),
        "spaces": clean_spaces,
        "items": items,
        "warnings": [w for w in (_text(x, 300) for x in (warnings if isinstance(warnings, list) else [])[:20]) if w],
    }


def _context_text(notes: str, rules: str, domain: str, currency: str, vocab: List[str]) -> str:
    lines = [
        f"Giro del presupuesto: {DOMAIN_LABELS.get(domain, 'General')}. Moneda: {currency}.",
        "Indicaciones de quien cotiza: " + (notes.strip() or "ninguna."),
        "Reglas de cuantificación de la empresa: " + (rules.strip() or "ninguna."),
    ]
    if vocab:
        lines.append(
            "Vocabulario de la empresa (plantillas APU y catálogo). Si un concepto corresponde, usa ese nombre tal cual:\n"
            + "\n".join(f"- {v}" for v in vocab)
        )
    return "\n".join(lines)


def _slim_match(c: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": c.get("id"),
        "sourceKind": c.get("sourceKind"),
        "sourceLabel": c.get("sourceLabel") or "",
        "date": c.get("date") or "",
        "code": c.get("code") or "",
        "name": c.get("name") or "",
        "description": str(c.get("description") or "")[:200],
        "uom": c.get("uom") or "unidad",
        "unitCost": float(c.get("unitCost") or 0),
        "unitPrice": float(c.get("unitPrice") or 0),
        "currency": c.get("currency") or "USD",
        "components": c.get("components") or [],
        "score": float(c.get("score") or 0),
    }


def _uom(raw: Any) -> str:
    uom = normalize_uom(str(raw or ""))
    return "ml" if uom == "m" else uom


def _text(value: Any, limit: int) -> str:
    return str(value).strip()[:limit] if value is not None else ""


def _num(value: Any) -> Optional[float]:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or abs(num) > 1e9:
        return None
    return num


def _positive(value: Any) -> Optional[float]:
    num = _num(value)
    return round(num, 3) if num is not None and num > 0 else None
