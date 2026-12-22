"""Corre las pruebas de la lógica de la interfaz (scripts/ui_logic.test.mjs) junto con las del servidor."""

import os
import subprocess
import unittest

from test_parity import ROOT_DIR, _find_node

TESTS = ROOT_DIR / "scripts" / "ui_logic.test.mjs"


@unittest.skipIf(_find_node() is None, "Node.js no está disponible")
class UiLogicTests(unittest.TestCase):
    def test_ui_logic(self):
        env = {k: v for k, v in os.environ.items() if k != "NODE_TEST_CONTEXT"}
        proc = subprocess.run(
            [_find_node(), "--test", str(TESTS)], capture_output=True, text=True, encoding="utf-8", timeout=60, env=env
        )
        self.assertEqual(proc.returncode, 0, proc.stdout[-6000:] + proc.stderr[-2000:])


if __name__ == "__main__":
    unittest.main()
