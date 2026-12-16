"""Copia consistente de una base SQLite, aunque esté abierta por el servidor local.

Uso: py -3 scripts/db_snapshot.py <origen.db> <destino.db>
"""

import sqlite3
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
dst = sqlite3.connect(dst_path)
with dst:
    src.backup(dst)
count = dst.execute("SELECT COUNT(*) FROM budgets").fetchone()[0]
src.close()
dst.close()
print(f"Copia lista: {count} presupuestos")
