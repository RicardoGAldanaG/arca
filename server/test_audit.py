"""Auditoría de precios: revisiones automáticas y opinión de la IA (Gemini simulado: no sale nada a internet)."""

import json
import os
import sys
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)

import audit
import db
import gemini
from test_revisions import ServerCase

TODAY = date(2026, 12, 22)


def comp(name="Panel de yeso", cost=100.0, qty=1, **extra):
    return {"id": f"c-{name}", "category": "material", "code": "", "name": name, "uom": "hoja", "quantity": qty,
            "wastePct": 0, "unitCost": cost, **extra}


def line(item_id, name, cost=100.0, qty=10, **extra):
    return {"id": item_id, "code": item_id.upper(), "name": name, "description": "", "uom": "m2", "quantity": qty,
            "itemType": "simple", "simpleUnitCost": cost, "components": [], **extra}


def upa(item_id, name, components, qty=10, **extra):
    return line(item_id, name, 0, qty, itemType="upa", components=components, **extra)


def budget(*items, **extra):
    return {
        "id": "b1", "code": "COT-1", "title": "Oficina de Juan Pérez", "domain": "construction", "status": "draft",
        "currency": "MXN", "clientName": "Juan Pérez", "clientCompany": "Cocinas Alfa", "issueDate": "2026-12-20",
        "validUntil": "2027-01-19", "pricingMode": "markup", "overheadPct": 10, "contingencyPct": 0, "profitPct": 20,
        "discountType": "none", "discountValue": 0, "taxName": "IVA", "taxRate": 16, "taxIncluded": False,
        "notes": "NOTA PARA EL CLIENTE", "internalNotes": "NOTA INTERNA", "terms": "50% de anticipo. Vigencia de 30 días.",
        "sections": [{"id": "s1", "title": "Muros", "items": list(items)}], **extra,
    }


def review(b, *, catalog=(), history=(), budgets=(), rates=None):
    return audit.check(b, catalog=list(catalog), historical_items=list(history), budgets=list(budgets),
                       rates=rates or {}, today=TODAY)


def by_kind(result):
    return {f["kind"]: f for f in result["findings"]}


class CheckTests(unittest.TestCase):
    def test_a_healthy_budget_has_nothing_to_fix(self):
        result = review(budget(line("i1", "Muro de tablaroca"), line("i2", "Pintura vinílica", 40)))
        self.assertEqual(result["findings"], [])
        self.assertEqual(result["checked"], {"items": 2, "inputs": 0, "compared": 0})
        self.assertEqual([f["kind"] for f in review(budget())["findings"]], ["empty"])

    def test_missing_quantities_and_costs(self):
        found = by_kind(review(budget(
            line("i1", "Muro de tablaroca", qty=0),
            line("i2", "Zoclo", cost=0),
            upa("i3", "Plafón", []),
            upa("i4", "Puerta", [comp("Hoja de triplay", 80), comp("Bisagra", 0), comp("Chapa", 50, qty=0)]),
        )))
        self.assertEqual([r["itemId"] for r in found["no_quantity"]["items"]], ["i1"])
        self.assertEqual([(r["itemId"], r["note"]) for r in found["no_cost"]["items"]], [("i2", ""), ("i3", "No tiene insumos.")])
        self.assertEqual([r["note"] for r in found["input_zero"]["items"]], ["«Bisagra» no tiene precio.", "«Chapa» no tiene cantidad."])
        self.assertEqual({found[k]["severity"] for k in ("no_quantity", "no_cost")}, {"high"})

    def test_a_discount_that_eats_the_cost_is_a_loss(self):
        # Costo 110 con indirectos, precio 132; con 25% de descuento quedan 99.
        found = by_kind(review(budget(line("i1", "Muro"), discountType="percent", discountValue=25)))
        self.assertEqual(found["total_loss"]["impact"], "$110.00 de pérdida")
        self.assertEqual(found["below_cost"]["items"][0]["amount"], "-$110.00")
        self.assertIn("Neto $99.00, costo $110.00 por m2", found["below_cost"]["items"][0]["note"])
        self.assertNotIn("low_margin", found)

        # El descuento fijo se reparte entre las partidas, y el impuesto incluido no es ingreso.
        fixed = by_kind(review(budget(line("i1", "Muro"), discountType="fixed", discountValue=330)))
        self.assertEqual(fixed["below_cost"]["impact"], "$110.00 de pérdida")
        included = by_kind(review(budget(line("i1", "Muro"), taxIncluded=True, taxRate=25)))
        self.assertIn("Neto $105.60", included["below_cost"]["items"][0]["note"])

    def test_only_the_item_with_a_loss_is_listed_when_the_total_is_fine(self):
        cheap = line("i2", "Zoclo", 100, 1, overrideRates=True, overheadPct=10, contingencyPct=0, profitPct=-20)
        found = by_kind(review(budget(line("i1", "Muro", qty=50), cheap)))
        self.assertNotIn("total_loss", found)
        self.assertEqual([r["itemId"] for r in found["below_cost"]["items"]], ["i2"])

    def test_low_margin_and_no_tax(self):
        found = by_kind(review(budget(line("i1", "Muro"), profitPct=3, taxRate=0)))
        self.assertIn("2.91% de utilidad", found["low_margin"]["detail"])
        self.assertEqual(found["no_tax"]["severity"], "low")

    def test_catalog_differences(self):
        recent, old = "2026-12-01T10:00:00+00:00", "2026-03-05T10:00:00+00:00"
        catalog = [
            {"id": "a", "uom": "hoja", "unitCost": 120, "updatedAt": recent},
            {"id": "b", "uom": "caja", "unitCost": 100, "updatedAt": recent},
            {"id": "c", "uom": "hoja", "unitCost": 5, "updatedAt": recent},
            {"id": "d", "uom": "hoja", "unitCost": 100, "updatedAt": old},
            {"id": "e", "uom": "hoja", "unitCost": 100, "updatedAt": recent},
            {"id": "f", "uom": "hoja", "unitCost": 30, "updatedAt": recent},
        ]
        for res in catalog:
            res["currency"] = "MXN"
        result = review(budget(upa("i1", "Muro", [
            comp("Panel", 100, qty=2, wastePct=10, catalogItemId="a"),
            comp("Tornillo", 100, catalogItemId="b"),
            comp("Poste", 100, catalogItemId="c"),
            comp("Canal", 100, catalogItemId="d"),
            comp("Cinta", 100, catalogItemId="e"),
            comp("Esquinero", 0, catalogItemId="f"),
            comp("Resane", 100, catalogItemId="ya-no-existe"),
        ])), catalog=catalog)
        found = by_kind(result)
        # Panel: 20 más × 2.2 × 10 = 440. Esquinero: 30 × 1 × 10 = 300.
        self.assertEqual(found["catalog_price"]["impact"], "$740.00 más de costo")
        self.assertEqual([r["amount"] for r in found["catalog_price"]["items"]], ["+$440.00", "+$300.00"])
        self.assertIn("«Panel»: aquí $100.00, en el catálogo $120.00", found["catalog_price"]["items"][0]["note"])
        self.assertEqual(result["catalogFixes"], [
            {"kind": "catalog_price", "itemId": "i1", "componentId": "c-Panel", "unitCost": 120.0},
            {"kind": "catalog_price", "itemId": "i1", "componentId": "c-Esquinero", "unitCost": 30.0},
        ])
        self.assertIn("por hoja y en el catálogo es por caja", found["catalog_uom"]["items"][0]["note"])
        self.assertIn("«Poste»: aquí $100.00, en el catálogo $5.00", found["catalog_far"]["items"][0]["note"])
        self.assertEqual([r["note"] for r in found["stale"]["items"]], ["«Canal» es del 5 mar 2026."])
        self.assertNotIn("input_zero", found)

    def test_catalog_in_another_currency(self):
        catalog = [
            {"id": "a", "uom": "hoja", "unitCost": 10, "currency": "USD"},
            {"id": "b", "uom": "hoja", "unitCost": 10, "currency": "USD"},
            {"id": "c", "uom": "hoja", "unitCost": 10, "currency": "USD"},
            {"id": "d", "uom": "hoja", "unitCost": 10},  # sin moneda: dólares, como se guardaba antes
            {"id": "e", "uom": "hoja", "unitCost": 90, "currency": "USD"},
        ]
        b = budget(upa("i1", "Muro", [
            comp("Panel", 185, catalogItemId="a"),      # a 18.00 son 180: es lo que se movió el tipo de cambio
            comp("Poste", 10, catalogItemId="b"),       # entró con el mismo número, sin convertir
            comp("Canal", 150, catalogItemId="c"),      # 30 menos
            comp("Cinta", 180, catalogItemId="d"),
            comp("Esquinero", 20, catalogItemId="e"),   # 1,620 contra 20: algo más pasa
        ]))
        result = review(b, catalog=catalog, rates={"USD": {"rate": 18}})
        found = by_kind(result)
        self.assertEqual([r["note"] for r in found["unconverted"]["items"]], ["«Poste»: aquí $10.00, en el catálogo USD 10.00 ($180.00)."])
        self.assertEqual(found["unconverted"]["impact"], "$1,700.00 más de costo")
        self.assertEqual([r["note"] for r in found["catalog_price"]["items"]], ["«Canal»: aquí $150.00, en el catálogo USD 10.00 ($180.00)."])
        self.assertEqual([(r["note"], r["amount"]) for r in found["catalog_far"]["items"]], [("«Esquinero»: aquí $20.00, en el catálogo USD 90.00 ($1,620.00).", "")])
        self.assertEqual([(f["kind"], f["componentId"], f["unitCost"]) for f in result["catalogFixes"]],
                         [("unconverted", "c-Poste", 180.0), ("catalog_price", "c-Canal", 180.0)])

        # Sin tipo de cambio no se compara ni se propone nada: solo se dice qué falta.
        result = review(b, catalog=catalog)
        self.assertEqual(result["catalogFixes"], [])
        found = by_kind(result)
        self.assertEqual(len(found["catalog_rate"]["items"]), 5)
        self.assertFalse({"unconverted", "catalog_price", "catalog_far"} & found.keys())

    def test_repeated_items(self):
        twice = budget(line("i1", "Muro de Tablaroca"), line("i2", "muro de tablaroca "), line("i3", "Zoclo"))
        found = by_kind(review(twice))
        self.assertEqual([r["itemId"] for r in found["repeated"]["items"]], ["i2"])
        self.assertIn("2 veces en «Muros»", found["repeated"]["items"][0]["note"])

        # En otra sección y al mismo precio es normal; con otro precio, se avisa; con otra descripción es otra cosa.
        def two(**extra):
            b = budget(line("i1", "Pintura vinílica"))
            b["sections"].append({"id": "s2", "title": "Plafones", "items": [line("i2", "Pintura vinílica", **extra)]})
            return by_kind(review(b))

        self.assertEqual(two(), {})
        self.assertEqual([r["itemId"] for r in two(cost=150)["two_prices"]["items"]], ["i1", "i2"])
        self.assertEqual(two(cost=150, description="A dos manos"), {})

    def test_waste_dates_and_terms(self):
        found = by_kind(review(budget(
            upa("i1", "Piso", [comp("Loseta", 100, wastePct=45)]),
            validUntil="2026-12-10", advancePct=60, terms="Anticipo del 50%, vigencia de 30 días.",
        )))
        self.assertIn("45%", found["waste"]["items"][0]["note"])
        self.assertIn("20 dic 2026 y vence el 10 dic 2026", found["dates"]["detail"])
        self.assertEqual(found["advance"]["detail"], "El texto dice 50% y el presupuesto calcula 60%.")

        old = {"issueDate": "2026-11-01", "validUntil": "2026-11-16"}
        found = by_kind(review(budget(line("i1", "Muro"), **old)))
        self.assertEqual(found["expired"]["detail"], "La cotización venció el 16 nov 2026.")
        self.assertEqual(found["validity"]["detail"], "El texto dice 30 días y las fechas dan 15.")
        self.assertNotIn("expired", by_kind(review(budget(line("i1", "Muro"), status="approved", **old))))
        # Sin anticipo capturado no hay contra qué comparar.
        self.assertEqual(review(budget(line("i1", "Muro"), terms="60% de anticipo"))["findings"], [])

    def test_memory_comparison(self):
        past = {"docFilename": "Obra anterior", "uom": "m2", "quantity": 1, "currency": "MXN"}
        history = [
            {**past, "id": f"h{i}", "name": "Muro de tablaroca doble cara", "unitPrice": p} for i, p in enumerate((400, 420, 440))
        ] + [
            {**past, "id": "h7", "name": "Cubierta de granito", "unitPrice": 9000},
            {**past, "id": "h8", "name": "Cubierta de cuarzo", "unitPrice": 100, "currency": "EUR"},
            {**past, "id": "h9", "name": "Instalación eléctrica", "unitPrice": 90000, "uom": "lote"},
        ]
        b = budget(
            line("i1", "Muro de tablaroca"),                    # 132 contra 420
            line("i2", "Cubierta de HPL", 1000),                # el granito es otro material
            line("i3", "Cubierta de cuarzo", 3000),             # 3960 contra 100 EUR
            line("i4", "Instalación eléctrica", 100, uom="lote"),
        )
        result = review(b, history=history)
        found = by_kind(result)
        self.assertEqual([r["itemId"] for r in found["below_memory"]["items"]], ["i1"])
        self.assertIn("$132.00 contra $420.00 de la mediana de 3 referencias (Obra anterior)", found["below_memory"]["items"][0]["note"])
        self.assertEqual(found["below_memory"]["impact"], "$2,880.00 menos que tus referencias")
        self.assertNotIn("above_memory", found)
        self.assertEqual(result["checked"]["compared"], 1)

        # Con tipo de cambio ya se puede comparar la de euros.
        found = by_kind(review(b, history=history, rates={"EUR": {"rate": 20}}))
        self.assertIn("$3,960.00 contra $2,000.00 de una referencia", found["above_memory"]["items"][0]["note"])

    def test_other_budgets_are_compared_without_tax_and_never_with_itself(self):
        mine = budget(line("i1", "Muro de tablaroca"))
        self.assertEqual(review(mine, budgets=[budget(line("x", "Muro de tablaroca", 5000))])["checked"]["compared"], 0)
        # El otro vende a 132 con IVA incluido: sin IVA son 113.79, casi lo mismo que cobra este.
        other = {**budget(line("x", "Muro de tablaroca"), taxIncluded=True), "id": "b2", "code": "COT-2"}
        result = review(mine, budgets=[other])
        self.assertEqual((result["checked"]["compared"], result["findings"]), (1, []))


class AiTests(unittest.TestCase):
    ANSWER = {
        "summary": "Está casi completo.",
        "findings": [
            {"itemId": "p2", "level": "alta", "title": "Falta la mano de obra", "detail": "Solo trae el material."},
            {"itemId": "P99", "level": "rarísima", "title": "Traslados", "detail": "No se ven."},
            {"itemId": "", "level": "baja", "title": "", "detail": "sin título"},
            "no soy un objeto",
        ],
        "missing": ["Limpieza de obra", "", None],
    }

    def ask(self, b, findings=()):
        calls = []

        def fake(parts, **kwargs):
            calls.append((parts, kwargs))
            return {"data": self.ANSWER, "model": "gemini-prueba", "usage": {}}

        with mock.patch.object(gemini, "generate_json", side_effect=fake):
            return audit.ask_ai(b, list(findings)), calls[0]

    def test_opinion_is_cleaned_and_linked_to_its_item(self):
        opinion, _ = self.ask(budget(line("i1", "Muro"), line("i2", "Zoclo")))
        first, second = opinion["findings"]
        self.assertEqual((first["severity"], first["items"][0]["itemId"]), ("high", "i2"))
        self.assertEqual((second["severity"], second["items"]), ("medium", []))
        self.assertEqual(opinion["missing"], ["Limpieza de obra"])
        self.assertEqual(opinion["model"], "gemini-prueba")

    def test_client_title_notes_and_references_are_not_sent(self):
        b = budget(line("i1", "Muro", internalNote="Referencia: OTRO PROYECTO"), line("i2", "Zoclo", cost=0))
        automatic = review(b)["findings"]
        automatic[0]["items"][0]["note"] = "OTRO PROYECTO"
        _, (parts, kwargs) = self.ask(b, automatic)
        sent = parts[0]["text"] + kwargs["system"]
        for private in ("Juan Pérez", "Cocinas Alfa", "NOTA PARA EL CLIENTE", "NOTA INTERNA", "OTRO PROYECTO", "COT-1", "anticipo"):
            self.assertNotIn(private, sent)
        self.assertIn('"Partidas sin costo": ["P2"]', sent)
        self.assertIn("Muro", sent)


class ApiTests(ServerCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {"GEMINI_API_KEY": "clave-de-prueba"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_check_reviews_unsaved_changes_without_saving_them(self):
        saved = self.new_budget()
        edited = json.loads(json.dumps(saved))
        edited["sections"][0]["items"][0]["quantity"] = 0
        status, result = self.req("POST", "/api/audit", {"budget": edited})
        self.assertEqual(status, 200)
        self.assertIn("no_quantity", by_kind(result))
        self.assertEqual(self.req("GET", f"/api/budgets/{saved['id']}")[1]["sections"][0]["items"][0]["quantity"], 10)
        self.assertEqual(self.req("POST", "/api/audit", {})[0], 400)

    def test_check_uses_the_date_of_the_person(self):
        until = (date.today() + timedelta(days=5)).isoformat()
        later = (date.today() + timedelta(days=9)).isoformat()
        body = {"budget": budget(line("i1", "Muro"), issueDate=date.today().isoformat(), validUntil=until)}
        self.assertNotIn("expired", by_kind(self.req("POST", "/api/audit", body)[1]))
        self.assertIn("expired", by_kind(self.req("POST", "/api/audit", {**body, "today": later})[1]))

    def test_opinion_is_kept_with_the_version_it_reviewed(self):
        saved = self.new_budget()
        url = f"/api/budgets/{saved['id']}/opinion"
        self.assertEqual(self.req("GET", url)[1], {"opinion": None, "aiEnabled": True})

        fake = {"data": AiTests.ANSWER, "model": "gemini-prueba", "usage": {}}
        with mock.patch.object(gemini, "generate_json", return_value=fake) as call:
            self.assertEqual(self.req("POST", url, {"baseVersion": "otra"})[0], 409)
            call.assert_not_called()
            status, answer = self.req("POST", url, {"baseVersion": saved["updatedAt"]})
        self.assertEqual(status, 201)
        self.assertEqual(answer["opinion"]["sourceVersion"], saved["updatedAt"])
        self.assertEqual(self.req("GET", url)[1], answer)

        self.assertEqual(self.req("DELETE", f"/api/budgets/{saved['id']}")[0], 200)
        with db.get_conn() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM budget_audits WHERE budget_id = ?", (saved["id"],)).fetchone()[0], 0)
        audit.save(saved["id"], "v", {"findings": []}, "Ana")
        self.assertIsNone(audit.last_opinion(saved["id"]))

    def test_ai_errors_are_explained_and_nothing_is_saved(self):
        saved = self.new_budget()
        url = f"/api/budgets/{saved['id']}/opinion"
        with mock.patch.object(gemini, "generate_json", side_effect=gemini.GeminiError("Se terminó el saldo", 502)):
            status, answer = self.req("POST", url, {"baseVersion": saved["updatedAt"]})
        self.assertEqual((status, answer), (502, {"error": "Se terminó el saldo", "ai": True}))
        self.assertIsNone(self.req("GET", url)[1]["opinion"])


if __name__ == "__main__":
    unittest.main()
