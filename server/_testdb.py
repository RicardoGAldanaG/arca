"""Aísla los tests en una base de datos SQLite temporal.

Importa este módulo ANTES que `db` en cada archivo de tests: fija UPA_DB_PATH
para que los tests nunca escriban en data/upa_budgets.db (los datos reales).
"""

import atexit
import os
import tempfile
from pathlib import Path

if "UPA_DB_PATH" not in os.environ:
    _tmp = tempfile.TemporaryDirectory(prefix="upa-test-", ignore_cleanup_errors=True)
    atexit.register(_tmp.cleanup)
    os.environ["UPA_DB_PATH"] = str(Path(_tmp.name) / "test_budgets.db")

TEST_DB_PATH = Path(os.environ["UPA_DB_PATH"])
