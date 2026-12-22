# ARCA — Presupuestos, Análisis de Precios Unitarios (APU) y Cotizaciones

A full-stack budgeting, Unit Price Analysis (UPA / APU), unit cost breakdown, and client quotation web application built with **React + Vite + TypeScript + Tailwind CSS** and a **Python 3.13 + SQLite** backend.

## Features

- **Budgets & Quotations**: Multi-section budgets with inline item editing, UOM, quantities, section subtotals, discounts (percentage or fixed), tax (VAT/IVA, inclusive or exclusive), and multi-currency formatting.
- **Unit Price Analysis (UPA / APU)**: Per-item breakdown across **Direct Materials**, **Direct Labor**, **Equipment & Tools**, and **Subcontracts / Other Direct Costs**, with yield/usage coefficients and waste/loss percentages.
- **Unit Cost → Unit Price Waterfall**: Transparent cost layering from Direct Cost → Overhead % → Contingency % → Break-even Total Unit Cost → Profit (**Markup % on Cost** or **Gross Margin % on Price** toggle), with project-wide defaults and per-item overrides.
- **Reusable Resource Catalog & UPA Templates**: Maintain central material/labor/equipment rates, propagate updated prices across linked budgets, import/export CSV, and save or insert UPA templates across Construction, Manufacturing, and Services.
- **Exports & Printable PDFs**:
  - Client Quotation view (with optional internal cost/margin toggle & customizable company header)
  - Technical UPA Breakdown Sheets & Consolidated Project Resource Explosion
  - One-click **Print / Save as PDF**
  - Multi-sheet **Excel (`.xlsx`)** workbook & **CSV** exports
- **Simultaneous Editing**: Each save carries the version it started from. If someone else saved first, ARCA shows what changed and lets you keep either version, or save yours as a separate budget. Nothing is overwritten silently.
- **Unsaved Work Is Kept**: If the Google session ends while the app is open, the sign-in screen covers it instead of closing it. After signing in again, a save that was waiting finishes by itself. Closing or reloading the page with unsaved changes asks first.
- **Revisions**: Freeze a budget with its prices and totals, compare any two versions item by item, and restore an earlier one (the current one is frozen first).
- **Client Link**: Read-only page for a frozen quotation at `/c/<token>`, with an expiry of 7, 30 or 90 days. Only a fixed list of fields leaves the server (`server/shares.py`): never costs, margins or internal notes. Links can be revoked. The token is random (256 bits) and is stored as is, so the link can be copied again from ARCA.
- **Portfolio**: Every budget converted to one currency. Budgets without an exchange rate are listed apart, never added 1 to 1.
- **Price Audit**: Automatic checks for losses, missing prices or quantities, outdated catalog prices, duplicates and out-of-range prices (`server/audit.py`). An optional Gemini opinion runs only on request, without the client, title, notes or company details.

## Quick Start

### Production Mode (Single Server)
Run `start.bat` or:
```powershell
C:\Users\aldan\AppData\Local\Programs\Python\Python313\python.exe server\app.py
```
Then open `http://127.0.0.1:8000`.

### Development Mode (Hot Reload)
1. Start the Python API server on port 8000:
   ```powershell
   C:\Users\aldan\AppData\Local\Programs\Python\Python313\python.exe server\app.py
   ```
2. Start the Vite dev server on port 5173:
   ```powershell
   $env:PATH = "C:\Program Files\nodejs;" + $env:PATH
   npm.cmd run dev
   ```

## Tests

```powershell
cd server
C:\Users\aldan\AppData\Local\Programs\Python\Python313\python.exe -m unittest discover -v
```

- Los tests usan una base de datos SQLite temporal (`server/_testdb.py`); nunca tocan `data/upa_budgets.db`.
- `test_parity.py` comprueba que el motor de precios de Python (`server/pricing.py`, usado en exportaciones) y el de TypeScript (`src/lib/pricing.ts`, usado en pantalla) den exactamente los mismos números. Requiere Node ≥ 23.6; si no hay Node se omite. **Cualquier cambio en una fórmula debe hacerse en ambos archivos.**
- `test_ui_logic.py` ejecuta `scripts/ui_logic.test.mjs` (comparar versiones, cartera y guardado) con Node; también se omite si no hay Node.
- La variable de entorno `UPA_DB_PATH` permite apuntar el servidor a otra base de datos.

## Publicar en internet

Para usar ARCA desde otros dispositivos (Google Cloud + tu dominio, con HTTPS), sigue
[deploy/README.md](deploy/README.md). Una vez instalado, **publicar es hacer `git push` a `main`**:
GitHub Actions prueba el cambio y el servidor instala la versión nueva en unos minutos.

Variables del servidor:

| Variable | Uso | Predeterminado |
|---|---|---|
| `ARCA_FIREBASE_API_KEY`, `ARCA_FIREBASE_AUTH_DOMAIN`, `ARCA_FIREBASE_PROJECT_ID`, `ARCA_FIREBASE_APP_ID` | Activan el inicio de sesión con Google (Firebase Authentication). Con ellas, solo entran las cuentas de la lista de acceso | vacías: sin Google |
| `ARCA_ADMINS` | Correos de administradores, separados por coma. Siempre tienen acceso y administran la lista desde **Accesos** | vacía |
| `ARCA_PREVIEW_ORIGINS` | Direcciones de la vista previa de AI Studio (`https://...`), separadas por coma. Desde ahí se consultan los datos con la cuenta de Google, en solo lectura | vacía: sin vista previa |
| `ARCA_PASSWORD` | Contraseña única (HTTP Basic). Solo se usa si no está activo el acceso con Google | vacía: sin contraseña, solo para uso local |
| `ARCA_USER` | Usuario de la contraseña única | `arca` |
| `HOST` / `PORT` | Dirección y puerto donde escucha | `127.0.0.1` / `8000` |
| `UPA_DB_PATH` | Ruta de la base SQLite | `data/upa_budgets.db` |
| `GEMINI_API_KEY` | Extracción con IA en Memoria RAG (opcional) | vacía: extracción sin IA |

Sin ninguna de estas variables (uso local), ARCA abre directo, sin inicio de sesión.
