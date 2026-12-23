"""Cotizar en pesos: moneda del catálogo, las plantillas y los documentos, folios que no se repiten y datos de ejemplo."""

import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)

import db
import ingest
import rag
from pricing import convert, convert_cost
from test_revisions import ServerCase

RATES = {"USD": {"rate": 18.5}, "EUR": {"rate": 20}}


class ConvertTests(unittest.TestCase):
    def test_never_assumes_one_to_one(self):
        self.assertEqual(convert(5, "GBP", "GBP", {}), 5)
        self.assertEqual(convert(2, "USD", "MXN", RATES), 37)
        self.assertEqual(convert(37, "MXN", "USD", RATES), 2)
        self.assertEqual(convert(20, "USD", "EUR", RATES), 18.5)
        self.assertIsNone(convert(2, "GBP", "MXN", RATES))
        self.assertIsNone(convert(2, "MXN", "GBP", RATES))
        self.assertIsNone(convert(2, "USD", "MXN", {}))

    def test_costs_keep_enough_decimals(self):
        self.assertEqual(convert_cost(22, "USD", "MXN", {"USD": {"rate": 18.4321}}), 405.51)
        self.assertEqual(convert_cost(0.85, "MXN", "USD", RATES), 0.0459)
        self.assertEqual(convert_cost(1.23456, "MXN", "MXN", RATES), 1.23456)  # sin convertir no se redondea
        self.assertIsNone(convert_cost(1, "MXN", "GBP", RATES))


class OwnDatabase(unittest.TestCase):
    """Con su propia base de datos, para no tocar la de las demás pruebas."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="arca-moneda-", ignore_cleanup_errors=True)
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "propia.db"
        patcher = mock.patch.object(db, "DB_PATH", self.path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def ids(self):
        return {b["id"] for b in db.list_budgets()}


class MigrationTests(OwnDatabase):
    def test_what_had_no_currency_stays_in_dollars(self):
        conn = sqlite3.connect(self.path)
        conn.executescript("""
            CREATE TABLE catalog_resources (id TEXT PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL,
                domain TEXT NOT NULL, uom TEXT NOT NULL, unit_cost REAL NOT NULL, supplier TEXT DEFAULT '', notes TEXT DEFAULT '',
                updated_at TEXT NOT NULL);
            CREATE TABLE upa_templates (id TEXT PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, domain TEXT NOT NULL,
                uom TEXT NOT NULL, description TEXT DEFAULT '', components_json TEXT NOT NULL, updated_at TEXT NOT NULL);
            INSERT INTO catalog_resources VALUES ('r1', 'C-1', 'Panel', 'material', 'general', 'hoja', 13.5, '', '', '2026-01-01');
            INSERT INTO upa_templates VALUES ('t1', 'P-1', 'Muro', 'general', 'm2', '', '[]', '2026-01-01');
        """)
        conn.close()
        for _ in range(2):  # la segunda vez no cambia nada
            db.init_db()
        self.assertEqual([(r["id"], r["unitCost"], r["currency"]) for r in db.list_catalog()], [("r1", 13.5, "USD")])
        self.assertEqual([(t["id"], t["currency"]) for t in db.list_templates()], [("t1", "USD")])

        # Una pantalla abierta desde antes no manda la moneda: se conserva la guardada.
        db.save_catalog_item({**db.list_catalog()[0], "currency": "MXN", "unitCost": 250})
        saved = db.save_catalog_item({"id": "r1", "name": "Panel", "unitCost": 260})
        self.assertEqual((saved["currency"], db.list_catalog()[0]["currency"]), ("MXN", "MXN"))
        db.save_template({**db.list_templates()[0], "currency": "mxn "})
        self.assertEqual(db.save_template({"id": "t1", "name": "Muro"})["currency"], "MXN")


class SampleTests(OwnDatabase):
    def test_removed_samples_never_come_back(self):
        db.init_db()
        seeds = self.ids()
        self.assertEqual({b["id"] for b in db.list_budgets() if b.get("sample")}, seeds)
        self.assertEqual(db.list_budgets(samples=False), [])

        # Moverle el estado no lo hace de nadie; ponerle otro cliente, sí.
        first, second, *rest = db.list_budgets()
        self.assertTrue(db.save_budget({**first, "status": "approved"})["sample"])
        mine = db.save_budget({**second, "clientName": "Juan Pérez"})
        self.assertNotIn("sample", mine)
        with db.get_conn() as conn:
            self.assertFalse(any('"sample"' in r["payload"] for r in conn.execute("SELECT payload FROM budgets")))

        self.assertEqual(set(db.delete_samples()), seeds - {mine["id"]})
        self.assertEqual(self.ids(), {mine["id"]})
        self.assertEqual(db.delete_samples(), [])
        db.delete_budget(mine["id"])
        for item in db.list_catalog():
            db.delete_catalog_item(item["id"])
        for tpl in db.list_templates():
            db.delete_template(tpl["id"])
        db.init_db()  # como al reiniciar el servidor
        self.assertEqual((self.ids(), db.list_catalog(), db.list_templates()), (set(), [], []))

    def test_an_older_database_with_work_does_not_get_them_back_either(self):
        db.init_db()
        with db.get_conn() as conn:  # así estaba una base anterior a que se anotara cuáles ya entraron
            conn.execute("DELETE FROM seed_log")
            conn.execute("DELETE FROM budgets WHERE id != 'bdg-interiors-01'")
        db.init_db()
        db.delete_samples()
        db.init_db()
        self.assertEqual(self.ids(), set())


class CodeTests(OwnDatabase):
    def new(self, code="COT", **extra):
        return db.create_budget({"code": code, "title": "Casa", "issueDate": "2026-12-22", "sections": [], **extra})

    def test_a_number_is_never_given_twice(self):
        db.init_db()  # trae COT-2026-014 de ejemplo, que no cuenta para numerar
        self.assertEqual([self.new()["code"] for _ in range(3)], ["COT-2026-001", "COT-2026-002", "COT-2026-003"])
        last = self.new()
        db.delete_budget(last["id"])
        self.assertEqual(self.new()["code"], "COT-2026-005")

        # Sigue al más alto que alguien haya puesto a mano, y cada serie y cada año llevan su cuenta.
        db.save_budget({**self.new(), "code": "COT-2026-012"})
        self.assertEqual(self.new()["code"], "COT-2026-013")
        self.assertEqual(self.new()["code"], "COT-2026-015")  # el 014 lo usa el de ejemplo
        self.assertEqual(self.new("IMP")["code"], "IMP-2026-001")
        self.assertEqual(self.new(issueDate="2027-01-02")["code"], "COT-2027-001")
        self.assertEqual(self.new("")["code"], "COT-2026-016")

    def test_copies_do_not_repeat_either(self):
        db.init_db()
        original = self.new()["code"]
        self.assertEqual(self.new("OBRA 7")["code"], "OBRA 7")
        self.assertEqual([self.new(f"{original}-REV")["code"] for _ in range(3)],
                         [f"{original}-REV", f"{original}-REV-2", f"{original}-REV-3"])
        self.assertEqual(self.new(original)["code"], f"{original}-2")
        self.assertEqual(self.new()["code"], "COT-2026-002")


class DocumentCurrencyTests(unittest.TestCase):
    def test_reads_what_a_cell_says(self):
        for text, expected in {
            "MXN": "MXN", "Moneda: dólares": "USD", "M.N.": "MXN", "pesos mexicanos": "MXN", "us$": "USD", "€": "EUR", "CAD": "CAD",
            "Moneda: MXN · T.C. USD 18.50": "MXN", "$": None, "": None, "Peso: 20 kg": None, "academia": None, "usda": None,
        }.items():
            self.assertEqual(ingest.read_currency(text), expected, text)

    def extract(self, *extra):
        rows = ["Código,Concepto,Unidad,Cantidad,Precio unitario", "A-1,Muro de tablaroca,m2,10,$640", *extra]
        return ingest.extract_document("\n".join(rows).encode("utf-8"), "obra.csv")

    def test_documents_are_in_pesos_unless_they_say_otherwise(self):
        silent = self.extract()
        self.assertEqual((silent["currency"], silent["warnings"]), ("MXN", [ingest.CURRENCY_WARNING]))
        for note, expected in (("Precios en dólares", "USD"), ("Precios en pesos", "MXN"), ("Total (EUR)", "EUR")):
            doc = self.extract(note)
            self.assertEqual((doc["currency"], doc["warnings"]), (expected, []), note)
        # «Planos en CAD» no son dólares canadienses, y con dos monedas no se adivina.
        self.assertEqual(self.extract("Planos en CAD")["currency"], "MXN")
        both = self.extract("Pagos en pesos o en USD")
        self.assertEqual((both["currency"], both["warnings"]), ("MXN", [ingest.CURRENCY_WARNING]))


class StatsTests(unittest.TestCase):
    def stats(self, *refs, currency="MXN", rates=RATES, uom=""):
        items = [
            {"id": f"h{i}", "name": "Muro de tablaroca", "uom": u, "unitPrice": price, "currency": cur}
            for i, (price, cur, u) in enumerate(refs)
        ]
        catalog = [{"id": "c1", "name": "Muro de tablaroca", "uom": "m2", "unitCost": 1, "currency": "MXN"}]
        return rag.search_memory("muro de tablaroca", items, [], [], catalog, currency=currency, rates=rates, uom_filter=uom)["priceStats"]

    def test_only_the_same_unit_in_the_same_currency(self):
        found = [(400, "MXN", "m2"), (20, "USD", "m²"), (90000, "MXN", "lote"), (300, "GBP", "m2")]
        stats = self.stats(*found)
        self.assertEqual(
            (stats["count"], stats["min"], stats["avg"], stats["max"], stats["uom"], stats["currency"], stats["withoutRate"]),
            (2, 370, 385, 400, "m2", "MXN", ["GBP"]))
        self.assertEqual(self.stats(*found, currency="USD")["max"], 21.62)
        self.assertEqual(self.stats(*found, uom="lote")["avg"], 90000)
        # Sin tipo de cambio no se inventa: queda fuera y se dice cuál falta.
        stats = self.stats((20, "USD", "m2"), rates={})
        self.assertEqual((stats["count"], stats["withoutRate"]), (0, ["USD"]))

    def test_loose_inputs_count_only_when_there_is_nothing_else(self):
        self.assertEqual(self.stats()["max"], 1)
        self.assertEqual(self.stats((400, "MXN", "m2"))["min"], 400)


class ApiTests(ServerCase):
    def test_catalog_csv_with_and_without_currency(self):
        def load(text, **extra):
            status, body = self.req("POST", "/api/catalog/import-csv", {"csv": text, **extra})
            for item in body.get("imported", []):
                self.addCleanup(db.delete_catalog_item, item["id"])
            return status, body

        before = len(db.list_catalog())
        status, body = load("name,unitCost,moneda\nTornillo,0.85,\nPanel,13.5,USD\nCanal,20,pesos\n", currency="MXN")
        self.assertEqual((status, [(i["name"], i["currency"]) for i in body["imported"]]),
                         (200, [("Tornillo", "MXN"), ("Panel", "USD"), ("Canal", "MXN")]))
        self.assertEqual(load("name,unitCost\nCinta,9\n")[1]["imported"][0]["currency"], "USD")  # como antes de guardar la moneda
        status, body = load("name,unitCost,currency\nCinta,9,MXN\nPija,1,doblones\n")
        self.assertEqual((status, body["error"]), (400, "No reconozco la moneda «doblones» del renglón 3. Usa MXN, USD, EUR…"))
        self.assertEqual(len(db.list_catalog()), before + 4)  # si un renglón está mal no entra ninguno

    def test_samples_are_marked_and_are_not_a_reference(self):
        listed = self.req("GET", "/api/budgets")[1]["budgets"]
        sample = next(b for b in listed if b["id"] == "bdg-construction-01")
        self.assertTrue(sample["sample"])
        found = self.req("POST", "/api/memory/search", {"query": sample["sections"][0]["items"][0]["name"], "limit": 50})[1]
        self.assertFalse([r for r in found["results"] if r["docId"] == sample["id"]])
        self.assertEqual(self.req("GET", "/api/memory/search?q=tablaroca&currency=usd")[1]["priceStats"]["currency"], "USD")


if __name__ == "__main__":
    unittest.main()
