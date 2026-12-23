"""Edición simultánea, revisiones, enlaces para clientes y tipos de cambio."""

import contextlib
import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)

import app as server_app
import auth
import db
import shares

COMPANY = {
    "name": "Estudio Beta", "tagline": "Interiorismo", "address": "Calle 1", "email": "hola@example.com",
    "phone": "555 0100", "taxId": "XAXX010101000", "secreto": "no debe salir",
}


def make_budget(**extra):
    item = {
        "id": "i1", "code": "P-01", "name": "Muro de tablaroca", "description": "Doble cara", "uom": "m2",
        "quantity": 10, "itemType": "upa", "internalNote": "NOTA-INTERNA",
        "components": [
            {"id": "c1", "category": "material", "catalogItemId": "res-prueba", "code": "INSUMO-SECRETO",
             "name": "Panel de yeso", "uom": "hoja", "quantity": 1, "wastePct": 0, "unitCost": 100},
        ],
    }
    return {
        "code": "REV-1", "title": "Oficina", "domain": "general", "status": "draft", "currency": "MXN",
        "clientName": "Juan Pérez", "pricingMode": "markup", "overheadPct": 10, "contingencyPct": 0, "profitPct": 20,
        "discountType": "none", "discountValue": 0, "taxName": "IVA", "taxRate": 16, "taxIncluded": False,
        "notes": "Incluye instalación", "internalNotes": "NOTA-DEL-PRESUPUESTO", "terms": "50% de anticipo",
        "sections": [{"id": "s1", "title": "Muros", "items": [item]}],
        **extra,
    }


class ServerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        db.init_db()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_app.BudgetHandler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def req(self, method, path, body=None, cookie=None):
        headers = {"Content-Type": "application/json"} if body is not None else {}
        if cookie:
            headers["Cookie"] = f"{auth.COOKIE_NAME}={cookie}"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, body=None if body is None else json.dumps(body).encode("utf-8"), headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            self.headers = {k.lower(): v for k, v in resp.getheaders()}
            try:
                return resp.status, json.loads(raw.decode("utf-8"))
            except ValueError:
                return resp.status, raw.decode("utf-8", "replace")
        finally:
            conn.close()

    def new_budget(self, **extra):
        status, saved = self.req("POST", "/api/budgets", make_budget(**extra))
        self.assertEqual(status, 201)
        self.addCleanup(db.delete_budget, saved["id"])
        return saved


class ConflictTests(ServerCase):
    def test_second_save_with_an_old_version_is_rejected(self):
        original = self.new_budget()
        url = f"/api/budgets/{original['id']}"
        status, ana = self.req("PUT", url, {**original, "title": "Lo de Ana"})
        self.assertEqual(status, 200)

        status, answer = self.req("PUT", url, {**original, "title": "Lo de Luis"})
        self.assertEqual(status, 409)
        self.assertTrue(answer["conflict"])
        self.assertIn("No se guardó nada", answer["error"])
        self.assertEqual(answer["current"]["title"], "Lo de Ana")
        self.assertIn("grandTotal", answer["current"]["summary"])
        self.assertEqual(self.req("GET", url)[1]["title"], "Lo de Ana")

        # Con la versión nueva sí entra
        status, saved = self.req("PUT", url, {**original, "title": "Lo de Luis", "updatedAt": ana["updatedAt"]})
        self.assertEqual((status, saved["title"]), (200, "Lo de Luis"))
        self.assertEqual(self.req("PUT", url, {**saved, "updatedAt": None})[0], 409)

    def test_only_one_of_many_simultaneous_saves_wins(self):
        original = self.new_budget()
        results = []
        barrier = threading.Barrier(6)

        def save(i):
            barrier.wait()
            try:
                import revisions
                revisions.save(original["id"], {**original, "title": f"Persona {i}"}, original["updatedAt"], author=None)
                results.append(i)
            except db.VersionConflict:
                pass

        threads = [threading.Thread(target=save, args=(i,)) for i in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(results), 1)
        self.assertEqual(db.get_budget(original["id"])["title"], f"Persona {results[0]}")

    def test_overwriting_keeps_the_other_version_as_a_revision(self):
        original = self.new_budget()
        url = f"/api/budgets/{original['id']}"
        ana = self.req("PUT", url, {**original, "title": "Lo de Ana", "updatedByName": "Ana Ruiz"})[1]
        status, saved = self.req(
            "PUT", url, {**original, "title": "Lo de Luis", "updatedAt": ana["updatedAt"], "keepPrevious": True})
        self.assertEqual((status, saved["title"]), (200, "Lo de Luis"))
        self.assertNotIn("keepPrevious", saved)
        kept = self.req("GET", f"{url}/revisions")[1]["revisions"]
        self.assertEqual([(r["reason"], r["label"]) for r in kept], [("overwritten", "Versión de Ana Ruiz")])
        self.assertEqual(self.req("GET", f"{url}/revisions/{kept[0]['id']}")[1]["budget"]["title"], "Lo de Ana")

    def test_deleted_while_editing(self):
        original = self.new_budget()
        self.assertEqual(self.req("DELETE", f"/api/budgets/{original['id']}")[0], 200)
        status, answer = self.req("PUT", f"/api/budgets/{original['id']}", original)
        self.assertEqual((status, answer["conflict"], answer["current"]), (409, True, None))
        self.assertIn("eliminó", answer["error"])
        # Guardarlo de nuevo lo devuelve con el mismo id; una segunda vez ya no lo reemplaza
        status, again = self.req("POST", "/api/budgets", original)
        self.assertEqual((status, again["id"]), (201, original["id"]))
        self.assertEqual(self.req("POST", "/api/budgets", {**original, "title": "Otra"})[0], 409)

    def test_catalog_sync_reports_which_budgets_moved(self):
        linked = self.new_budget()
        other = self.new_budget(sections=[])
        item = {"id": "res-prueba", "code": "INSUMO-SECRETO", "name": "Panel de yeso", "category": "material",
                "uom": "hoja", "unitCost": 150, "currency": "MXN", "syncBudgets": True}
        self.addCleanup(db.delete_catalog_item, "res-prueba")
        status, saved = self.req("PUT", "/api/catalog/res-prueba", item)
        self.assertEqual(status, 200)
        versions = self.req("GET", "/api/budgets/versions")[1]["versions"]
        self.assertEqual(
            saved["syncedBudgets"],
            [{"id": linked["id"], "from": linked["updatedAt"], "to": versions[linked["id"]], "unitCost": 150.0}])
        self.assertEqual(saved["pendingBudgets"], [])
        self.assertEqual(versions[other["id"]], other["updatedAt"])
        after = self.req("GET", f"/api/budgets/{linked['id']}")[1]
        self.assertEqual(after["sections"][0]["items"][0]["components"][0]["unitCost"], 150)
        self.assertEqual(after["updatedVia"], "catalog")
        # Repetirlo sin cambios no mueve ningún presupuesto
        self.assertEqual(self.req("PUT", "/api/catalog/res-prueba", item)[1]["syncedBudgets"], [])
        # Guardar el presupuesto quita la marca
        self.assertNotIn("updatedVia", self.req("PUT", f"/api/budgets/{linked['id']}", after)[1])


    def test_catalog_sync_converts_to_the_currency_of_each_budget(self):
        pesos, dollars = self.new_budget(), self.new_budget(currency="USD")
        item = {"id": "res-prueba", "code": "X", "name": "Panel de yeso", "uom": "hoja", "unitCost": 22, "currency": "USD", "syncBudgets": True}
        self.addCleanup(db.delete_catalog_item, "res-prueba")
        self.addCleanup(self.req, "PUT", "/api/fx-rates", {"rates": {"USD": None}})
        cost = lambda b: self.req("GET", f"/api/budgets/{b['id']}")[1]["sections"][0]["items"][0]["components"][0]["unitCost"]  # noqa: E731

        # Sin tipo de cambio el de pesos no se toca y se dice cuál fue
        saved = self.req("PUT", "/api/catalog/res-prueba", item)[1]
        self.assertEqual([s["id"] for s in saved["syncedBudgets"]], [dollars["id"]])
        self.assertEqual(saved["pendingBudgets"], [{"id": pesos["id"], "code": pesos["code"], "currency": "MXN"}])
        self.assertEqual((cost(pesos), cost(dollars)), (100, 22))

        self.req("PUT", "/api/fx-rates", {"rates": {"USD": 18.5}})
        saved = self.req("PUT", "/api/catalog/res-prueba", item)[1]
        self.assertEqual([(s["id"], s["unitCost"]) for s in saved["syncedBudgets"]], [(pesos["id"], 407.0)])
        self.assertEqual((cost(pesos), cost(dollars)), (407.0, 22))

        # Un precio en pesos llega a los dólares con sus decimales: no se queda en 0.05
        saved = self.req("PUT", "/api/catalog/res-prueba", {**item, "unitCost": 0.85, "currency": "MXN"})[1]
        self.assertEqual((cost(pesos), cost(dollars)), (0.85, 0.0459))


class RevisionTests(ServerCase):
    def test_freeze_compare_and_restore(self):
        budget = self.new_budget()
        url = f"/api/budgets/{budget['id']}"
        status, answer = self.req(
            "POST", f"{url}/revisions", {"baseVersion": budget["updatedAt"], "label": "  Primera\n entrega "})
        self.assertEqual(status, 201)
        first = answer["revisions"][0]
        self.assertEqual((first["number"], first["label"], first["reason"]), (1, "Primera entrega", "manual"))
        self.assertEqual((first["grandTotal"], first["itemCount"], first["currency"]), (1531.2, 1, "MXN"))
        self.assertNotIn("budget", first)

        changed = self.req("PUT", url, {**budget, "profitPct": 50, "status": "sent"})[1]
        # Con una versión vieja en pantalla no se congela ni se restaura
        for path in (f"{url}/revisions", f"{url}/revisions/{first['id']}/restore"):
            self.assertEqual(self.req("POST", path, {"baseVersion": budget["updatedAt"]})[0], 409)

        frozen = self.req("GET", f"{url}/revisions/{first['id']}")[1]
        self.assertEqual((frozen["budget"]["profitPct"], frozen["budget"]["summary"]["grandTotal"]), (20, 1531.2))

        status, answer = self.req(
            "POST", f"{url}/revisions/{first['id']}/restore", {"baseVersion": changed["updatedAt"]})
        self.assertEqual(status, 200)
        self.assertEqual((answer["budget"]["profitPct"], answer["budget"]["status"]), (20, "draft"))
        self.assertGreater(answer["budget"]["updatedAt"], changed["updatedAt"])
        self.assertEqual(
            [(r["number"], r["reason"], r["label"]) for r in answer["revisions"]],
            [(2, "before_restore", "Antes de volver a la revisión 1"), (1, "manual", "Primera entrega")])

        # Volver a la 2 devuelve lo que había
        status, answer = self.req(
            "POST", f"{url}/revisions/{answer['revisions'][0]['id']}/restore", {"baseVersion": answer["budget"]["updatedAt"]})
        self.assertEqual((status, answer["budget"]["profitPct"]), (200, 50))
        self.assertEqual(self.req(
            "POST", f"{url}/revisions/rev-otra/restore", {"baseVersion": answer["budget"]["updatedAt"]})[0], 404)
        self.assertEqual(self.req("GET", f"{url}/revisions/rev-otra")[0], 404)

    def test_deleting_the_budget_deletes_its_history(self):
        budget = self.new_budget()
        url = f"/api/budgets/{budget['id']}"
        self.req("POST", f"{url}/revisions", {"baseVersion": budget["updatedAt"]})
        token = self.req("POST", f"{url}/shares", {
            "baseVersion": budget["updatedAt"], "days": 7, "company": COMPANY})[1]["shares"][0]["token"]
        self.assertEqual(self.req("GET", f"/api/public/quotes/{token}")[0], 200)
        self.req("DELETE", url)
        self.assertEqual(self.req("GET", f"/api/public/quotes/{token}")[0], 404)
        with db.get_conn() as conn:
            for table in ("budget_revisions", "quote_shares", "budget_audits"):
                count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE budget_id = ?", (budget["id"],)).fetchone()[0]
                self.assertEqual(count, 0, table)


class ShareTests(ServerCase):
    def share(self, budget, **extra):
        body = {"baseVersion": budget["updatedAt"], "label": "Para Juan, precio especial", "days": 30, "company": COMPANY}
        status, answer = self.req("POST", f"/api/budgets/{budget['id']}/shares", {**body, **extra})
        self.assertEqual(status, 201, answer)
        return answer["shares"][0]

    def test_the_client_only_receives_the_quote(self):
        budget = self.new_budget(discountType="percent", discountValue=10, updatedByName="Ana Ruiz")
        share = self.share(budget)
        self.assertGreaterEqual(len(share["token"]), 40)
        status, body = self.req("GET", f"/api/public/quotes/{share['token']}")
        self.assertEqual(status, 200)
        self.assertEqual(self.headers["cache-control"], "no-store")
        self.assertIn("noindex", self.headers["x-robots-tag"])
        self.assertEqual(set(body), {"company", "quote", "expiresAt"})
        self.assertEqual(body["company"], {k: v for k, v in COMPANY.items() if k != "secreto"})

        quote = body["quote"]
        item = quote["sections"][0]["items"][0]
        self.assertEqual((quote["clientName"], quote["notes"]), ("Juan Pérez", "Incluye instalación"))
        self.assertEqual((item["name"], item["description"]), ("Muro de tablaroca", "Doble cara"))
        self.assertEqual(
            item["computed"], {"unitPrice": 132.0, "netUnitPrice": 118.8, "lineSubtotal": 1320.0, "lineNetSubtotal": 1188.0})
        self.assertEqual(set(item), {"id", "code", "name", "description", "uom", "quantity", "computed"})
        self.assertEqual(set(quote["sections"][0]), {"id", "title", "computed", "items"})
        self.assertEqual(set(quote["summary"]), set(shares.SUMMARY_FIELDS))
        self.assertEqual(set(quote), set(shares.QUOTE_FIELDS) | {"sections", "summary"})
        text = json.dumps(body, ensure_ascii=False)
        for private in ("NOTA-INTERNA", "NOTA-DEL-PRESUPUESTO", "INSUMO-SECRETO", "Panel de yeso", "Ana Ruiz",
                        "precio especial", "secreto", "Margin", "Profit", "Cost", "overhead", "components", "status"):
            self.assertNotIn(private, text)

    def test_it_shows_a_frozen_version_until_someone_updates_it(self):
        budget = self.new_budget()
        url = f"/api/budgets/{budget['id']}"
        share = self.share(budget)
        self.assertEqual((share["state"], share["outdated"], share["revisionNumber"]), ("active", False, 1))
        # Otro enlace del mismo guardado reutiliza la revisión
        self.assertEqual(self.share(budget, label="")["revisionNumber"], 1)

        # Un cambio interno que no mueve lo que ve el cliente no lo marca como desactualizado
        same_price = self.req("PUT", url, {**budget, "internalNotes": "otra", "status": "sent"})[1]
        self.assertFalse(any(s["outdated"] for s in self.req("GET", f"{url}/shares")[1]["shares"]))

        changed = self.req("PUT", url, {**same_price, "title": "Oficina, segunda etapa"})[1]
        self.assertTrue(all(s["outdated"] for s in self.req("GET", f"{url}/shares")[1]["shares"]))
        public = f"/api/public/quotes/{share['token']}"
        self.assertEqual(self.req("GET", public)[1]["quote"]["title"], "Oficina")

        self.assertEqual(self.req("POST", f"{url}/shares/{share['id']}/refresh", {"baseVersion": budget["updatedAt"]})[0], 409)
        status, answer = self.req("POST", f"{url}/shares/{share['id']}/refresh", {
            "baseVersion": changed["updatedAt"], "company": {**COMPANY, "name": "Estudio Gamma"}})
        self.assertEqual(status, 200)
        updated = next(s for s in answer["shares"] if s["id"] == share["id"])
        self.assertEqual((updated["token"], updated["outdated"], updated["revisionNumber"]), (share["token"], False, 2))
        body = self.req("GET", public)[1]
        self.assertEqual((body["quote"]["title"], body["company"]["name"]), ("Oficina, segunda etapa", "Estudio Gamma"))

    def test_views_revoked_expired_and_unknown(self):
        budget = self.new_budget()
        url = f"/api/budgets/{budget['id']}/shares"
        share, other = self.share(budget), self.share(budget)
        public = f"/api/public/quotes/{share['token']}"
        for _ in range(2):
            self.req("GET", public)
        counts = {s["id"]: s for s in self.req("GET", url)[1]["shares"]}
        self.assertEqual((counts[share["id"]]["viewCount"], counts[other["id"]]["viewCount"]), (2, 0))
        self.assertIsNotNone(counts[share["id"]]["lastViewedAt"])

        listed = self.req("DELETE", f"{url}/{share['id']}")[1]["shares"]
        self.assertEqual({s["id"]: s["state"] for s in listed}, {share["id"]: "revoked", other["id"]: "active"})
        status, body = self.req("GET", public)
        self.assertEqual((status, body["state"]), (410, "revoked"))
        self.assertEqual(body["company"], {"name": "Estudio Beta", "email": "hola@example.com", "phone": "555 0100"})
        self.assertNotIn("quote", body)
        self.assertEqual(self.req("POST", f"{url}/{share['id']}/refresh", {"baseVersion": budget["updatedAt"]})[0], 409)

        past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        with db.get_conn() as conn:
            conn.execute("UPDATE quote_shares SET expires_at = ? WHERE id = ?", (past, other["id"]))
        status, body = self.req("GET", f"/api/public/quotes/{other['token']}")
        self.assertEqual((status, body["state"]), (410, "expired"))
        for token in ("no-existe", "", "%27%20OR%201=1"):
            self.assertEqual(self.req("GET", f"/api/public/quotes/{token}")[0], 404)

    def test_only_the_offered_terms_are_valid(self):
        budget = self.new_budget()
        for days in (0, 31, 3650, "30", None):
            status, answer = self.req(
                "POST", f"/api/budgets/{budget['id']}/shares", {"baseVersion": budget["updatedAt"], "days": days})
            self.assertEqual(status, 400, days)
        self.assertEqual(self.req("GET", f"/api/budgets/{budget['id']}/shares")[1]["shares"], [])

    def test_the_link_is_not_written_to_the_log(self):
        log = io.StringIO()
        with contextlib.redirect_stderr(log):
            self.req("GET", "/api/public/quotes/token-que-no-debe-verse")
            self.req("GET", "/c/token-que-no-debe-verse")
        self.assertNotIn("token-que-no-debe-verse", log.getvalue())
        self.assertIn("/public/quotes/***", log.getvalue())


class ShareAccessTests(ServerCase):
    """El enlace abre sin cuenta; todo lo demás sigue protegido."""

    def make_share(self):
        saved = db.create_budget(make_budget())
        self.addCleanup(db.delete_budget, saved["id"])
        shares.create(saved["id"], saved["updatedAt"], label="", days=7, company=COMPANY, author=None)
        return saved, shares.list_for(saved["id"])[0]

    def test_with_the_server_password(self):
        saved, share = self.make_share()
        previous = (server_app.AUTH_USER, server_app.AUTH_PASSWORD)
        server_app.AUTH_USER, server_app.AUTH_PASSWORD = "arca", "s3cret-prueba"
        try:
            self.assertEqual(self.req("GET", f"/api/public/quotes/{share['token']}")[0], 200)
            status, html = self.req("GET", f"/c/{share['token']}")
            self.assertEqual(status, 200)
            self.assertIn('<div id="root">', html)
            self.assertIn("<title>Cotización</title>", html)
            self.assertNotIn('name="description"', html)
            self.assertEqual((self.headers["referrer-policy"], self.headers["cache-control"]), ("no-referrer", "no-store"))
            for path in ("/", "/api/budgets", "/api/budgets/versions", "/api/fx-rates", f"/api/budgets/{saved['id']}/shares"):
                self.assertEqual(self.req("GET", path)[0], 401, path)
        finally:
            server_app.AUTH_USER, server_app.AUTH_PASSWORD = previous

    def test_with_google_the_team_is_not_counted_and_authors_are_kept(self):
        env = {"ARCA_FIREBASE_API_KEY": "clave-de-prueba", "ARCA_FIREBASE_PROJECT_ID": "arca-pruebas",
               "ARCA_ADMINS": "jefa@example.com"}
        tmp = tempfile.TemporaryDirectory(prefix="arca-links-", ignore_cleanup_errors=True)
        env["ARCA_SESSION_KEY_FILE"] = str(Path(tmp.name) / "session.key")
        saved_env = {k: os.environ.get(k) for k in env}
        os.environ.update(env)
        auth._key = None
        try:
            db.record_login("jefa@example.com", "Jefa Uno", "", True)
            cookie = auth.issue_session("jefa@example.com")
            saved, share = self.make_share()
            url = f"/api/budgets/{saved['id']}"
            public = f"/api/public/quotes/{share['token']}"
            self.assertEqual(self.req("GET", public)[0], 200)
            self.assertEqual(self.req("GET", public, cookie=cookie)[0], 200)
            self.assertEqual(shares.list_for(saved["id"])[0]["viewCount"], 1)
            for method, path in (("GET", f"{url}/revisions"), ("POST", f"{url}/shares"), ("GET", "/api/fx-rates")):
                self.assertEqual(self.req(method, path, {} if method == "POST" else None)[0], 401, path)

            status, answer = self.req("POST", f"{url}/revisions", {"baseVersion": saved["updatedAt"]}, cookie=cookie)
            self.assertEqual((status, answer["revisions"][0]["createdByName"]), (201, "Jefa Uno"))
            updated = self.req("PUT", url, {**saved, "title": "De la jefa"}, cookie=cookie)[1]
            self.assertEqual(updated["updatedByName"], "Jefa Uno")
            status, answer = self.req("PUT", url, saved, cookie=cookie)
            self.assertEqual(status, 409)
            self.assertTrue(answer["error"].startswith("Jefa Uno guardó cambios"))
        finally:
            for key, value in saved_env.items():
                os.environ.pop(key, None) if value is None else os.environ.__setitem__(key, value)
            auth._key = None
            tmp.cleanup()


class CompanyTests(ServerCase):
    def test_the_whole_team_shares_the_company_data(self):
        self.assertEqual(self.req("GET", "/api/company"), (200, {"company": None}))
        status, body = self.req("PUT", "/api/company", {"company": COMPANY})
        self.assertEqual(status, 200)
        self.assertEqual(body["company"], {k: v for k, v in COMPANY.items() if k != "secreto"})
        self.assertEqual(self.req("GET", "/api/company"), (200, body))


class FxTests(ServerCase):
    def test_rates_are_validated_and_dated_one_by_one(self):
        self.assertEqual(self.req("GET", "/api/fx-rates")[1], {"base": "MXN", "rates": {}})
        status, body = self.req("PUT", "/api/fx-rates", {"rates": {"usd": "18.5", "EUR": 20, "MXN": 9, "GBP": ""}})
        self.assertEqual(status, 200)
        self.assertEqual({k: v["rate"] for k, v in body["rates"].items()}, {"USD": 18.5, "EUR": 20.0})
        first = body["rates"]
        body = self.req("PUT", "/api/fx-rates", {"rates": {"USD": 18.5, "EUR": 21}})[1]
        self.assertEqual(body["rates"]["USD"], first["USD"])
        self.assertGreater(body["rates"]["EUR"]["updatedAt"], first["EUR"]["updatedAt"])
        # Lo que no se envía no se toca, y vaciar una moneda la quita
        body = self.req("PUT", "/api/fx-rates", {"rates": {"EUR": None}})[1]
        self.assertEqual(body["rates"], {"USD": first["USD"]})
        for bad in ({"USD": 0}, {"USD": -1}, {"USD": "abc"}, {"USD": "nan"}, {"DOLAR": 18}, {"USD": 1e9}):
            status, answer = self.req("PUT", "/api/fx-rates", {"rates": bad})
            self.assertEqual(status, 400, bad)
        self.assertEqual(self.req("GET", "/api/fx-rates")[1], body)


class InternalNoteTests(unittest.TestCase):
    """Las referencias automáticas nombran otros proyectos: no deben llegar a la cotización de un cliente."""

    def test_split(self):
        docs = {"Documento histórico", "Cocina de prueba"}
        cases = {
            "Referencia: COT-7 · Casa Pérez": ("", "Referencia: COT-7 · Casa Pérez"),
            "Referencia: presupuesto.PDF": ("", "Referencia: presupuesto.PDF"),
            "Referencia: Cocina de prueba": ("", "Referencia: Cocina de prueba"),
            "30 ml × 2.60 · Espacio: Sala · Precio de referencia: Muro (COT-7 · Casa Pérez)":
                ("30 ml × 2.60 · Espacio: Sala", "Precio de referencia: Muro (COT-7 · Casa Pérez)"),
            "Dos puertas · Sin precio: captura el costo.": ("Dos puertas", "Sin precio: captura el costo."),
            "Referencia: COT-7 · Casa Pérez\nIncluye flete": ("Incluye flete", "Referencia: COT-7 · Casa Pérez"),
            # Lo escribió una persona para el cliente
            "Referencia: plano A-101": ("Referencia: plano A-101", ""),
            "Pintura vinílica · dos manos": ("Pintura vinílica · dos manos", ""),
            "": ("", ""),
        }
        for text, expected in cases.items():
            self.assertEqual(db.split_auto_reference(text, docs), expected, text)

    def test_saved_budgets_are_moved_once_and_keep_their_version(self):
        db.init_db()
        budget = make_budget(notes="Alcance completo\nImportado desde otro-cliente.xlsx (xlsx)")
        item = budget["sections"][0]["items"][0]
        item["description"] = "Referencia: COT-7 · Casa Pérez"
        del item["internalNote"], budget["internalNotes"]
        saved = db.create_budget(budget)
        self.addCleanup(db.delete_budget, saved["id"])
        with db.get_conn() as conn:
            conn.execute("DELETE FROM seed_log WHERE id = 'notas-internas'")
        db.init_db()
        moved = db.get_budget(saved["id"])
        item = moved["sections"][0]["items"][0]
        self.assertEqual((item["description"], item["internalNote"]), ("", "Referencia: COT-7 · Casa Pérez"))
        self.assertEqual((moved["notes"], moved["internalNotes"]), ("Alcance completo", "Importado desde otro-cliente.xlsx (xlsx)"))
        self.assertEqual(moved["updatedAt"], saved["updatedAt"])

        # Ya no vuelve a correr: si alguien lo escribe a mano, se queda donde lo puso
        item["description"] = "Referencia: COT-7 · Casa Pérez"
        db.save_budget(moved)
        db.init_db()
        self.assertEqual(db.get_budget(saved["id"])["sections"][0]["items"][0]["description"], "Referencia: COT-7 · Casa Pérez")


if __name__ == "__main__":
    unittest.main()
