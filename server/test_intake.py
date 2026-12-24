"""Insumos de un documento de la Memoria: qué se propone, con cuál del catálogo se relaciona y cómo se guarda."""
from __future__ import annotations

import http.client
import json
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import _testdb  # noqa: E402,F401
import app as server_app  # noqa: E402
import db  # noqa: E402
import ingest  # noqa: E402
import intake  # noqa: E402

CATALOG = [
    ("cemento", "MAT-001", "Cemento Portland Tipo I (bulto 50 kg)", "bulto"),
    ("arena", "MAT-002", "Arena de Río Lavada", "m3"),
    ("varilla", "MAT-004", 'Varilla Corrugada de Acero #4 (1/2")', "kg"),
    ("panel", "MAT-005", 'Panel de Yeso 1/2" (1.22x2.44m)', "hoja"),
    ("poste", "MAT-006", 'Poste Metálico Galvanizado 3-5/8" (3m)', "pza"),
    ("piso", "MAT-007", "Piso Porcelánico 60x60cm", "m2"),
    ("adhesivo", "MAT-008", "Adhesivo Pega-Porcelanato (20 kg)", "bulto"),
    ("cubierta", "MFG-M05", "Cubierta Compacta HPL 18mm", "m2"),
    ("tornillos", "MFG-M04", "Kit de Tornillería Inoxidable M8", "juego"),
    ("oficial", "MO-001", "Oficial Albañil / Acabados", "hr"),
    ("ayudante", "MO-002", "Ayudante General de Obra", "hr"),
    ("andamio", "EQP-002", "Andamio Rodante y Nivel Láser", "hr"),
    ("tubo4", "", 'Tubo de PVC sanitario 4"', "m"),
    ("tubo2", "", 'Tubo de PVC sanitario 2"', "m"),
    ("refri", "RF-900X", "Refrigerador panelable Marca Alfa RF900X", "pza"),
    ("tarja", "554433", "Tarja de cocina Alfa compuesta 76 cm (554433)", "pza"),
    ("instala", "", "Instalación de lavavajillas", "servicio"),
]


def resource(key, code, name, uom, cost=100.0, currency="MXN"):
    return {"id": key, "code": code, "name": name, "category": "material", "domain": "general", "uom": uom,
            "unitCost": cost, "currency": currency, "supplier": "", "notes": ""}


def document(*items, currency="MXN", domain="construction", title="obra norte"):
    return {"id": "d1", "title": title, "currency": currency, "domain": domain, "items": list(items)}


def line(name, uom="pza", **extra):
    return {"code": "", "name": name, "description": "", "uom": uom, "unitCost": 0, "costEstimated": True,
            "unitPrice": 100.0, "netUnitPrice": None, "components": [], **extra}


class MatchTest(unittest.TestCase):
    """Con cuál del catálogo se relaciona cada nombre."""

    @classmethod
    def setUpClass(cls):
        cls.known = intake._Catalog([resource(*row) for row in CATALOG], {})

    def match(self, name, uom, code=""):
        return self.known.match([{"name": name, "uom": uom, "code": code, "cost": 100.0}], "MXN")[0]

    def found(self, name, uom, code=""):
        match = self.match(name, uom, code)
        return (match["kind"], match["item"]["id"]) if match else None

    def check(self, kind, cases):
        for name, uom, wanted in cases:
            with self.subTest(name=name, uom=uom):
                self.assertEqual(self.found(name, uom), (kind, wanted) if kind else None)

    def test_same_input(self):
        self.check("same", [
            ("CEMENTO PORTLAND TIPO I, BULTO 50KG", "saco", "cemento"),
            ("Piso porcelanico 60 × 60 cm", "m²", "piso"),
            ("Tubo de PVC sanitario 4”", "ml", "tubo4"),
            ("Refrigerador Alfa RF900X", "unidad", "refri"),  # el mismo modelo de fabricante
        ])

    def test_same_code(self):
        self.assertEqual(self.found("Refrigerador Alfa", "pza", "rf-900x"), ("same", "refri"))
        # La misma clave en algo que no tiene nada que ver es casualidad.
        self.assertIsNone(self.found("Silla de comedor", "pza", "RF-900X"))

    def test_similar_input_is_asked(self):
        self.check("similar", [
            ("Cemento gris", "bulto", "cemento"),
            ("Cemento Portland 50 kg", "pza", "cemento"),
            ("Arena de río", "m3", "arena"),
            ('Varilla 1/2"', "kg", "varilla"),
            ("Varilla corrugada 1/2 grado 42", "kg", "varilla"),
            ('Tablaroca 1/2" 1.22 x 2.44 m', "hoja", "panel"),
            ('Poste galvanizado 3 5/8"', "pza", "poste"),
            ("Pegazulejo 20 kg", "bulto", "adhesivo"),
            ("Oficial albañil", "hr", "oficial"),
            ("Ayudante general", "hr", "ayudante"),
            ("Andamio", "hr", "andamio"),
            ("Instalación de lavavajillas panelable", "servicio", "instala"),
        ])

    def test_other_input_is_new(self):
        self.check(None, [
            ("Cemento gris 25 kg", "bulto", ""),  # otra presentación
            ('Varilla 3/8"', "kg", ""),  # otra medida
            ('Tablaroca 5/8"', "hoja", ""),
            ("Piso porcelánico 20x120", "m2", ""),
            ("Kit de tornillería inoxidable M10", "juego", ""),
            ("Refrigerador panelable Beta RB700Y", "pza", ""),  # otro modelo
            ("Tarja de cocina Alfa compuesta 60 cm (554499)", "pza", ""),
            ("Cubierta de granito", "m2", ""),  # otro material
            ("Canal metálico galvanizado", "pza", ""),  # otra cosa del mismo material
            ("Oficial electricista", "hr", ""),
            ("Colocación de piso porcelánico 60x60", "m2", ""),  # colocarlo no es comprarlo
            ("Suministro y colocación de piso porcelánico", "m2", ""),
            ("Tepetate", "m3", ""),
        ])

    def test_other_unit_cannot_be_compared(self):
        match = self.match("Cemento Portland Tipo I (bulto 50 kg)", "kg")
        self.assertEqual((match["kind"], match["comparable"]), ("similar", False))
        # Por pieza o por bulto es lo mismo: los dos cuentan.
        match = self.match("Cemento Portland Tipo I (bulto 50 kg)", "pza")
        self.assertEqual((match["kind"], match["comparable"]), ("similar", True))
        self.assertIsNone(self.found("Ayudante general", "jornal"))

    def test_same_name_from_two_suppliers(self):
        twice = [resource("caro", "", "Clavo 2 1/2", "kg", 60.0), resource("barato", "", "Clavo 2 1/2", "kg", 2.5, "USD")]
        nail = {"name": "Clavo 2 1/2", "uom": "kg", "code": "", "cost": 46.0}
        closest = lambda rates: intake._Catalog(twice, rates).match([nail], "MXN")[0]["item"]["id"]
        self.assertEqual(closest({"USD": {"rate": 18.0}}), "barato")
        self.assertEqual(closest({}), "caro")  # sin tipo de cambio no se puede comparar el otro

    def test_two_lines_of_the_document_are_two_inputs(self):
        entry = lambda name: {"name": name, "uom": "m3", "code": "", "cost": 100.0}
        # Sola se parece a la que ya hay; junto a esa misma, el documento dice que son dos.
        alone, = self.known.match([entry("Arena de río fina")], "MXN")
        self.assertEqual(alone["kind"], "similar")
        same, other = self.known.match([entry("Arena de río lavada"), entry("Arena de río fina")], "MXN")
        self.assertEqual((same["kind"], other), ("same", None))


class ProposalTest(unittest.TestCase):
    """Qué insumos se sacan del documento."""

    def inputs(self, *items, **doc):
        return intake.review(document(*items, **doc), [], {})

    def test_breakdown_or_the_line_itself(self):
        part = {"category": "labor", "code": "MO-9", "name": "Oficial pintor", "uom": "hora", "unitCost": 90}
        found = self.inputs(
            line("Pintura en muros", "m2", components=[part, {"category": "material", "name": "Pintura", "uom": "L", "unitCost": 0}]),
            line("Campana de cocina", unitPrice=8000.0),
            line("Vista lateral", unitPrice=0),
        )
        self.assertEqual([(i["name"], i["uom"], i["category"], i["cost"], i["basis"]) for i in found["inputs"]], [
            ("Oficial pintor", "hr", "labor", 90.0, "cost"),
            ("Campana de cocina", "pza", "material", 8000.0, "price"),
        ])
        self.assertEqual(found["unpriced"], 2)
        self.assertNotIn("items", found["doc"])

    def test_breakdown_without_prices_falls_back_to_the_line(self):
        found = self.inputs(line("Closet", unitPrice=900.0, components=[{"name": "Tablero", "uom": "hoja"}, "basura"]))
        self.assertEqual([i["name"] for i in found["inputs"]], ["Closet"])

    def test_real_cost_wins_and_an_assumed_one_never_enters(self):
        cases = [
            ("costo del documento", {"unitCost": 80, "costEstimated": False}, (80.0, "cost")),
            ("supuesto", {"unitCost": 75, "costEstimated": True}, (100.0, "price")),
            ("supuesto, con precio neto", {"unitCost": 67.5, "costEstimated": True, "netUnitPrice": 90}, (90.0, "price")),
            ("indexado antes de anotarlo", {"unitCost": 75, "costEstimated": None}, (100.0, "price")),
            ("indexado antes, sobre el neto", {"unitCost": 67.5, "costEstimated": None, "netUnitPrice": 90}, (90.0, "price")),
            ("indexado antes, con costo real", {"unitCost": 82, "costEstimated": None}, (82.0, "cost")),
            ("solo costo", {"unitCost": 82, "costEstimated": False, "unitPrice": 0}, (82.0, "cost")),
        ]
        for label, values, expected in cases:
            with self.subTest(label):
                only = self.inputs(line("Silla", **values))["inputs"][0]
                self.assertEqual((only["cost"], only["basis"]), expected)

    def test_repeated_input_is_one_row_with_its_usual_price(self):
        cement = lambda cost: line("Muro", "m2", components=[{"category": "material", "name": "Cemento gris", "uom": "bulto", "unitCost": cost}])
        only, = self.inputs(cement(200), cement(210), cement(200), cement(195))["inputs"]
        self.assertEqual((only["cost"], only["uses"], only["costRange"]), (200.0, 4, [195.0, 210.0]))
        only, = self.inputs(cement(200), cement(200.5))["inputs"]
        self.assertIsNone(only["costRange"])
        # Con otra unidad es otro insumo.
        self.assertEqual(len(self.inputs(line("Pija", "pza"), line("PIJA", "unidad"), line("Pija", "kg"))["inputs"]), 2)

    def test_code_made_up_by_the_reader_is_dropped(self):
        codes = ["HIS-001", "PDF-012", "imp-3", "12", "1.02.3", "0812", "MAT-7"]
        found = self.inputs(*[line(f"Cosa {'x' * n}", code=code) for n, code in enumerate(codes, start=1)])
        self.assertEqual([i["code"] for i in found["inputs"]], ["", "", "", "", "", "0812", "MAT-7"])

    def test_supplier_comes_first_in_the_title(self):
        self.assertEqual(self.inputs(line("Silla"), title="Cocinas Alfa · REF-9 · Cocina")["supplier"], "Cocinas Alfa")
        self.assertEqual(self.inputs(line("Silla"), title="cotizacion final v2")["supplier"], "")

    def test_category_is_proposed(self):
        cases = [
            ("Horno de 60 cm", "pza", "general", "material"),
            ("Suministro de cemento", "bulto", "construction", "material"),
            ("Instalación de campana", "servicio", "general", "subcontract"),
            ("Suministro y colocación de plafón", "pza", "construction", "subcontract"),
            ("Flete a obra", "viaje", "general", "subcontract"),
            ("Muro de tablaroca", "m2", "construction", "subcontract"),
            ("Cubierta de cuarzo", "m2", "manufacturing", "material"),
            ("Paleta de colores", "m2", "services", "subcontract"),
            ("Oficial carpintero", "hr", "manufacturing", "labor"),
            ("Grúa titán", "hora", "construction", "equipment"),
            ("Renta de andamio", "día", "construction", "equipment"),
        ]
        for name, uom, domain, expected in cases:
            with self.subTest(name=name):
                self.assertEqual(self.inputs(line(name, uom), domain=domain)["inputs"][0]["category"], expected)


class ReaderTest(unittest.TestCase):
    """El lector de documentos anota si el costo venía o lo supuso."""

    def test_csv(self):
        only_price = ingest.extract_document("Concepto,Unidad,Cantidad,Precio Unitario\nSilla,pza,2,100\n".encode(), "a.csv")
        self.assertEqual([(i["unitCost"], i["costEstimated"]) for i in only_price["items"]], [(75.0, True)])
        with_cost = ingest.extract_document("Concepto,Unidad,Cantidad,Costo Unitario,Precio Unitario\nSilla,pza,2,60,100\n".encode(), "a.csv")
        self.assertEqual([(i["unitCost"], i["costEstimated"]) for i in with_cost["items"]], [(60.0, False)])

    def test_text_lines(self):
        items, _ = ingest._extract_items_from_pdf_lines(["A-1 Losa de concreto m2 80 1250.00 100000.00"])
        self.assertEqual((items[0]["unitCost"], items[0]["costEstimated"]), (937.5, True))


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        db.init_db()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_app.BudgetHandler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def request(self, method, path, payload=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1], timeout=10)
        try:
            conn.request(method, path, None if payload is None else json.dumps(payload), {"Content-Type": "application/json"})
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def catalog(self):
        return {item["name"]: item for item in db.list_catalog()}

    def row(self, name, **extra):
        return {"name": name, "category": "material", "domain": "general", "uom": "pza", "unitCost": 10, "currency": "MXN", **extra}

    def test_from_the_document_to_the_catalog_and_back(self):
        status, saved = self.request("POST", "/api/memory/docs", {
            "title": "Muebles Gama · Q-1", "filename": "q1.csv", "currency": "MXN", "domain": "manufacturing",
            "items": [line("Banco de prueba uno", unitPrice=500.0, unitCost=375.0), line("Banco de prueba dos", unitPrice=800.0, unitCost=600.0)],
        })
        self.assertEqual(status, 201)
        path = f"/api/memory/docs/{saved['id']}/inputs"
        status, found = self.request("GET", path)
        self.assertEqual((status, found["supplier"], found["doc"]["currency"]), (200, "Muebles Gama", "MXN"))
        self.assertEqual([(i["name"], i["cost"], i["basis"], i["match"]) for i in found["inputs"]], [
            ("Banco de prueba uno", 500.0, "price", None), ("Banco de prueba dos", 800.0, "price", None),
        ])

        status, answer = self.request("POST", "/api/catalog/batch", {"items": [self.row("Banco de prueba uno", unitCost=500)]})
        self.assertEqual(status, 200)
        added = next(i for i in answer["items"] if i["name"] == "Banco de prueba uno")
        self.assertEqual((added["unitCost"], added["currency"]), (500.0, "MXN"))

        # Al volver a revisarlo ya se reconoce, así que no se duplica.
        _, again = self.request("GET", path)
        self.assertEqual([i["match"] and (i["match"]["kind"], i["match"]["item"]["id"]) for i in again["inputs"]], [("same", added["id"]), None])
        self.request("POST", "/api/catalog/batch", {"items": [{**added, "unitCost": 550}]})
        self.assertEqual(self.catalog()["Banco de prueba uno"]["unitCost"], 550.0)
        self.assertEqual(sum(name == "Banco de prueba uno" for name in self.catalog()), 1)

    def test_all_or_nothing(self):
        before = self.catalog()
        cases = [
            ([], 400, "No hay insumos"),
            (None, 400, "No hay insumos"),
            ([self.row("Pieza buena"), self.row(" ")], 400, "número 2"),
            ([self.row("Pieza buena"), self.row("Pieza sin costo", unitCost=0)], 400, "Pieza sin costo"),
            ([self.row("Pieza buena"), self.row("Pieza rara", unitCost="abc")], 400, "Pieza rara"),
            ([self.row("Pieza buena"), self.row("Pieza sin moneda", currency="")], 400, "moneda"),
            ([self.row("Pieza buena"), self.row("Pieza borrada", id="res-nadie")], 409, "Pieza borrada"),
            ([self.row("Pieza dos veces", id="res-mat-sand"), self.row("Pieza dos veces", id="res-mat-sand", unitCost=9)], 400, "dos veces"),
        ]
        for items, status, text in cases:
            with self.subTest(text=text):
                got, answer = self.request("POST", "/api/catalog/batch", {"items": items})
                self.assertEqual(got, status)
                self.assertIn(text, answer["error"])
        self.assertEqual(self.catalog(), before)

    def test_what_is_saved_is_clean(self):
        self.request("POST", "/api/catalog/batch", {"items": [self.row("  Pieza   limpia ", uom="piezas", category="otra", domain="x", currency="pesos")]})
        kept = self.catalog()["Pieza limpia"]
        self.assertEqual([kept[k] for k in ("uom", "category", "domain", "currency")], ["pza", "material", "general", "MXN"])

    def test_missing_document(self):
        self.assertEqual(self.request("GET", "/api/memory/docs/no-existe/inputs")[0], 404)

    def test_old_database_gets_the_new_column(self):
        with db.get_conn() as conn:
            conn.execute("ALTER TABLE historical_items DROP COLUMN cost_estimated")
        doc = {"title": "Vieja", "items": [line("Repisa", unitPrice=100.0, unitCost=75.0, costEstimated=None)]}
        db.init_db()
        saved = db.save_historical_doc(doc)
        self.assertIsNone(db.get_historical_doc(saved["id"])["items"][0]["costEstimated"])
        only = self.request("GET", f"/api/memory/docs/{saved['id']}/inputs")[1]["inputs"][0]
        self.assertEqual((only["cost"], only["basis"]), (100.0, "price"))


if __name__ == "__main__":
    unittest.main()
