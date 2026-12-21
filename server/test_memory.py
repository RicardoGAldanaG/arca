"""Pruebas de extracción estructurada (XLSX, CSV, PDF) y memoria histórica RAG."""

import base64
import http.client
import json
import sys
import threading
import unittest
import zlib
from http.server import ThreadingHTTPServer
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401
import app as server_app
import db
import ingest
from xlsx_export import build_budget_xlsx


def _build_minimal_pdf(text_lines: list[str]) -> bytes:
    """Construye un PDF válido mínimo con stream comprimido para pruebas."""
    ops = ["BT", "/F1 10 Tf", "50 750 Td"]
    for idx, line in enumerate(text_lines):
        if idx > 0:
            ops.append("0 -14 Td")
        safe = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        ops.append(f"({safe}) Tj")
    ops.append("ET")
    stream_bytes = zlib.compress("\n".join(ops).encode("cp1252"))
    obj = b"1 0 obj\n<< /Length %d >>\nstream\n%s\nendstream\nendobj\n" % (len(stream_bytes), stream_bytes)
    return b"%PDF-1.4\n" + obj + b"%%EOF\n"


class MemoryAndIngestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        db.init_db()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_app.BudgetHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _req(self, method: str, path: str, payload: dict | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            headers = {"Content-Type": "application/json"} if payload is not None else {}
            body = json.dumps(payload).encode("utf-8") if payload is not None else None
            conn.request(method, path, body=body, headers=headers)
            resp = conn.getresponse()
            return resp.status, json.loads(resp.read().decode("utf-8"))
        finally:
            conn.close()

    def test_xlsx_roundtrip_extracts_items_and_apu(self):
        budgets = db.list_budgets()
        xlsx_bytes = build_budget_xlsx(budgets[0])
        extracted = ingest.extract_document(xlsx_bytes, "cotizacion_obra.xlsx")
        self.assertEqual(extracted["sourceType"], "xlsx")
        self.assertGreaterEqual(len(extracted["items"]), 3)
        has_apu = any(len(it.get("components", [])) > 0 for it in extracted["items"])
        self.assertTrue(has_apu)

    def test_csv_and_pdf_extraction(self):
        csv_bytes = (
            "Codigo,Concepto,Unidad,Cantidad,Precio Unitario,Importe\n"
            "ALB-01,Muro de block hueco 15cm,m2,45,380.50,17122.50\n"
            "ACA-02,Pintura vinilica dos manos,m2,120,95.00,11400.00\n"
        ).encode("utf-8")
        csv_res = ingest.extract_document(csv_bytes, "presupuesto_casa.csv")
        self.assertEqual(len(csv_res["items"]), 2)
        self.assertAlmostEqual(csv_res["items"][0]["unitPrice"], 380.50)

        pdf_bytes = _build_minimal_pdf([
            "COTIZACION PROYECTO REFORMA",
            "APU-10 Losa de concreto armado m2 80 1250.00 100000.00",
            "APU-20 Impermeabilizacion acrilica m2 80 210.00 16800.00",
        ])
        pdf_res = ingest.extract_document(pdf_bytes, "reforma.pdf")
        self.assertEqual(pdf_res["sourceType"], "pdf")
        self.assertEqual(len(pdf_res["items"]), 2)
        self.assertEqual(pdf_res["items"][0]["uom"], "m2")
        self.assertAlmostEqual(pdf_res["items"][0]["unitPrice"], 1250.0)

    def test_memory_api_extract_save_search_and_delete(self):
        csv_bytes = (
            "Code,Concepto,Unidad,Cantidad,Precio Unitario\n"
            "DEN-01,Instalacion de piso vinilico clinico grado hospitalario,m2,90,640\n"
        ).encode("utf-8")
        st, extracted = self._req(
            "POST",
            "/api/memory/extract",
            {"filename": "clinica_norte.csv", "contentBase64": base64.b64encode(csv_bytes).decode("ascii")},
        )
        self.assertEqual(st, 200)
        self.assertEqual(len(extracted["items"]), 1)

        st, saved = self._req("POST", "/api/memory/docs", extracted)
        self.assertEqual(st, 201)
        doc_id = saved["id"]

        st, search_res = self._req("POST", "/api/memory/search", {"query": "piso vinilico clinico", "limit": 10})
        self.assertEqual(st, 200)
        self.assertGreaterEqual(len(search_res["results"]), 1)
        top = search_res["results"][0]
        self.assertIn("vinilico", top["name"].lower())
        self.assertIsNotNone(search_res["priceStats"])

        st, docs_res = self._req("GET", "/api/memory/docs")
        self.assertEqual(st, 200)
        self.assertTrue(any(d["id"] == doc_id for d in docs_res["docs"]))

        st, del_res = self._req("DELETE", f"/api/memory/docs/{doc_id}")
        self.assertEqual(st, 200)
        self.assertTrue(del_res["deleted"])


if __name__ == "__main__":
    unittest.main()
