"""Pruebas de la cuantificación desde planos, imágenes y modelos (Gemini simulado: no sale nada a internet)."""

import base64
import http.client
import io
import json
import os
import sys
import threading
import unittest
import urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401
import app as server_app
import db
import gemini
import ingest
import takeoff

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def _fake_answer(**overrides):
    data = {
        "documentType": "plano_arquitectonico",
        "summary": "Planta de un local con dos espacios.",
        "scale": "1:50",
        "totalAreaM2": 42.5,
        "spaces": [{"name": "Recepción", "areaM2": 18.2, "perimeterM": None, "heightM": 2.7}, {"name": ""}],
        "items": [
            {"concept": "Muro divisorio de tablaroca doble cara", "section": "Albañilería", "uom": "m²",
             "quantity": 32.456, "basis": "12.02 ml × 2.70 m = 32.45 m2", "space": None, "confidence": "alta"},
            {"concept": "Zoclo de madera", "section": "Acabados", "uom": "m", "quantity": "26.1",
             "basis": "Perímetro de recepción", "confidence": "rarísima"},
            {"concept": "Partida sin cantidad", "section": "Otro", "uom": "pza", "quantity": 0, "basis": "", "confidence": "baja"},
            "no soy un objeto",
        ],
        "warnings": ["No se ve la altura del plafón.", ""],
    }
    data.update(overrides)
    return {"data": data, "model": "gemini-prueba", "usage": {"input": 1200, "output": 300, "thinking": 0}}


class TakeoffApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        db.init_db()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_app.BudgetHandler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self) -> None:
        # Sin llave real: cada prueba decide si la IA "está configurada".
        patcher = mock.patch.dict(os.environ, {"GEMINI_API_KEY": "", "GOOGLE_API_KEY": ""})
        patcher.start()
        self.addCleanup(patcher.stop)

    def _req(self, method: str, path: str, payload: dict | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            body = json.dumps(payload).encode("utf-8") if payload is not None else None
            conn.request(method, path, body=body, headers={"Content-Type": "application/json"} if body else {})
            resp = conn.getresponse()
            return resp.status, json.loads(resp.read().decode("utf-8"))
        finally:
            conn.close()

    def test_config_and_rules_are_shared(self):
        st, cfg = self._req("GET", "/api/takeoff/config")
        self.assertEqual(st, 200)
        self.assertFalse(cfg["aiEnabled"])
        self.assertEqual(cfg["maxMediaMB"], 7)

        st, cfg = self._req("PUT", "/api/takeoff/rules", {"rules": "  Desperdicio de 10 % en pisos.  "})
        self.assertEqual(st, 200)
        self.assertEqual(cfg["rules"], "Desperdicio de 10 % en pisos.")
        st, cfg = self._req("GET", "/api/takeoff/config")
        self.assertEqual(cfg["rules"], "Desperdicio de 10 % en pisos.")
        self.assertTrue(cfg["rulesUpdatedAt"])

        st, err = self._req("PUT", "/api/takeoff/rules", {"rules": "x" * (takeoff.MAX_RULES + 1)})
        self.assertEqual(st, 400)
        self.assertIn("caracteres", err["error"])

    def test_media_without_key_explains_it(self):
        st, err = self._req("POST", "/api/takeoff/analyze", {
            "mode": "media", "filename": "plano.png", "contentBase64": base64.b64encode(PNG_1PX).decode("ascii"),
        })
        self.assertEqual(st, 503)
        self.assertIn("no está configurada", err["error"])

    def test_unknown_file_is_rejected_before_calling_ai(self):
        with mock.patch.object(gemini, "generate_json") as fake:
            st, err = self._req("POST", "/api/takeoff/analyze", {
                "mode": "media", "filename": "plano.dwg", "contentBase64": base64.b64encode(b"AC1032 binario").decode("ascii"),
            })
        self.assertEqual(st, 415)
        self.assertIn("PDF", err["error"])
        fake.assert_not_called()

    def test_media_analysis_is_normalized_and_priced_from_memory(self):
        db.set_setting(takeoff.RULES_KEY, "Muros siempre a dos caras.")
        calls = []

        def fake(parts, **kwargs):
            calls.append((parts, kwargs))
            return _fake_answer()

        with mock.patch.object(gemini, "generate_json", side_effect=fake):
            st, res = self._req("POST", "/api/takeoff/analyze", {
                "mode": "media", "filename": "planta.png", "notes": "Local comercial",
                "currency": "USD", "domain": "construction", "quality": "preciso",
                "contentBase64": base64.b64encode(PNG_1PX).decode("ascii"),
            })
        self.assertEqual(st, 200, res)
        parts, kwargs = calls[0]
        self.assertEqual(parts[0]["inlineData"]["mimeType"], "image/png")
        prompt = parts[1]["text"]
        self.assertIn("Local comercial", prompt)
        self.assertIn("Muros siempre a dos caras.", prompt)
        self.assertIn("Muro Divisorio de Tablaroca Doble Cara (m2)", prompt)  # vocabulario de plantillas
        self.assertEqual(kwargs["model"], gemini.model_for("preciso"))
        self.assertIs(kwargs["schema"], takeoff.RESPONSE_SCHEMA)

        self.assertEqual(res["source"], "ia")
        self.assertEqual(res["model"], "gemini-prueba")
        self.assertEqual(res["totalAreaM2"], 42.5)
        self.assertEqual([s["name"] for s in res["spaces"]], ["Recepción"])
        self.assertEqual(res["warnings"], ["No se ve la altura del plafón."])
        self.assertEqual(len(res["items"]), 2)  # sin cantidad y no-objeto se descartan
        wall, baseboard = res["items"]
        self.assertEqual((wall["uom"], wall["quantity"]), ("m2", 32.456))
        self.assertEqual((baseboard["uom"], baseboard["quantity"], baseboard["confidence"]), ("ml", 26.1, "media"))

        # La plantilla de muro de la Memoria queda sugerida con su precio.
        self.assertIsNotNone(wall["suggestedIndex"])
        best = wall["candidates"][wall["suggestedIndex"]]
        self.assertIn("tablaroca", best["name"].lower())
        self.assertEqual(best["uom"], "m2")
        self.assertGreater(best["unitCost"], 0)
        self.assertIn("elapsedMs", res)

    def test_prices_only_mode_needs_no_ai(self):
        with mock.patch.object(gemini, "generate_json") as fake:
            st, res = self._req("POST", "/api/takeoff/analyze", {
                "mode": "prices", "documentType": "modelo_3d",
                "items": [
                    {"concept": "Piso porcelánico 60x60", "section": "Pisos", "uom": "m2", "quantity": 12, "basis": "Capa PISO", "confidence": "alta"},
                    {"concept": "Áreas cerradas (capa AREAS)", "section": "Pisos", "uom": "m2", "quantity": 35.49, "basis": "Polilíneas", "confidence": "media"},
                    {"concept": "Pintura vinílica en muros", "section": "Acabados", "uom": "m2", "quantity": 150, "basis": "Dos caras", "confidence": "baja"},
                ],
            })
        fake.assert_not_called()
        self.assertEqual(st, 200)
        self.assertEqual(res["source"], "local")
        self.assertEqual(res["documentType"], "modelo_3d")
        floor, areas, paint = res["items"]
        # Sin pintura en la Memoria no se sugiere el precio de otro trabajo aunque diga «muros».
        self.assertIsNone(paint["suggestedIndex"])
        self.assertEqual(floor["quantity"], 12)
        # Gana la partida completa (con mano de obra) sobre el insumo suelto del catálogo.
        best = floor["candidates"][floor["suggestedIndex"]]
        self.assertNotEqual(best["sourceKind"], "catalog")
        self.assertEqual(best["material"], "same")
        self.assertIn("porcel", best["name"].lower())
        # Un nombre medido sin pistas se busca otra vez con su sección.
        self.assertTrue(areas["candidates"])
        self.assertIn("piso", areas["candidates"][areas["suggestedIndex"]]["name"].lower())

    def test_model_summary_goes_as_text(self):
        seen = {}

        def fake(parts, **kwargs):
            seen["parts"] = parts
            return _fake_answer(documentType="modelo_3d")

        summary = {"format": "glb", "units": "m", "components": [{"name": "Gabinete base 60", "count": 4}]}
        with mock.patch.object(gemini, "generate_json", side_effect=fake):
            st, res = self._req("POST", "/api/takeoff/analyze", {"mode": "summary", "modelSummary": summary, "withPrices": False})
        self.assertEqual(st, 200, res)
        self.assertEqual(len(seen["parts"]), 1)
        self.assertIn("Gabinete base 60", seen["parts"][0]["text"])
        self.assertNotIn("candidates", res["items"][0])

    def test_ai_errors_reach_the_user(self):
        with mock.patch.object(gemini, "generate_json", side_effect=gemini.GeminiError("Se alcanzó el límite de uso de Gemini.", 502)):
            st, err = self._req("POST", "/api/takeoff/analyze", {"mode": "summary", "modelSummary": {"a": 1}})
        self.assertEqual(st, 502)
        self.assertTrue(err["ai"])
        self.assertIn("límite", err["error"])


class TakeoffUnitTests(unittest.TestCase):
    def test_suggestion_needs_the_same_kind_of_work(self):
        ref = lambda name, uom="m2", kind="budget": {"name": name, "uom": uom, "score": 5.0, "sourceKind": kind}  # noqa: E731
        refs = [ref("Pintura vinílica en muros de tablaroca"), ref("Muro divisorio de tablaroca", kind="template")]
        self.assertEqual(takeoff._usable(refs, "m2", "muro"), [1])
        self.assertEqual(takeoff._usable(refs, "m2", "pintura"), [0])
        self.assertEqual(takeoff._usable(refs, "m2", "zoclo"), [])
        self.assertEqual(takeoff._usable([ref("Inodoro (WC) ahorrador", "pza")], "pza", "wc"), [0])
        self.assertEqual(takeoff._usable([ref("Trabajos de pintura vinílica")], "m2", "pintura"), [0])
        # La partida completa va antes que el insumo suelto del catálogo.
        self.assertEqual(takeoff._usable([ref("Muro A", kind="catalog"), ref("Muro B")], "m2", "muro"), [1, 0])
        self.assertEqual(takeoff._heads("Suministro y colocación de piso porcelánico 60x60", 2), ["piso", "porcelanico"])

    def test_suggestion_compares_the_material(self):
        names = ["Cubierta Compacta HPL 18mm", "Cubierta de melamina", "Cubierta de madera de parota", "Cubierta de granito San Gabriel",
                 "Cubierta de mármol Carrara", "Cubierta para cocina", "Cubierta Silestone Blanco Zeus"]
        catalog = [{"id": f"r{i}", "code": f"CUB-{i}", "name": n, "uom": "m2", "unitCost": 100.0 + i} for i, n in enumerate(names)]

        def look(concept, refs):
            items = takeoff.normalize_items([{"concept": concept, "section": "Cocina", "uom": "m2", "quantity": 3, "basis": "x", "confidence": "alta"}])
            takeoff.attach_prices(items, historical_items=[], budgets=[], templates=[], catalog=refs)
            it = items[0]
            return it["candidates"], None if it["suggestedIndex"] is None else it["candidates"][it["suggestedIndex"]]

        # Solo hay HPL: aparece en la lista como otro material, sin sugerirse.
        listed, best = look("Cubierta de granito", catalog[:1])
        self.assertIsNone(best)
        self.assertEqual([c["material"] for c in listed], ["different"])
        # Con todas en la Memoria gana la del mismo material, aunque esté escrita con su marca.
        self.assertEqual(look("Cubierta de granito", catalog)[1]["name"], "Cubierta de granito San Gabriel")
        listed, best = look("Cubierta de cuarzo", catalog)
        self.assertEqual(best["name"], "Cubierta Silestone Blanco Zeus")
        self.assertEqual(len(listed), takeoff.PRICE_CANDIDATES)
        # Una referencia que no dice de qué es no confirma el material pedido.
        listed, best = look("Cubierta de granito", [catalog[5]])
        self.assertIsNone(best)
        self.assertEqual(listed[0]["material"], "ref_unknown")
        # Si la partida es la que no lo dice, se sugiere y se avisa para confirmarlo.
        self.assertEqual(look("Cubierta", catalog[:1])[1]["material"], "item_unknown")

    def test_budget_references_use_direct_cost(self):
        """Una partida de otro presupuesto se ofrece a su costo directo: los indirectos los suma el presupuesto nuevo."""
        budget = {
            "id": "b1", "code": "COT-1", "title": "Obra de prueba", "currency": "MXN",
            "sections": [{"title": "Muros", "items": [{
                "id": "i1", "code": "MUR-1", "name": "Muro de block hueco", "uom": "m2", "quantity": 10,
                "computed": {"directUnitCost": 50.0, "totalUnitCost": 55.0, "unitPrice": 66.0},
            }]}],
        }
        items = takeoff.normalize_items([{"concept": "Muro de block hueco", "section": "Muros", "uom": "m2", "quantity": 20, "basis": "x", "confidence": "alta"}])
        takeoff.attach_prices(items, historical_items=[], budgets=[budget], templates=[], catalog=[])
        best = items[0]["candidates"][items[0]["suggestedIndex"]]
        self.assertEqual(best["sourceKind"], "budget")
        self.assertEqual(best["unitCost"], 50.0)
        self.assertEqual(best["unitPrice"], 66.0)

    def test_sniff_and_size_limits(self):
        b64 = lambda raw: base64.b64encode(raw).decode("ascii")  # noqa: E731
        self.assertEqual(takeoff.sniff_media(b64(b"%PDF-1.7 ...")), "application/pdf")
        self.assertEqual(takeoff.sniff_media(b64(PNG_1PX)), "image/png")
        self.assertEqual(takeoff.sniff_media(b64(b"\xff\xd8\xff\xe0JFIF")), "image/jpeg")
        self.assertEqual(takeoff.sniff_media(b64(b"RIFF\x00\x00\x00\x00WEBPVP8 ")), "image/webp")
        self.assertEqual(takeoff.sniff_media(b64(b"\x00\x00\x00\x18ftypheic\x00\x00")), "image/heic")
        self.assertIsNone(takeoff.sniff_media(b64(b"0\nSECTION\n2\nHEADER")))
        self.assertEqual(takeoff.decoded_size(b64(b"abcde")), 5)

        huge = b64(PNG_1PX) + "A" * (10 * 1024 * 1024)
        with self.assertRaises(takeoff.TakeoffError) as ctx:
            takeoff.analyze({"mode": "media", "contentBase64": huge}, rules="", templates=[], catalog=[])
        self.assertEqual(ctx.exception.status, 413)

    def test_same_uom_groups(self):
        self.assertTrue(takeoff.same_uom("m", "ml"))
        self.assertTrue(takeoff.same_uom("pieza", "unidad"))
        self.assertTrue(takeoff.same_uom("m²", "m2"))
        self.assertFalse(takeoff.same_uom("m2", "ml"))


class GeminiClientTests(unittest.TestCase):
    def setUp(self) -> None:
        patcher = mock.patch.dict(os.environ, {"GEMINI_API_KEY": "clave-de-prueba"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_key_goes_in_header_never_in_url(self):
        answer = {
            "candidates": [{"finishReason": "STOP", "content": {"parts": [
                {"text": "pensando…", "thought": True},
                {"text": "```json\n{\"ok\": true}\n```"},
            ]}}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5},
            "modelVersion": "gemini-x",
        }
        seen = {}

        class FakeResp(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

        def fake_urlopen(req, timeout):
            seen["url"], seen["key"], seen["timeout"] = req.full_url, req.get_header("X-goog-api-key"), timeout
            return FakeResp(json.dumps(answer).encode("utf-8"))

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            res = gemini.generate_json([{"text": "hola"}], model="gemini-x", timeout=7)
        self.assertEqual(res["data"], {"ok": True})
        self.assertEqual(res["usage"]["input"], 10)
        self.assertNotIn("key=", seen["url"])
        self.assertEqual(seen["key"], "clave-de-prueba")
        self.assertEqual(seen["timeout"], 7)

    def test_http_errors_become_clear_messages(self):
        err = urllib.error.HTTPError("https://x", 403, "Forbidden", {}, io.BytesIO(b'{"error": {"message": "IP no permitida"}}'))
        with mock.patch("urllib.request.urlopen", side_effect=err), mock.patch("sys.stderr", new=io.StringIO()):
            with self.assertRaises(gemini.GeminiError) as ctx:
                gemini.generate_json([{"text": "hola"}], model="gemini-x")
        self.assertIn("no tiene permiso", str(ctx.exception))

        no_credit = urllib.error.HTTPError("https://x", 402, "Payment Required", {}, io.BytesIO(b'{"error": {"message": "credits are depleted"}}'))
        with mock.patch("urllib.request.urlopen", side_effect=no_credit), mock.patch("sys.stderr", new=io.StringIO()):
            with self.assertRaises(gemini.GeminiError) as ctx:
                gemini.generate_json([{"text": "hola"}], model="gemini-x")
        self.assertIn("saldo prepagado", str(ctx.exception))

    def test_busy_slots_answer_429(self):
        gemini._SLOTS.acquire()
        gemini._SLOTS.acquire()
        try:
            with self.assertRaises(gemini.GeminiError) as ctx:
                gemini.generate_json([{"text": "hola"}], model="gemini-x")
            self.assertEqual(ctx.exception.status, 429)
        finally:
            gemini._SLOTS.release()
            gemini._SLOTS.release()

    def test_memory_pdf_extraction_uses_the_shared_client(self):
        fake = {"data": {"title": "Cotización", "currency": "mxn", "items": [{"name": "Cubierta", "uom": "ml", "quantity": 3, "unitPrice": 100}]}}
        with mock.patch.object(gemini, "generate_json", return_value=fake) as call:
            doc = ingest.parse_pdf_budget(b"%PDF-1.4 escaneado", "cotizacion.pdf")
        self.assertEqual(call.call_args.args[0][0]["inlineData"]["mimeType"], "application/pdf")
        self.assertEqual(doc["currency"], "MXN")
        self.assertEqual(doc["items"][0]["unitCost"], 75.0)
        with mock.patch.object(gemini, "generate_json", side_effect=gemini.GeminiError("x")):
            self.assertIsNone(ingest._extract_pdf_with_gemini(b"%PDF", "a.pdf"))


if __name__ == "__main__":
    unittest.main()
