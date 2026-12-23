import React, { useMemo, useState } from 'react';
import { Download, Plus, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { Notice } from './Modal';
import { currencyOf } from '../lib/currency';
import { CATEGORY_META, CURRENCY_OPTIONS, formatMoney } from '../lib/pricing';
import type { CatalogPending, CatalogResource, ComponentCategory, DomainType } from '../types/budget';

interface CatalogManagerProps {
  items: CatalogResource[];
  /** Devuelve a cuántos presupuestos llegó el cambio y a cuáles no se pudo llevar; null si no se guardó. */
  onSave: (
    item: Partial<CatalogResource> & { syncBudgets?: boolean }
  ) => Promise<{ synced: number; pending: CatalogPending[] } | null>;
  onDelete: (id: string) => Promise<void>;
  /** `currency` es la de los renglones que no la dicen. */
  onImportCsv: (csv: string, currency: string) => Promise<number>;
}

const CATEGORIES: ComponentCategory[] = ['material', 'labor', 'equipment', 'subcontract'];
const DOMAINS: DomainType[] = ['construction', 'manufacturing', 'services', 'general'];

const DOMAIN_LABELS: Record<DomainType, string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : 'No se pudo completar.');

export const CatalogManager: React.FC<CatalogManagerProps> = ({
  items,
  onSave,
  onDelete,
  onImportCsv,
}) => {
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<'all' | ComponentCategory>('all');
  const [domainFilter, setDomainFilter] = useState<'all' | DomainType>('all');
  const [editing, setEditing] = useState<Partial<CatalogResource> | null>(null);
  const [syncBudgets, setSyncBudgets] = useState(true);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvText, setCsvText] = useState(
    'code,name,category,domain,uom,unitCost,currency,supplier\nMAT-099,Ángulo Estructural de Acero 50x50mm,material,construction,m,210.00,MXN,MetroAcero'
  );
  const [csvCurrency, setCsvCurrency] = useState('MXN');
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (catFilter !== 'all' && it.category !== catFilter) return false;
      if (domainFilter !== 'all' && it.domain !== domainFilter) return false;
      if (!q) return true;
      return (
        it.name.toLowerCase().includes(q) ||
        it.code.toLowerCase().includes(q) ||
        it.supplier.toLowerCase().includes(q)
      );
    });
  }, [items, search, catFilter, domainFilter]);

  /** Guarda y dice cómo quedó. Si algo falla, lo escrito sigue ahí. */
  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError('');
    try {
      const message = await action();
      if (!message) return;
      setStatusMsg(message);
      setTimeout(() => setStatusMsg(''), Math.max(3500, message.length * 70));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name) return;
    run(async () => {
      const saved = await onSave({ ...editing, syncBudgets });
      if (!saved) return null;
      setEditing(null);
      const { synced, pending } = saved;
      return [
        'Insumo guardado.',
        synced > 0 && `El cambio llegó a ${synced === 1 ? 'un presupuesto' : `${synced} presupuestos`}.`,
        pending.length > 0 && `No cambió en ${pending.map((p) => p.code).join(', ')}: falta un tipo de cambio.`,
      ]
        .filter(Boolean)
        .join(' ');
    });
  };

  const handleImport = () =>
    run(async () => {
      const count = await onImportCsv(csvText, csvCurrency);
      setShowCsvModal(false);
      return count === 1 ? 'Se importó un insumo al catálogo.' : `Se importaron ${count} insumos al catálogo.`;
    });

  const open = (item: Partial<CatalogResource>) => {
    setError('');
    setEditing(item);
  };

  const exportCatalogCsv = () => {
    const header = 'code,name,category,domain,uom,unitCost,currency,supplier,notes\n';
    const rows = items
      .map((r) =>
        [r.code, r.name, r.category, r.domain, r.uom, r.unitCost, currencyOf(r), r.supplier, r.notes]
          .map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`)
          .join(',')
      )
      .join('\n');
    const blob = new Blob(['\ufeff' + header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'catalogo_insumos.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Catálogo de Insumos y Recursos</h1>
          <p className="text-sm text-slate-500">
            Base centralizada de materiales, tarifas de mano de obra, equipos y subcontratos. Al actualizar un precio puedes propagarlo a los APU vinculados.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportCatalogCsv}
            className="btn btn-soft btn-sm"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar CSV
          </button>
          <button
            type="button"
            onClick={() => {
              setError('');
              setShowCsvModal(true);
            }}
            className="btn btn-soft btn-sm"
          >
            <Upload className="h-3.5 w-3.5" />
            Importar CSV
          </button>
          <button
            type="button"
            onClick={() =>
              open({
                code: '',
                name: '',
                category: 'material',
                domain: 'construction',
                uom: 'unidad',
                unitCost: 0,
                currency: 'MXN',
                supplier: '',
                notes: '',
              })
            }
            className="btn btn-primary btn-sm"
          >
            <Plus className="h-4 w-4" />
            Nuevo Insumo
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-medium text-emerald-800">
          {statusMsg}
        </div>
      )}

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por código, nombre o proveedor..."
            className="field w-full rounded-full bg-white pl-10"
          />
        </div>
        <select
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value as 'all' | ComponentCategory)}
          className="field w-auto rounded-full bg-white"
        >
          <option value="all">Todas las Categorías</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_META[c].label}
            </option>
          ))}
        </select>
        <select
          value={domainFilter}
          onChange={(e) => setDomainFilter(e.target.value as 'all' | DomainType)}
          className="field w-auto rounded-full bg-white"
        >
          <option value="all">Todos los Sectores</option>
          {DOMAINS.map((d) => (
            <option key={d} value={d}>
              {DOMAIN_LABELS[d]}
            </option>
          ))}
        </select>
      </div>

      {/* Formulario Crear / Editar */}
      {editing && (
        <form
          onSubmit={handleSubmit}
          className="card space-y-4 p-6 ring-2 ring-sky-500"
        >
          <div className="text-sm font-bold text-slate-900">
            {editing.id ? 'Editar Insumo del Catálogo' : 'Agregar Insumo al Catálogo'}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
            <div>
              <label className="label">Código</label>
              <input
                type="text"
                value={editing.code || ''}
                onChange={(e) => setEditing({ ...editing, code: e.target.value })}
                className="field w-full num"
                placeholder="MAT-101"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Nombre del Insumo *</label>
              <input
                required
                type="text"
                value={editing.name || ''}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                className="field w-full"
              />
            </div>
            <div>
              <label className="label">Categoría</label>
              <select
                value={editing.category || 'material'}
                onChange={(e) =>
                  setEditing({ ...editing, category: e.target.value as ComponentCategory })
                }
                className="field w-full"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_META[c].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Unidad (UM)</label>
              <input
                type="text"
                value={editing.uom || 'unidad'}
                onChange={(e) => setEditing({ ...editing, uom: e.target.value })}
                className="field w-full"
              />
            </div>
            <div>
              <label className="label">Costo Unitario</label>
              <input
                type="number"
                step="any"
                min="0"
                value={editing.unitCost ?? 0}
                onChange={(e) =>
                  setEditing({ ...editing, unitCost: parseFloat(e.target.value) || 0 })
                }
                className="field w-full num"
              />
            </div>
            <div>
              <label className="label" htmlFor="insumo-moneda">Moneda</label>
              <select
                id="insumo-moneda"
                value={currencyOf(editing)}
                onChange={(e) => setEditing({ ...editing, currency: e.target.value })}
                className="field w-full"
              >
                {CURRENCY_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Sector</label>
              <select
                value={editing.domain || 'general'}
                onChange={(e) => setEditing({ ...editing, domain: e.target.value as DomainType })}
                className="field w-full"
              >
                {DOMAINS.map((d) => (
                  <option key={d} value={d}>
                    {DOMAIN_LABELS[d]}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="label">Proveedor / Fuente</label>
              <input
                type="text"
                value={editing.supplier || ''}
                onChange={(e) => setEditing({ ...editing, supplier: e.target.value })}
                className="field w-full"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="label">Notas</label>
              <input
                type="text"
                value={editing.notes || ''}
                onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                className="field w-full"
              />
            </div>
          </div>

          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {editing.id ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={syncBudgets}
                  onChange={(e) => setSyncBudgets(e.target.checked)}
                  className="field h-4 w-4 text-sky-600"
                />
                <RefreshCw className="h-3.5 w-3.5 text-sky-600" />
                Propagar costo unitario y nombre actualizados a todos los APU vinculados
              </label>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="btn btn-soft btn-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={busy}
                className="btn btn-primary btn-sm"
              >
                Guardar Insumo
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Modal Importar CSV */}
      {showCsvModal && (
        <div className="card space-y-4 p-6">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Importar Insumos desde CSV</h3>
            <button
              type="button"
              onClick={() => setShowCsvModal(false)}
              className="btn btn-ghost btn-sm"
            >
              Cerrar
            </button>
          </div>
          <p className="text-xs text-slate-500">
            Columnas admitidas: <code>code, name, category, domain, uom, unitCost, currency, supplier, notes</code>
          </p>
          <textarea
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            className="field field-sm w-full p-2.5 num"
          />
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                file.text().then(setCsvText);
              }}
              className="min-w-0 text-xs text-slate-600"
            />
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-600">
                Si no dice la moneda, es
                <select value={csvCurrency} onChange={(e) => setCsvCurrency(e.target.value)} className="field field-sm w-auto">
                  {CURRENCY_OPTIONS.map((c) => (
                    <option key={c.code}>{c.code}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={handleImport}
                disabled={busy}
                className="btn btn-primary btn-sm"
              >
                Importar Filas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tabla de Insumos */}
      {/* Celular: lista de tarjetas */}
      <ul className="card divide-y divide-slate-100 overflow-hidden md:hidden">
        {filtered.map((res) => (
          <li key={res.id} className="px-4 py-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${CATEGORY_META[res.category].bg} ${CATEGORY_META[res.category].color}`}
                  >
                    {CATEGORY_META[res.category].short}
                  </span>
                  <span className="num text-[11px] text-slate-400">{res.code}</span>
                </div>
                <div className="mt-1 font-semibold leading-snug text-slate-900">{res.name}</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  {[DOMAIN_LABELS[res.domain] || res.domain, res.supplier].filter(Boolean).join(' · ')}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="num font-bold text-slate-900">{formatMoney(res.unitCost, currencyOf(res))}</div>
                <div className="text-[11px] text-slate-500">por {res.uom}</div>
              </div>
            </div>
            <div className="mt-2 flex items-center justify-end gap-1">
              <button type="button" onClick={() => open(res)} className="btn btn-ghost btn-sm text-sky-700">
                Editar
              </button>
              <button
                type="button"
                onClick={() => window.confirm(`¿Eliminar "${res.name}" del catálogo?`) && onDelete(res.id)}
                className="icon-btn icon-btn-danger"
                title="Eliminar insumo"
                aria-label="Eliminar insumo"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </li>
        ))}
        {filtered.length === 0 && <li className="px-4 py-8 text-center text-slate-500">No se encontraron insumos.</li>}
      </ul>

      <div className="card hidden overflow-hidden md:block">
        <div className="relative overflow-x-auto">
          <table className="table-clean w-full text-left text-[13px]">
            <thead>
              <tr>
                <th className="px-4 py-3">Categoría</th>
                <th className="px-4 py-3">Código</th>
                <th className="px-4 py-3">Nombre del Insumo</th>
                <th className="px-4 py-3">Sector</th>
                <th className="px-4 py-3">Unidad</th>
                <th className="px-4 py-3 text-right">Costo Unitario</th>
                <th className="px-4 py-3">Proveedor</th>
                <th className="px-4 py-3 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((res) => (
                <tr key={res.id} className="hover:bg-slate-50/80">
                  <td className="px-4 py-2.5">
                    <span
                      className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${CATEGORY_META[res.category].bg} ${CATEGORY_META[res.category].color}`}
                    >
                      {CATEGORY_META[res.category].short}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 num text-slate-500">{res.code}</td>
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-slate-900">{res.name}</div>
                    {res.notes && <div className="text-[11px] text-slate-500">{res.notes}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{DOMAIN_LABELS[res.domain] || res.domain}</td>
                  <td className="px-4 py-2.5 text-slate-700">{res.uom}</td>
                  <td className="px-4 py-2.5 text-right num font-bold text-slate-900 tabular-nums">
                    {formatMoney(res.unitCost, currencyOf(res))}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{res.supplier}</td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => open(res)}
                        className="font-semibold text-sky-700 hover:underline"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => window.confirm(`¿Eliminar "${res.name}" del catálogo?`) && onDelete(res.id)}
                        className="icon-btn icon-btn-danger"
                        title="Eliminar insumo"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                    No se encontraron insumos.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
