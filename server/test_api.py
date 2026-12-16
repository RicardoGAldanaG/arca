"""In-process HTTP API and static bundle integration tests."""

import http.client
import json
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)

import app as server_app
import db


class ApiIntegrationTests(unittest.TestCase):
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

    def _get(self, path: str):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", path)
            resp = conn.getresponse()
            return resp.status, dict(resp.getheaders()), resp.read()
        finally:
            conn.close()

    def _post_json(self, path: str, payload: dict):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(
                "POST",
                path,
                body=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            resp = conn.getresponse()
            return resp.status, json.loads(resp.read().decode("utf-8"))
        finally:
            conn.close()

    def _delete(self, path: str):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("DELETE", path)
            resp = conn.getresponse()
            return resp.status, json.loads(resp.read().decode("utf-8"))
        finally:
            conn.close()

    def test_endpoints_and_exports(self):
        status, _, body = self._get("/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["status"], "ok")

        status, _, body = self._get("/api/budgets")
        self.assertEqual(status, 200)
        budgets = json.loads(body)["budgets"]
        self.assertGreaterEqual(len(budgets), 3)

        status, _, body = self._get("/api/catalog")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(json.loads(body)["items"]), 20)

        status, _, body = self._get("/api/templates")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(json.loads(body)["templates"]), 5)

        first_id = budgets[0]["id"]
        status, _, csv_bytes = self._get(f"/api/budgets/{first_id}/export/csv?mode=upa")
        self.assertEqual(status, 200)
        self.assertIn("Nombre del Insumo", csv_bytes.decode("utf-8"))

        status, _, xlsx_bytes = self._get(f"/api/budgets/{first_id}/export/xlsx")
        self.assertEqual(status, 200)
        self.assertGreater(len(xlsx_bytes), 500)

        status, _, html_bytes = self._get("/")
        self.assertEqual(status, 200)
        self.assertIn("ARCA", html_bytes.decode("utf-8"))

    def test_budget_create_and_delete(self):
        status, created = self._post_json(
            "/api/budgets",
            {
                "code": "TEST-001",
                "title": "Integration Test Quote",
                "domain": "general",
                "status": "draft",
                "currency": "USD",
                "pricingMode": "markup",
                "overheadPct": 10,
                "contingencyPct": 0,
                "profitPct": 20,
                "discountType": "none",
                "discountValue": 0,
                "taxName": "VAT",
                "taxRate": 10,
                "taxIncluded": False,
                "sections": [
                    {
                        "id": "s1",
                        "title": "Section 1",
                        "items": [
                            {
                                "id": "i1",
                                "code": "U1",
                                "name": "Item 1",
                                "description": "",
                                "uom": "unit",
                                "quantity": 2,
                                "itemType": "upa",
                                "components": [
                                    {
                                        "id": "c1",
                                        "category": "material",
                                        "code": "M1",
                                        "name": "Steel",
                                        "uom": "kg",
                                        "quantity": 5,
                                        "wastePct": 0,
                                        "unitCost": 10,
                                    }
                                ],
                            }
                        ],
                    }
                ],
            },
        )
        self.assertEqual(status, 201)
        # Direct=50, OH(10%)=5 -> TotalCost=55, Markup(20%)=11 -> UnitPrice=66, Qty=2 -> Net=132, Tax(10%)=13.2 -> Grand=145.2
        self.assertAlmostEqual(created["summary"]["grandTotal"], 145.2)

        del_status, del_res = self._delete(f"/api/budgets/{created['id']}")
        self.assertEqual(del_status, 200)
        self.assertTrue(del_res["deleted"])


if __name__ == "__main__":
    unittest.main()


class AuthTests(unittest.TestCase):
    """Con ARCA_PASSWORD definida, todo (API y SPA) exige HTTP Basic."""

    @classmethod
    def setUpClass(cls) -> None:
        db.init_db()
        cls._saved = (server_app.AUTH_USER, server_app.AUTH_PASSWORD)
        server_app.AUTH_USER, server_app.AUTH_PASSWORD = "arca", "s3cret-prueba"
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_app.BudgetHandler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server_app.AUTH_USER, server_app.AUTH_PASSWORD = cls._saved

    def _request(self, method: str, path: str, auth: str | None = None):
        import base64

        headers = {}
        if auth is not None:
            headers["Authorization"] = "Basic " + base64.b64encode(auth.encode()).decode()
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, headers=headers)
            resp = conn.getresponse()
            return resp.status, dict(resp.getheaders()), resp.read()
        finally:
            conn.close()

    def test_rejects_without_or_with_wrong_credentials(self):
        for path in ("/api/budgets", "/"):
            status, headers, _ = self._request("GET", path)
            self.assertEqual(status, 401)
            self.assertIn("Basic", headers.get("WWW-Authenticate", ""))
        status, _, _ = self._request("GET", "/api/budgets", auth="arca:incorrecta")
        self.assertEqual(status, 401)
        status, _, _ = self._request("DELETE", "/api/budgets/bdg-services-01")
        self.assertEqual(status, 401)

    def test_accepts_valid_credentials_without_cors(self):
        status, headers, body = self._request("GET", "/api/budgets", auth="arca:s3cret-prueba")
        self.assertEqual(status, 200)
        self.assertIn("budgets", json.loads(body))
        self.assertNotIn("Access-Control-Allow-Origin", headers)
