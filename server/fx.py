"""Tipos de cambio: cuántos pesos (MXN) vale una unidad de cada moneda.

Los captura una persona; ARCA no inventa ni supone ninguno. Con ellos suma la cartera y convierte los precios que
entran a un presupuesto en otra moneda. Cada moneda guarda cuándo y quién la actualizó por última
vez, para que se note si alguna está vieja.
"""

from __future__ import annotations
import json
import math
import re
from typing import Any, Dict

import db
from pricing import BASE_CURRENCY as BASE

SETTING = "fx_rates"
_CODE = re.compile(r"^[A-Z]{3}$")


def load() -> Dict[str, Any]:
    setting = db.get_setting(SETTING)
    return {"base": BASE, "rates": json.loads(setting["value"]) if setting else {}}


def save(raw: Any, who: str) -> Dict[str, Any]:
    """Cambia solo las monedas que recibe; una vacía queda sin tipo de cambio. ValueError si algo no es válido."""
    rates: Dict[str, Dict[str, Any]] = load()["rates"]
    for raw_code, value in (raw if isinstance(raw, dict) else {}).items():
        code = str(raw_code).strip().upper()
        if code == BASE:
            continue
        if value in (None, ""):
            rates.pop(code, None)
            continue
        if not _CODE.match(code):
            raise ValueError(f"«{str(raw_code)[:10]}» no es una moneda válida.")
        try:
            rate = float(value)
        except (TypeError, ValueError):
            rate = math.nan
        if not math.isfinite(rate) or not 0 < rate <= 1_000_000:
            raise ValueError(f"El tipo de cambio de {code} debe ser un número mayor que cero.")
        if rates.get(code, {}).get("rate") != rate:
            rates[code] = {"rate": rate, "updatedAt": db.utc_now(), "updatedBy": who}
    db.set_setting(SETTING, json.dumps(rates), who)
    return load()
