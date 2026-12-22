"""Unit tests for pricing engine, SQLite DB, and XLSX export."""

import io
import sys
import unittest
import zipfile
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)

from pricing import compute_budget, compute_line_item
from xlsx_export import build_budget_xlsx
import db


class PricingEngineTests(unittest.TestCase):
    def test_markup_vs_margin_pricing(self):
        base_item = {
            "id": "i1",
            "code": "A-01",
            "name": "Test Item",
            "uom": "m2",
            "quantity": 10,
            "itemType": "upa",
            "overrideRates": False,
            "components": [
                {"id": "c1", "category": "material", "code": "M1", "name": "Mat", "uom": "kg", "quantity": 2, "wastePct": 10, "unitCost": 10},
                {"id": "c2", "category": "labor", "code": "L1", "name": "Lab", "uom": "hr", "quantity": 1, "wastePct": 0, "unitCost": 28},
            ],
        }
        # Material: 2 * 1.10 * 10 = 22.00; Labor: 28.00 -> Direct = 50.00
        # Overhead 10% = 5.00 -> 55.00; Contingency 0% -> Total Unit Cost = 55.00
        markup_res = compute_line_item(base_item, {"overheadPct": 10, "contingencyPct": 0, "profitPct": 20, "pricingMode": "markup"})
        c_mk = markup_res["computed"]
        self.assertAlmostEqual(c_mk["directUnitCost"], 50.0)
        self.assertAlmostEqual(c_mk["totalUnitCost"], 55.0)
        self.assertAlmostEqual(c_mk["profitAmount"], 11.0)
        self.assertAlmostEqual(c_mk["unitPrice"], 66.0)
        self.assertAlmostEqual(c_mk["lineSubtotal"], 660.0)

        # Gross margin 20%: unitPrice = 55 / (1 - 0.20) = 68.75, profit = 13.75
        margin_res = compute_line_item(base_item, {"overheadPct": 10, "contingencyPct": 0, "profitPct": 20, "pricingMode": "margin"})
        c_mg = margin_res["computed"]
        self.assertAlmostEqual(c_mg["unitPrice"], 68.75)
        self.assertAlmostEqual(c_mg["profitAmount"], 13.75)
        self.assertAlmostEqual(c_mg["effectiveMarginPct"], 20.0)

    def test_interior_design_quote_matches_reference_sheet(self):
        """Cifras de la hoja 'Cotización diseño consultorio dental (cálculos)'."""
        budget = db._seed_interior_design_budget()
        s = compute_budget(budget)["summary"]
        self.assertAlmostEqual(s["subtotalBeforeDiscount"], 28000.00)  # Subtotal de lista
        self.assertAlmostEqual(s["discountAmount"], 8400.00)
        self.assertAlmostEqual(s["netSubtotal"], 19600.00)
        self.assertAlmostEqual(s["taxAmount"], 3136.00)
        self.assertAlmostEqual(s["grandTotal"], 22736.00)
        net_units = [it["computed"]["netUnitPrice"] for sec in compute_budget(budget)["sections"] for it in sec["items"]]
        self.assertEqual(net_units, [35, 28, 35, 3500, 3500, 1820])
        self.assertAlmostEqual(round(s["netSubtotal"] / budget["surfaceM2"], 2), 178.18)  # Precio neto por m²

    def test_net_price_rounding(self):
        """Redondeo a decenas: 47 de lista con 30 % = 32.9 -> 30."""
        budget = {
            "discountType": "percent", "discountValue": 30, "priceRounding": 10, "taxRate": 0,
            "sections": [{"id": "s", "items": [{"id": "i", "quantity": 2, "itemType": "simple", "simpleUnitCost": 47, "components": []}]}],
        }
        out = compute_budget(budget)
        self.assertEqual(out["sections"][0]["items"][0]["computed"]["netUnitPrice"], 30)
        self.assertAlmostEqual(out["summary"]["netSubtotal"], 60)
        self.assertAlmostEqual(out["summary"]["discountAmount"], 34)

    def test_included_tax_is_not_profit(self):
        """Costo 100 y precio 116 con IVA incluido: 16 son del impuesto y no queda utilidad."""
        item = {"id": "i", "quantity": 1, "itemType": "simple", "simpleUnitCost": 100, "components": []}
        budget = {"profitPct": 16, "taxRate": 16, "taxIncluded": True, "sections": [{"id": "s", "items": [item]}]}
        s = compute_budget(budget)["summary"]
        self.assertAlmostEqual(s["grandTotal"], 116)
        self.assertAlmostEqual(s["netProfit"], 0)
        self.assertAlmostEqual(s["grossMarginPct"], 0)
        s = compute_budget({**budget, "taxIncluded": False})["summary"]
        self.assertAlmostEqual(s["netProfit"], 16)
        self.assertAlmostEqual(s["grossMarginPct"], 13.79)

    def test_seed_and_xlsx_generation(self):
        db.init_db()
        budgets = db.list_budgets()
        self.assertGreaterEqual(len(budgets), 3)
        computed = compute_budget(budgets[0])
        self.assertGreater(computed["summary"]["grandTotal"], 0)
        xlsx_bytes = build_budget_xlsx(budgets[0])
        with zipfile.ZipFile(io.BytesIO(xlsx_bytes), "r") as zf:
            names = zf.namelist()
            self.assertIn("xl/workbook.xml", names)
            self.assertIn("xl/worksheets/sheet1.xml", names)
            self.assertIn("xl/worksheets/sheet2.xml", names)
            self.assertIn("xl/worksheets/sheet3.xml", names)


if __name__ == "__main__":
    unittest.main()
