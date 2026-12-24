"""Insumos de un documento de la Memoria, comparados con los que ya tiene el catálogo.

Aquí nada se guarda: se propone qué agregar y a cuál se parece. La persona lo revisa, lo corrige y decide.
"""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from functools import lru_cache
from typing import Any, Dict, FrozenSet, Iterable, List, NamedTuple, Optional, Set, Tuple

import ingest
import materials
import rag
from pricing import convert

CATEGORIES = ("material", "labor", "equipment", "subcontract")
DOMAINS = ("construction", "manufacturing", "services", "general")
MAX_BATCH = 2000
MAX_DETAIL = 300
#: Dentro de un documento, el mismo insumo con una diferencia menor a esta es el mismo precio.
SAME_PRICE = 0.005

#: Claves que pone ARCA cuando el documento no trae, o números de renglón: no identifican al insumo.
_NOT_A_CODE = re.compile(r"(?:HIS|PDF|IMP)-\d+|\d{1,3}(?:\.\d{1,3})*", re.I)

#: Con qué empieza el nombre de un trabajo que se contrata hecho, y no el de algo que se compra.
_HIRED = frozenset(
    rag.tokenize(
        "instalación colocación montaje armado fabricación transformación aplicación habilitado flete acarreo transporte "
        "maniobras retiro desmontaje demolición limpieza excavación relleno trazo nivelación levantamiento diseño modelado "
        "render proyecto asesoría asesoramiento consultoría supervisión capacitación mantenimiento reparación ajuste "
        "servicio visita gestión honorarios estudio"
    )
)
_RENTED = frozenset(rag.tokenize("renta alquiler arrendamiento"))
_MACHINES = frozenset(
    rag.tokenize(
        "grúa retroexcavadora excavadora revolvedora vibrador compactadora bailarina andamio montacargas camión generador "
        "compresor cortadora router láser horno cabina torno fresadora dobladora prensa soldadora máquina equipo herramienta"
    )
)


# ----------------------------------------------------------------------------
# Qué trae el documento
# ----------------------------------------------------------------------------


def review(doc: Dict[str, Any], catalog: List[Dict[str, Any]], rates: Dict[str, Any]) -> Dict[str, Any]:
    """Los insumos con precio del documento, cada uno con el del catálogo que le corresponde o se le parece."""
    entries, unpriced = _entries(doc)
    inputs = _merge(entries)
    matches = _Catalog(catalog, rates).match(inputs, doc["currency"])
    return {
        "doc": {key: value for key, value in doc.items() if key != "items"},
        # «Cocinas Alfa · REF-001 · Cocina a medida»: quien cotiza va primero. Un título suelto suele ser el del archivo.
        "supplier": doc["title"].split(" · ")[0].strip() if " · " in doc["title"] else "",
        "inputs": [{**entry, "match": match} for entry, match in zip(inputs, matches)],
        "unpriced": unpriced,
    }


def _entries(doc: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], int]:
    """Lo que trae precio, y cuántos renglones no.

    Si la partida viene desglosada son sus insumos. Si no, es la partida misma: un equipo, una instalación o un flete que se
    cotizó por separado también es algo que se compra."""
    found: List[Dict[str, Any]] = []
    unpriced = 0
    for item in doc["items"]:
        parts = [c for c in item.get("components") or [] if isinstance(c, dict)]
        priced = [c for c in parts if _positive(c.get("unitCost"))]
        if priced:
            found += [_entry(c, _positive(c["unitCost"]), "cost", c.get("category")) for c in priced]
            unpriced += len(parts) - len(priced)
            continue
        cost, basis = _cost_of(item)
        if cost:
            found.append(_entry(item, cost, basis, _category(item, doc["domain"])))
        else:
            unpriced += 1
    return found, unpriced


def _entry(source: Dict[str, Any], cost: float, basis: str, category: Any) -> Dict[str, Any]:
    code = _text(source.get("code"), 40)
    return {
        "code": "" if _NOT_A_CODE.fullmatch(code) else code,
        "name": _text(source.get("name"), 200) or "Insumo sin nombre",
        "category": category if category in CATEGORIES else "material",
        "uom": ingest.normalize_uom(_text(source.get("uom"), 20)),
        "cost": cost,
        "basis": basis,
        "detail": _text(source.get("description"), MAX_DETAIL),
    }


def _cost_of(item: Dict[str, Any]) -> Tuple[float, str]:
    """Lo que costaría comprarlo: el costo que dice el documento o, si solo trae precios, lo que cobra quien lo hizo."""
    cost = _positive(item.get("unitCost"))
    if cost and not ingest.cost_is_assumed(item):
        return cost, "cost"
    return _positive(item.get("netUnitPrice")) or _positive(item.get("unitPrice")), "price"


def _category(item: Dict[str, Any], domain: str) -> str:
    """Propone dónde va lo que se cotizó sin desglose. La persona puede cambiarlo."""
    uom = ingest.uom_key(item.get("uom"))
    first = next((w for w in rag.tokenize(str(item.get("name") or "")) if w != "suministro"), "")
    if first in _RENTED:
        return "equipment"
    if uom in ("hr", "día"):
        return "equipment" if first in _MACHINES else "labor"
    if first in _HIRED or uom in ("servicio", "viaje", "lote") or domain == "services":
        return "subcontract"
    # En un presupuesto de obra, lo que se mide por m2, m3 o ml es un trabajo terminado.
    return "subcontract" if domain == "construction" and uom in ("m2", "m3", "m") else "material"


def _merge(entries: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Un renglón por insumo: el mismo puede venir en muchas partidas, y no siempre con el mismo precio."""
    groups: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
    for entry in entries:
        groups[_squash(entry["name"]), ingest.uom_key(entry["uom"])].append(entry)
    merged = []
    for same in groups.values():
        costs = Counter(entry["cost"] for entry in same)
        usual = max(costs, key=lambda cost: (costs[cost], cost))
        low, high = min(costs), max(costs)
        merged.append({
            **next(entry for entry in same if entry["cost"] == usual),
            "uses": len(same),
            "costRange": [low, high] if high - low > SAME_PRICE * high else None,
        })
    return merged


# ----------------------------------------------------------------------------
# Con cuál del catálogo se corresponde
# ----------------------------------------------------------------------------

#: Unidades que cuentan piezas: el documento puede decir «pza» de lo que en el catálogo está por «bulto».
_COUNTED = frozenset(["pza", "bulto", "hoja", "juego", "caja", "cubeta", "rollo", "paquete", "tramo"])
#: Palabras de la presentación, que no dicen qué es.
_PACKAGING = frozenset(
    rag.tokenize(
        "suministro kg gr mm cm mt ml lt litro pulgada pulg pie calibre bulto saco caja cubeta rollo pieza pza juego unidad "
        "medida grado tipo marca modelo color"
    )
)
#: Parte de las palabras que dos nombres deben compartir para que valga la pena preguntar si son lo mismo.
_ALIKE, _ALIKE_MATERIAL = 0.6, 0.5

_UNIT = r"(?:kg|gr?|mm|cm|mts?|ml?|lts?|l|in|pulg|ft|hp|kw|w|v|a|hz|psi)"
_DIMENSION = re.compile(rf"\d+(?:x\d+)*{_UNIT}?|(?:mm|cm|mt?|ft|in)[23]")
#: Una medida: 60, 1.22, 1/2, 3-5/8. Los números de una clave como RSDU36R no lo son.
_NUMBER = re.compile(rf"(?<![a-z\d.,/])(?:(?:(1?\d)[ -])?(\d+)/(\d+)|(\d+(?:[.,]\d+)?))(?={_UNIT}?(?![a-z\d]))")


class _Traits(NamedTuple):
    """Lo que dice un nombre, separado para poder compararlo."""

    #: Sin medidas, y con cada material dicho de una sola forma.
    words: Tuple[str, ...]
    numbers: FrozenSet[float]
    #: Claves de fabricante: RSDU36R, 443083.
    models: FrozenSet[str]


@lru_cache(maxsize=8192)
def _traits(name: str) -> _Traits:
    text = rag.strip_accents(name).lower().replace("×", "x").replace("⁄", "/")
    tokens = re.findall(r"[a-z\d]+", text)
    models = frozenset(
        t for t in tokens if (len(t) >= 5 if t.isdigit() else any(map(str.isdigit, t)) and not _DIMENSION.fullmatch(t))
    )
    numbers = set()
    for whole, top, bottom, plain in _NUMBER.findall(re.sub(r"(?<=\d)\s*x\s*(?=\d)", " x ", text)):
        if plain and plain not in models:
            numbers.add(float(plain.replace(",", ".")))
        elif top and int(bottom):
            numbers.add(round(int(whole or 0) + int(top) / int(bottom), 4))
    words = [w for w in dict.fromkeys(materials.plain_words(name)) if not any(map(str.isdigit, w))]
    return _Traits(tuple(w for w in words if w not in _PACKAGING) or tuple(words), frozenset(numbers), models)


def _likeness(a: _Traits, b: _Traits) -> float:
    """Qué tanto se parecen dos nombres, de 0 a 1. Cero si algo dice que son cosas distintas."""
    if not a.words or not b.words:
        return 0.0
    # Otro modelo u otra medida es otro insumo, aunque el nombre sea casi igual.
    if a.models and b.models and not a.models & b.models:
        return 0.0
    if a.numbers and b.numbers and not a.numbers & b.numbers and not a.models & b.models:
        return 0.0
    # Lo que es va al principio: un canal galvanizado no es un poste galvanizado, ni colocar piso es comprarlo.
    if a.words[0] not in b.words[:2] and b.words[0] not in a.words[:2]:
        return 0.0
    if (a.words[0] in _HIRED) != (b.words[0] in _HIRED):
        return 0.0
    shared = len(set(a.words) & set(b.words))
    ratio = 2 * shared / (len(a.words) + len(b.words))
    # Si el insumo es el material mismo, basta menos para preguntar: «Cemento gris» y «Cemento Portland».
    enough = _ALIKE_MATERIAL if a.words[0] == b.words[0] and a.words[0] in materials.NAMES else _ALIKE
    # «Varilla 1/2"» es una forma corta de «Varilla corrugada de acero 1/2"».
    return ratio if ratio >= enough or shared == min(len(a.words), len(b.words)) else 0.0


class _Catalog:
    """El catálogo, ordenado para no comparar cada insumo contra todos."""

    def __init__(self, items: Iterable[Dict[str, Any]], rates: Dict[str, Any]):
        self._rates = rates
        self._by_name: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        self._near: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for item in items:
            self._by_name[_squash(item["name"])].append(item)
            for clue in self._clues(item["name"], item.get("code")):
                self._near[clue].append(item)

    @staticmethod
    def _clues(name: str, code: Any) -> List[str]:
        """Dos insumos que se corresponden comparten al menos una de estas pistas."""
        traits = _traits(name)
        return list({*traits.words[:2], *traits.models, *filter(None, [_squash(str(code or ""))])})

    def match(self, entries: List[Dict[str, Any]], currency: str) -> List[Optional[Dict[str, Any]]]:
        """Por cada insumo del documento: el mismo del catálogo (``kind`` 'same'), el que más se le parece ('similar') o
        None si es nuevo.

        ``comparable`` dice si sus precios son por la misma medida; si no, no se puede tomar uno por el otro."""
        same = [self._same(entry, currency) for entry in entries]
        # Lo que el documento separa en dos renglones son dos cosas: el que ya es de uno no se le parece a otro.
        taken = {item["id"] for item in same if item}
        found = [(item, item or self._similar(entry, taken)) for entry, item in zip(entries, same)]
        return [
            item and {"kind": "same" if exact else "similar", "item": item, "comparable": _comparable(item["uom"], entry["uom"])}
            for entry, (exact, item) in zip(entries, found)
        ]

    def _same(self, entry: Dict[str, Any], currency: str) -> Optional[Dict[str, Any]]:
        """Mismo nombre y unidad, o misma clave o modelo de fabricante en algo que también se llama parecido."""
        found = [item for item in self._by_name.get(_squash(entry["name"]), ()) if ingest.same_uom(item["uom"], entry["uom"])]
        if not found:
            mine, code = _traits(entry["name"]), _squash(entry["code"])
            for item in self._nearby(entry):
                theirs = _traits(item["name"])
                same_code = code and code == _squash(str(item.get("code") or "")) and set(mine.words) & set(theirs.words)
                same_model = mine.models & theirs.models and _likeness(mine, theirs)
                if (same_code or same_model) and ingest.same_uom(item["uom"], entry["uom"]):
                    found.append(item)

        def distance(item: Dict[str, Any]) -> float:
            listed = convert(float(item["unitCost"] or 0), item["currency"], currency, self._rates)
            return math.inf if listed is None else abs(listed - entry["cost"])

        # Puede haber varios, de distintos proveedores: el de precio más cercano.
        return min(found, key=distance, default=None)

    def _similar(self, entry: Dict[str, Any], taken: Set[str]) -> Optional[Dict[str, Any]]:
        mine = _traits(entry["name"])
        alike = {
            item["id"]: (_likeness(mine, _traits(item["name"])), item)
            for item in self._nearby(entry)
            if item["id"] not in taken
            and _comparable(item["uom"], entry["uom"])
            and materials.compare(entry["name"], item["name"]) != "different"
        }
        likeness, item = max(alike.values(), key=lambda pair: pair[0], default=(0.0, None))
        if likeness:
            return item
        # Mismo nombre con otra unidad: no se puede comparar el precio, pero conviene saberlo.
        return next((it for it in self._by_name.get(_squash(entry["name"]), ()) if it["id"] not in taken), None)

    def _nearby(self, entry: Dict[str, Any]) -> List[Dict[str, Any]]:
        clues = self._clues(entry["name"], entry["code"])
        return list({item["id"]: item for clue in clues for item in self._near.get(clue, ())}.values())


def _comparable(a: Any, b: Any) -> bool:
    ka, kb = ingest.uom_key(a), ingest.uom_key(b)
    return ka == kb or (ka in _COUNTED and kb in _COUNTED)


# ----------------------------------------------------------------------------
# Lo que la persona decidió guardar
# ----------------------------------------------------------------------------


def prepare(rows: Any) -> List[Dict[str, Any]]:
    """Lo que se va a guardar, limpio. Los que traen ``id`` actualizan ese insumo y los demás son nuevos.

    ValueError si a alguno le falta algo: se guarda todo o nada."""
    if not isinstance(rows, list) or not rows:
        raise ValueError("No hay insumos marcados para guardar.")
    if len(rows) > MAX_BATCH:
        raise ValueError(f"Son demasiados insumos a la vez: guarda {MAX_BATCH} como máximo.")
    ready: List[Dict[str, Any]] = []
    updated: Set[str] = set()
    for number, row in enumerate(rows, start=1):
        name = _text(row.get("name"), 200) if isinstance(row, dict) else ""
        if not name:
            raise ValueError(f"Falta el nombre del insumo número {number}.")
        cost = _positive(row.get("unitCost"))
        if not cost:
            raise ValueError(f"Falta el costo de «{name}».")
        currency = ingest.read_currency(row.get("currency"))
        if not currency:
            raise ValueError(f"Falta la moneda de «{name}».")
        item_id = str(row.get("id") or "")
        if item_id in updated:
            raise ValueError(f"«{name}» se actualizaría dos veces con precios distintos: deja solo uno.")
        updated |= {item_id} - {""}
        ready.append({
            **({"id": item_id} if item_id else {}),
            "code": _text(row.get("code"), 40),
            "name": name,
            "category": row.get("category") if row.get("category") in CATEGORIES else "material",
            "domain": row.get("domain") if row.get("domain") in DOMAINS else "general",
            "uom": ingest.normalize_uom(_text(row.get("uom"), 20)),
            "unitCost": cost,
            "currency": currency,
            "supplier": _text(row.get("supplier"), 200),
            "notes": _text(row.get("notes"), 1000),
        })
    return ready


def _squash(text: str) -> str:
    """Para reconocer el mismo nombre aunque cambien acentos, mayúsculas, signos o espacios."""
    return rag.normalize_text(text.replace("×", "x")).replace(" ", "") or text.strip()


def _text(raw: Any, limit: int) -> str:
    return " ".join(str(raw or "").split())[:limit].strip()


def _positive(raw: Any) -> float:
    """El número, o 0 si no sirve como precio."""
    try:
        value = float(raw or 0)
    except (TypeError, ValueError):
        return 0.0
    return value if math.isfinite(value) and value > 0 else 0.0
