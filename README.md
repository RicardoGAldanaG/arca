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
- La variable de entorno `UPA_DB_PATH` permite apuntar el servidor a otra base de datos.

## Publicar en internet

Para usar ARCA desde otros dispositivos (Google Cloud + tu dominio, con HTTPS y contraseña), sigue
[deploy/README.md](deploy/README.md). Variables del servidor:

| Variable | Uso | Predeterminado |
|---|---|---|
| `ARCA_PASSWORD` | Activa el acceso con usuario y contraseña (HTTP Basic) | vacía: sin contraseña, solo para uso local |
| `ARCA_USER` | Usuario de acceso | `arca` |
| `HOST` / `PORT` | Dirección y puerto donde escucha | `127.0.0.1` / `8000` |
| `UPA_DB_PATH` | Ruta de la base SQLite | `data/upa_budgets.db` |
