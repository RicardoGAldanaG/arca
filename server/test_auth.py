"""Inicio de sesión con Google: cookie de sesión, lista de acceso y roles (sin llamar a Google)."""

import http.client
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SERVER_DIR))

import _testdb  # noqa: F401  (debe ir antes de `db`: usa una BD temporal)

import app as server_app
import auth
import db

FAKE_TOKENS = {
    "tok-jefa": {"email": "jefa@example.com", "name": "Jefa", "picture": ""},
    "tok-ana": {"email": "ana@example.com", "name": "Ana", "picture": ""},
    "tok-intruso": {"email": "intruso@example.com", "name": "Intruso", "picture": ""},
}
ENV = {
    "ARCA_FIREBASE_API_KEY": "clave-de-prueba",
    "ARCA_FIREBASE_PROJECT_ID": "arca-pruebas",
    "ARCA_ADMINS": "Jefa@Example.com",
}


class GoogleLoginTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        db.init_db()
        cls._tmp = tempfile.TemporaryDirectory(prefix="arca-auth-", ignore_cleanup_errors=True)
        cls._saved_env = {k: os.environ.get(k) for k in [*ENV, "ARCA_SESSION_KEY_FILE"]}
        os.environ.update(ENV)
        os.environ["ARCA_SESSION_KEY_FILE"] = str(Path(cls._tmp.name) / "session.key")
        auth._key = None
        cls._saved_verify = auth.verify_id_token
        auth.verify_id_token = lambda token: FAKE_TOKENS.get(token)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_app.BudgetHandler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        auth.verify_id_token = cls._saved_verify
        for key, value in cls._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        auth._key = None
        cls._tmp.cleanup()

    # -- utilidades -----------------------------------------------------------------------
    def _req(self, method, path, body=None, cookie=None, headers=None):
        hdrs = dict(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs["Content-Type"] = "application/json"
        if cookie:
            hdrs["Cookie"] = f"{auth.COOKIE_NAME}={cookie}"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, body=data, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read()
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else None
            except ValueError:
                payload = raw
            return resp.status, {k.lower(): v for k, v in resp.getheaders()}, payload
        finally:
            conn.close()

    def _login(self, token, headers=None):
        status, hdrs, body = self._req("POST", "/api/auth/session", {"idToken": token}, headers=headers)
        cookie = None
        if "set-cookie" in hdrs:
            cookie = hdrs["set-cookie"].split(";", 1)[0].split("=", 1)[1]
        return status, hdrs, body, cookie

    # -- pruebas --------------------------------------------------------------------------
    def test_public_config_and_protected_api(self):
        status, _, body = self._req("GET", "/api/auth/config")
        self.assertEqual(status, 200)
        self.assertEqual(body["mode"], "google")
        self.assertEqual(body["firebase"]["projectId"], "arca-pruebas")
        self.assertEqual(body["firebase"]["authDomain"], "arca-pruebas.firebaseapp.com")

        status, hdrs, body = self._req("GET", "/api/budgets")
        self.assertEqual(status, 401)
        self.assertEqual(body["error"], "auth_required")
        self.assertNotIn("www-authenticate", hdrs)  # sin la ventanita del navegador

        status, _, body = self._req("GET", "/api/auth/me")
        self.assertEqual((status, body["user"]), (200, None))

    def test_rejects_invalid_or_unlisted_accounts(self):
        status, hdrs, _, cookie = self._login("token-falso")
        self.assertEqual(status, 401)
        self.assertIsNone(cookie)
        status, _, body, cookie = self._login("tok-intruso")
        self.assertEqual(status, 403)
        self.assertEqual(body["email"], "intruso@example.com")
        self.assertIsNone(cookie)

    def test_admin_session_cookie_and_access_management(self):
        status, hdrs, body, cookie = self._login("tok-jefa", headers={"X-Forwarded-Proto": "https"})
        self.assertEqual(status, 200)
        self.assertEqual(body["user"]["role"], "admin")
        for attr in ("HttpOnly", "SameSite=Lax", "Secure", "Path=/"):
            self.assertIn(attr, hdrs["set-cookie"])

        status, _, body = self._req("GET", "/api/auth/me", cookie=cookie)
        self.assertEqual((status, body["user"]["email"], body["user"]["name"]), (200, "jefa@example.com", "Jefa"))
        self.assertEqual(self._req("GET", "/api/budgets", cookie=cookie)[0], 200)

        # Agrega a Ana como usuaria normal
        status, _, body = self._req("POST", "/api/users", {"email": " Ana@Example.com ", "role": "user"}, cookie=cookie)
        self.assertEqual(status, 200)
        listed = {u["email"]: u for u in body["users"]}
        self.assertTrue(listed["jefa@example.com"]["managedByServer"])
        self.assertEqual(listed["ana@example.com"]["role"], "user")
        self.assertEqual(self._req("POST", "/api/users", {"email": "no-es-correo"}, cookie=cookie)[0], 400)

        # Ana entra, guarda un presupuesto (queda registrada como autora) y no administra accesos
        status, _, _, ana = self._login("tok-ana")
        self.assertEqual(status, 200)
        self.assertEqual(self._req("GET", "/api/users", cookie=ana)[0], 403)
        status, _, saved = self._req("POST", "/api/budgets", {"code": "T-1", "title": "Prueba", "sections": []}, cookie=ana)
        self.assertEqual(status, 201)
        self.assertEqual(saved["updatedBy"], "ana@example.com")
        self.assertEqual(saved["updatedByName"], "Ana")
        self._req("DELETE", f"/api/budgets/{saved['id']}", cookie=cookie)

        # No se puede quitar a una administradora del servidor ni a uno mismo
        self.assertEqual(self._req("DELETE", "/api/users/jefa%40example.com", cookie=cookie)[0], 400)

        # Al quitar a Ana, su sesión deja de servir de inmediato
        status, _, body = self._req("DELETE", "/api/users/ana%40example.com", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertNotIn("ana@example.com", {u["email"] for u in body["users"]})
        self.assertEqual(self._req("GET", "/api/budgets", cookie=ana)[0], 401)

        # Cerrar sesión borra la cookie
        status, hdrs, _ = self._req("POST", "/api/auth/logout", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn("Max-Age=0", hdrs["set-cookie"])

    def test_tampered_and_expired_sessions_are_rejected(self):
        _, _, _, cookie = self._login("tok-jefa")
        payload, sig = cookie.split(".", 1)
        forged = auth._b64(json.dumps({"e": "jefa@example.com", "x": 9999999999}).encode()) + "." + sig
        self.assertEqual(self._req("GET", "/api/budgets", cookie=forged)[0], 401)
        self.assertEqual(self._req("GET", "/api/budgets", cookie=payload + ".xyz")[0], 401)
        old = auth.issue_session("jefa@example.com", now=0)
        self.assertIsNone(auth.read_session(old))
        self.assertEqual(auth.read_session(auth.issue_session("Jefa@Example.com")), "jefa@example.com")

    def test_large_uploads_without_a_session_get_a_clean_401(self):
        # La interfaz repite lo que recibió un 401 cuando la persona vuelve a entrar; con un error de red no podría.
        for _ in range(8):
            status, _, body = self._req("PUT", "/api/budgets/x", {"notes": "x" * 4_000_000})
            self.assertEqual((status, body), (401, {"error": "auth_required"}))

    def test_server_password_is_ignored_in_google_mode(self):
        import base64

        saved = (server_app.AUTH_USER, server_app.AUTH_PASSWORD)
        server_app.AUTH_USER, server_app.AUTH_PASSWORD = "arca", "s3cret-prueba"
        try:
            basic = "Basic " + base64.b64encode(b"arca:s3cret-prueba").decode()
            status, hdrs, _ = self._req("GET", "/api/budgets", headers={"Authorization": basic})
            self.assertEqual(status, 401)
            self.assertNotIn("www-authenticate", hdrs)
        finally:
            server_app.AUTH_USER, server_app.AUTH_PASSWORD = saved

    def test_ai_studio_preview_reads_with_token_but_cannot_write(self):
        origin = "https://ais-dev-prueba-123.us-east5.run.app"
        os.environ["ARCA_PREVIEW_ORIGINS"] = f"{origin}/, https://otra-vista.example"
        auth._token_cache.clear()
        try:
            bearer = {"Authorization": "Bearer tok-jefa", "Origin": origin}

            # El navegador pregunta antes (preflight): solo esa dirección, con token y sin cookie
            status, hdrs, _ = self._req("OPTIONS", "/api/budgets", headers={
                "Origin": origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization"})
            self.assertEqual(status, 204)
            self.assertEqual(hdrs["access-control-allow-origin"], origin)
            self.assertIn("Authorization", hdrs["access-control-allow-headers"])
            self.assertNotIn("access-control-allow-credentials", hdrs)  # la cookie nunca viaja desde otra dirección
            _, hdrs, _ = self._req("OPTIONS", "/api/budgets", headers={"Origin": "https://ajena.example"})
            self.assertNotIn("access-control-allow-origin", hdrs)

            # Configuración pública y sesión: la cuenta entra en solo lectura
            _, hdrs, _ = self._req("GET", "/api/auth/config", headers={"Origin": origin})
            self.assertEqual(hdrs["access-control-allow-origin"], origin)
            _, _, body = self._req("GET", "/api/auth/me", headers=bearer)
            self.assertEqual((body["user"]["email"], body["user"]["readOnly"]), ("jefa@example.com", True))

            # Consultar sí: listas, búsquedas y exportaciones
            status, hdrs, before = self._req("GET", "/api/budgets", headers=bearer)
            self.assertEqual((status, hdrs["access-control-allow-origin"]), (200, origin))
            self.assertEqual(self._req("POST", "/api/memory/search", {"query": "concreto"}, headers=bearer)[0], 200)

            # Cambiar no: nada se guarda ni se borra, y el aviso se puede leer desde la vista previa
            for method, path, payload in [
                ("POST", "/api/budgets", {"code": "VP-1", "title": "No debe guardarse", "sections": []}),
                ("PUT", "/api/budgets/cualquiera", {"title": "No"}),
                ("DELETE", "/api/budgets/cualquiera", None),
                ("POST", "/api/catalog", {"name": "No"}),
                ("POST", "/api/catalog/batch", {"items": [{"name": "No", "unitCost": 1, "currency": "MXN"}]}),
                ("POST", "/api/users", {"email": "nueva@example.com", "role": "user"}),
                ("DELETE", "/api/users/ana%40example.com", None),
            ]:
                status, hdrs, resp = self._req(method, path, payload, headers=bearer)
                self.assertEqual((status, resp.get("readOnly")), (403, True), f"{method} {path}")
                self.assertEqual(hdrs["access-control-allow-origin"], origin)
            self.assertEqual(self._req("GET", "/api/budgets", headers=bearer)[2], before)

            # Tokens falsos o de cuentas sin acceso no entran (y la vista previa puede leer el 401)
            status, hdrs, _ = self._req("GET", "/api/budgets", headers={"Authorization": "Bearer falso", "Origin": origin})
            self.assertEqual((status, hdrs["access-control-allow-origin"]), (401, origin))
            self.assertEqual(self._req("GET", "/api/budgets", headers={"Authorization": "Bearer tok-intruso"})[0], 401)

            # La sesión normal del sitio publicado sigue pudiendo guardar
            _, _, _, cookie = self._login("tok-jefa")
            _, _, body = self._req("GET", "/api/auth/me", cookie=cookie)
            self.assertFalse(body["user"]["readOnly"])
        finally:
            os.environ.pop("ARCA_PREVIEW_ORIGINS", None)
            auth._token_cache.clear()

    def test_preview_tokens_are_checked_with_google_once_and_roles_every_time(self):
        calls = []

        def counting_verify(token):
            calls.append(token)
            return FAKE_TOKENS.get(token)

        saved = auth.verify_id_token
        auth.verify_id_token = counting_verify
        auth._token_cache.clear()
        try:
            bearer = {"Authorization": "Bearer tok-ana"}
            _, _, _, admin = self._login("tok-jefa")
            self._req("POST", "/api/users", {"email": "ana@example.com", "role": "user"}, cookie=admin)
            for _ in range(3):
                self.assertEqual(self._req("GET", "/api/catalog", headers=bearer)[0], 200)
            self.assertEqual(calls.count("tok-ana"), 1)
            # Quitarle el acceso surte efecto aunque su token siga en memoria
            self._req("DELETE", "/api/users/ana%40example.com", cookie=admin)
            self.assertEqual(self._req("GET", "/api/catalog", headers=bearer)[0], 401)
        finally:
            auth.verify_id_token = saved
            auth._token_cache.clear()

    def test_removed_env_admin_loses_access(self):
        self._login("tok-jefa")  # crea la fila marcada como 'env'
        os.environ["ARCA_ADMINS"] = ""
        try:
            self.assertIsNone(auth.role_for("jefa@example.com"))
        finally:
            os.environ["ARCA_ADMINS"] = ENV["ARCA_ADMINS"]


if __name__ == "__main__":
    unittest.main()
