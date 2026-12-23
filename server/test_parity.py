"""Paridad entre el motor de precios de Python (server/pricing.py) y el de TypeScript (src/lib/pricing.ts).

La pantalla calcula con TypeScript y las exportaciones (CSV/XLSX) con Python: si divergen,
el Excel no cuadra con lo que ve el usuario. Este test corre ambos sobre los mismos
presupuestos y compara cada número. Se omite si no hay Node disponible.
"""

import copy
import json
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
ROOT_DIR = SERVER_DIR.parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)
import db
from pricing import compute_budget, convert_cost

PARITY_SCRIPT = ROOT_DIR / "scripts" / "pricing_parity.mjs"
TOLERANCE = 1e-6


def _find_node() -> str | None:
    found = shutil.which("node")
    if found:
        return found
    default = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "nodejs" / "node.exe"
    return str(default) if default.is_file() else None


def _edge_case_budgets(base: dict) -> list[dict]:
    """Variantes de un presupuesto semilla que recorren todas las ramas del cálculo."""
    variants = []

    margin = copy.deepcopy(base)
    margin.update(id="parity-margin", pricingMode="margin", profitPct=25,
                  discountType="percent", discountValue=7.5, taxRate=16, taxIncluded=True)
    variants.append(margin)

    fixed = copy.deepcopy(base)
    fixed.update(id="parity-fixed", discountType="fixed", discountValue=1234.56, taxRate=16, taxIncluded=False)
    first_item = fixed["sections"][0]["items"][0]
    first_item.update(overrideRates=True, overheadPct=3, contingencyPct=2.5, profitPct=40, pricingMode="margin")
    fixed["sections"][0]["items"].append({
        "id": "parity-simple", "code": "S1", "name": "Partida simple", "description": "",
        "uom": "lote", "quantity": 3.333, "itemType": "simple", "simpleUnitCost": 987.654, "components": [],
    })
    variants.append(fixed)

    extreme = copy.deepcopy(base)
    extreme.update(id="parity-extreme", pricingMode="margin", profitPct=150,  # se topa a 99.9
                   discountType="fixed", discountValue=10**12, taxRate=0)  # descuento > subtotal
    variants.append(extreme)

    return variants


@unittest.skipIf(_find_node() is None, "Node.js no está disponible")
class PricingParityTests(unittest.TestCase):
    def _compare(self, py, ts, path: str) -> None:
        if isinstance(py, dict):
            for key, value in py.items():
                if key not in ts:
                    continue  # campos que solo existen de un lado (p. ej. updatedAt)
                self._compare(value, ts[key], f"{path}.{key}")
        elif isinstance(py, list):
            self.assertEqual(len(py), len(ts), f"longitud distinta en {path}")
            for i, (p, t) in enumerate(zip(py, ts)):
                self._compare(p, t, f"{path}[{i}]")
        elif isinstance(py, bool) or py is None or isinstance(py, str):
            self.assertEqual(py, ts, f"valor distinto en {path}")
        elif isinstance(py, (int, float)):
            self.assertLessEqual(abs(py - ts), TOLERANCE, f"{path}: Python={py} TypeScript={ts}")

    def test_python_and_typescript_engines_match(self):
        db.init_db()
        seeds = db.list_budgets()
        self.assertGreaterEqual(len(seeds), 3)
        budgets = seeds + _edge_case_budgets(seeds[0])
        rates = {"USD": {"rate": 18.4321}, "EUR": {"rate": 20.07}}
        # Costos desde un tornillo hasta un equipo, con los que caen justo en la mitad del redondeo.
        costs = [(value, source, target) for value in (0.85, 1.005, 9.99995, 10, 22, 185.005, 640, 28500.55)
                 for source in ("MXN", "USD", "EUR") for target in ("MXN", "USD", "GBP")]

        result = subprocess.run(
            [_find_node(), str(PARITY_SCRIPT)],
            input=json.dumps({"budgets": budgets, "costs": costs, "fx": {"base": "MXN", "rates": rates}}),
            capture_output=True, text=True, encoding="utf-8", cwd=ROOT_DIR, timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        ts_results = json.loads(result.stdout)

        self.assertEqual([convert_cost(*cost, rates) for cost in costs], ts_results["costs"])
        for budget, ts in zip(budgets, ts_results["budgets"]):
            py = compute_budget(copy.deepcopy(budget))
            with self.subTest(budget=budget["id"]):
                self._compare(py["summary"], ts["summary"], "summary")
                self._compare(py["sections"], ts["sections"], "sections")


if __name__ == "__main__":
    unittest.main()
