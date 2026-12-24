import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Layers,
  PackagePlus,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { MemoryStats } from './MemoryStats';
import { Equivalent } from './RatePrompt';
import { api } from '../lib/api';
import { currencyOf } from '../lib/currency';
import { CURRENCY_OPTIONS, formatMoney, formatQty } from '../lib/pricing';
import type { Rates } from '../lib/useRates';
import type {
  Budget,
  CatalogResource,
  DomainType,
  ExtractedDoc,
  ExtractedItem,
  HistoricalDoc,
  MemoryMatch,
  MemoryPriceStats,
} from '../types/budget';

interface HistoricalMemoryProps {
  activeBudget: Budget | null;
  rates: Rates;
  onImportAsBudget: (doc: ExtractedDoc) => Promise<void>;
  onInsertMatchIntoBudget: (match: MemoryMatch) => void;
  catalog: CatalogResource[];
  /** Compara los insumos del documento con el catálogo para agregar los que falten. */
  onReviewInputs: (doc: { id: string; title: string }) => void;
}

const DOMAIN_LABELS: Record<DomainType, string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

const SOURCE_BADGE: Record<MemoryMatch['sourceKind'], { label: string; cls: string }> = {
  historical: { label: 'Archivo histórico', cls: 'bg-violet-50 text-violet-700' },
  budget: { label: 'Presupuesto', cls: 'bg-sky-50 text-sky-700' },
  template: { label: 'Plantilla APU', cls: 'bg-emerald-50 text-emerald-700' },
  catalog: { label: 'Catálogo', cls: 'bg-amber-50 text-amber-700' },
};

const hasPrices = (doc: ExtractedDoc) =>
  doc.items.some((it) => it.unitCost > 0 || it.unitPrice > 0 || it.components?.some((c) => c.unitCost > 0));

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
    reader.readAsDataURL(file);
  });
}

export const HistoricalMemory: React.FC<HistoricalMemoryProps> = ({
  activeBudget,
  rates,
  onImportAsBudget,
  onInsertMatchIntoBudget,
  catalog,
  onReviewInputs,
}) => {
  const [docs, setDocs] = useState<HistoricalDoc[]>([]);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const [staged, setStaged] = useState<ExtractedDoc | null>(null);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MemoryMatch[]>([]);
  const [stats, setStats] = useState<MemoryPriceStats | null>(null);
  const [corpusSize, setCorpusSize] = useState(0);
  const [searching, setSearching] = useState(false);

  const loadDocs = useCallback(async () => {
    const res = await api.listMemoryDocs();
    setDocs(res.docs);
    setGeminiConfigured(res.geminiConfigured);
  }, []);

  const currency = activeBudget ? currencyOf(activeBudget) : 'MXN';
  const { fx } = rates;

  const runSearch = useCallback(async (qText: string) => {
    setSearching(true);
    try {
      const res = await api.searchMemory(qText, '', 25, currency);
      setResults(res.results);
      setStats(res.priceStats);
      setCorpusSize(res.corpusSize);
    } finally {
      setSearching(false);
    }
  }, [currency]);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  useEffect(() => {
    const timer = setTimeout(() => {
      runSearch(query);
    }, 180);
    return () => clearTimeout(timer);
    // Con otro tipo de cambio el rango de precios es otro, y el catálogo también sale en la búsqueda.
  }, [query, runSearch, fx, catalog]);

  const notify = (msg: string) => {
    setStatusMsg(msg);
    setErrorMsg('');
    setTimeout(() => setStatusMsg(''), 4000);
  };

  const handleFile = async (file: File) => {
    setExtracting(true);
    setErrorMsg('');
    try {
      const b64 = await fileToBase64(file);
      const extracted = await api.extractMemoryFile(file.name, b64);
      setStaged({ ...extracted, domain: extracted.domain || 'construction', notes: '' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al extraer el documento');
    } finally {
      setExtracting(false);
    }
  };

  const updateStagedItem = (idx: number, patch: Partial<ExtractedItem>) => {
    if (!staged) return;
    const nextItems = staged.items.map((it, i) => {
      if (i !== idx) return it;
      const merged = { ...it, ...patch };
      if (patch.quantity !== undefined || patch.unitPrice !== undefined) {
        merged.lineTotal = Number((merged.quantity * merged.unitPrice).toFixed(2));
      }
      if (patch.unitCost !== undefined) merged.costEstimated = false;
      return merged;
    });
    setStaged({
      ...staged,
      items: nextItems,
      grandTotal: Number(nextItems.reduce((acc, it) => acc + (it.lineTotal || 0), 0).toFixed(2)),
    });
  };

  const handleSaveToMemory = async (andCreateBudget = false) => {
    if (!staged) return;
    setSavingDoc(true);
    try {
      const { id } = await api.saveMemoryDoc(staged);
      if (andCreateBudget) {
        await onImportAsBudget(staged);
      }
      const title = staged.title;
      setStaged(null);
      await Promise.all([loadDocs(), runSearch(query)]);
      notify(
        andCreateBudget
          ? `"${title}" guardado en memoria RAG e importado como presupuesto editable.`
          : `"${title}" guardado en la memoria histórica RAG.`
      );
      if (hasPrices(staged)) onReviewInputs({ id, title });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error al guardar en memoria');
    } finally {
      setSavingDoc(false);
    }
  };

  const handleAddEmptyStagedRow = () => {
    if (!staged) return;
    setStaged({
      ...staged,
      items: [
        ...staged.items,
        {
          sectionTitle: '01. Partidas',
          code: `HIS-${staged.items.length + 1}`,
          name: 'Nueva partida',
          description: '',
          uom: 'unidad',
          quantity: 1,
          unitCost: 0,
          unitPrice: 0,
          lineTotal: 0,
          components: [],
        },
      ],
    });
  };

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="page-title flex items-center gap-2.5">
            <Brain className="h-7 w-7 text-sky-600" />
            Memoria Histórica (RAG)
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Extrae partidas, precios unitarios y desgloses APU de cotizaciones pasadas en Excel (.xlsx), CSV o PDF para consultarlos al instante al presupuestar.
          </p>
        </div>
        <span className={`chip ${geminiConfigured ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
          <Sparkles className="h-3 w-3" />
          {geminiConfigured
            ? 'Extractor local + Gemini PDF activo'
            : 'Extractor local activo (XLSX, CSV y PDF con texto)'}
        </span>
      </div>

      {statusMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {errorMsg}
        </div>
      )}

      {/* Zona de carga y extracción */}
      <div className="card p-6 sm:p-8">
        <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-lg font-bold text-slate-900">1. Importar cotización o presupuesto histórico</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Admite libros de Excel (`.xlsx`, incluyendo exportaciones de ARCA con desglose APU), `.csv` y `.pdf`. Los PDF se
              envían a Gemini (Google) para leerlos; Excel y CSV se leen en el servidor de ARCA.
            </p>
          </div>
          <label className="btn btn-primary cursor-pointer">
            <Upload className="h-4 w-4" />
            {extracting ? 'Extrayendo…' : 'Seleccionar XLSX / CSV / PDF'}
            <input
              type="file"
              accept=".xlsx,.csv,.tsv,.pdf"
              className="hidden"
              disabled={extracting}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {/* Vista previa editable de extracción */}
        {staged && (
          <div className="well mt-6 space-y-5 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="chip bg-sky-50 text-sky-700">{staged.extractor}</span>
                <span className="text-xs font-medium text-slate-500">{staged.filename}</span>
              </div>
              <button type="button" onClick={() => setStaged(null)} className="btn btn-ghost btn-sm">
                Descartar
              </button>
            </div>

            {staged.warnings && staged.warnings.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                {staged.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="sm:col-span-2">
                <label className="label">Título del proyecto histórico</label>
                <input
                  type="text"
                  value={staged.title}
                  onChange={(e) => setStaged({ ...staged, title: e.target.value })}
                  className="field field-sm bg-white"
                />
              </div>
              <div>
                <label className="label">Cliente</label>
                <input
                  type="text"
                  value={staged.client}
                  onChange={(e) => setStaged({ ...staged, client: e.target.value })}
                  className="field field-sm bg-white"
                />
              </div>
              <div>
                <label className="label">Sector</label>
                <select
                  value={staged.domain || 'construction'}
                  onChange={(e) => setStaged({ ...staged, domain: e.target.value as DomainType })}
                  className="field field-sm bg-white"
                >
                  {Object.entries(DOMAIN_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">Moneda</label>
                  <select
                    value={staged.currency}
                    onChange={(e) => setStaged({ ...staged, currency: e.target.value })}
                    className="field field-sm bg-white"
                  >
                    {CURRENCY_OPTIONS.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Superficie m²</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={staged.surfaceM2 ?? ''}
                    onChange={(e) =>
                      setStaged({ ...staged, surfaceM2: e.target.value === '' ? null : parseFloat(e.target.value) })
                    }
                    className="field field-sm num bg-white"
                  />
                </div>
              </div>
            </div>

            {/* Partidas extraídas */}
            <div className="overflow-hidden rounded-2xl bg-white shadow-e1">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                <span className="text-xs font-bold text-slate-700">
                  Partidas detectadas ({staged.items.length}) · Total {formatMoney(staged.grandTotal, staged.currency)}
                </span>
                <button type="button" onClick={handleAddEmptyStagedRow} className="btn btn-soft btn-sm">
                  <Plus className="h-3.5 w-3.5" />
                  Agregar fila
                </button>
              </div>
              <div className="max-h-80 overflow-x-auto overflow-y-auto">
                <table className="table-clean w-full min-w-[40rem] text-left text-xs">
                  <thead>
                    <tr>
                      <th className="pl-4">Código</th>
                      <th>Concepto / Partida</th>
                      <th>Unidad</th>
                      <th className="text-right">Cant.</th>
                      <th className="text-right">Costo Unit.</th>
                      <th className="text-right">Precio Unit.</th>
                      <th className="text-right">Importe</th>
                      <th className="pr-4"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {staged.items.map((it, idx) => (
                      <tr key={idx}>
                        <td className="py-2 pl-4">
                          <input
                            type="text"
                            value={it.code}
                            onChange={(e) => updateStagedItem(idx, { code: e.target.value })}
                            className="field-inline num w-20"
                          />
                        </td>
                        <td className="py-2">
                          <input
                            type="text"
                            value={it.name}
                            onChange={(e) => updateStagedItem(idx, { name: e.target.value })}
                            className="field-inline min-w-52 font-medium"
                          />
                          {it.components && it.components.length > 0 && (
                            <span className="ml-2 inline-flex items-center gap-1 text-[10px] font-semibold text-sky-700">
                              <Layers className="h-3 w-3" />
                              {it.components.length} insumos APU
                            </span>
                          )}
                        </td>
                        <td className="py-2">
                          <input
                            type="text"
                            value={it.uom}
                            onChange={(e) => updateStagedItem(idx, { uom: e.target.value })}
                            className="field-inline w-16"
                          />
                        </td>
                        <td className="py-2 text-right">
                          <input
                            type="number"
                            step="any"
                            value={it.quantity}
                            onChange={(e) => updateStagedItem(idx, { quantity: parseFloat(e.target.value) || 0 })}
                            className="field-inline num w-18 text-right"
                          />
                        </td>
                        <td className="py-2 text-right">
                          <input
                            type="number"
                            step="any"
                            value={it.unitCost}
                            onChange={(e) => updateStagedItem(idx, { unitCost: parseFloat(e.target.value) || 0 })}
                            className="field-inline num w-24 text-right"
                          />
                        </td>
                        <td className="py-2 text-right">
                          <input
                            type="number"
                            step="any"
                            value={it.unitPrice}
                            onChange={(e) => updateStagedItem(idx, { unitPrice: parseFloat(e.target.value) || 0 })}
                            className="field-inline num w-24 text-right font-semibold"
                          />
                        </td>
                        <td className="num py-2 pr-2 text-right font-bold">{formatMoney(it.lineTotal, staged.currency)}</td>
                        <td className="py-2 pr-4 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setStaged({
                                ...staged,
                                items: staged.items.filter((_, i) => i !== idx),
                              })
                            }
                            className="icon-btn icon-btn-danger"
                            title="Quitar fila"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              {hasPrices(staged) && (
                <p className="mr-auto text-xs text-slate-600">
                  Al guardar revisas sus insumos y eliges cuáles entran a tu catálogo.
                </p>
              )}
              <button
                type="button"
                disabled={savingDoc || staged.items.length === 0}
                onClick={() => handleSaveToMemory(false)}
                className="btn btn-soft btn-sm"
              >
                Solo guardar en Memoria RAG
              </button>
              <button
                type="button"
                disabled={savingDoc || staged.items.length === 0}
                onClick={() => handleSaveToMemory(true)}
                className="btn btn-accent btn-sm"
              >
                Guardar e importar como presupuesto
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Buscador RAG e Inteligencia de Precios */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="card p-6 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-slate-900">2. Buscador inteligente sobre tu histórico</h2>
              <p className="text-xs text-slate-500">
                Busca en {corpusSize} partidas e insumos de documentos importados, presupuestos guardados, plantillas APU y catálogo.
              </p>
            </div>
          </div>

          <div className="relative mt-4">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Busca un concepto (ej. concreto, tablaroca, piso vinílico, consultorio)…"
              className="field rounded-full bg-white pl-10"
            />
          </div>

          {stats && (
            <MemoryStats className="mt-4" stats={stats} onAddRate={(missing) => rates.ready(currency, ...missing)} />
          )}

          <div className="mt-4 space-y-2.5">
            {searching ? (
              <div className="py-8 text-center text-sm text-slate-400">Buscando en memoria…</div>
            ) : results.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-400">
                No hay coincidencias para “{query}”.
              </div>
            ) : (
              results.map((m) => {
                const badge = SOURCE_BADGE[m.sourceKind];
                return (
                  <div key={m.id} className="tile flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`chip ${badge.cls}`}>{badge.label}</span>
                        {m.code && <span className="num text-[11px] text-slate-400">{m.code}</span>}
                        <span className="truncate text-[11px] text-slate-400">· {m.sourceLabel}</span>
                      </div>
                      <div className="mt-1 font-semibold text-slate-900">{m.name}</div>
                      <div className="mt-0.5 flex flex-wrap gap-3 text-xs text-slate-500">
                        <span>UM: <strong>{m.uom}</strong></span>
                        <span>Costo: <strong className="num">{formatMoney(m.unitCost, currencyOf(m))}</strong></span>
                        {m.components.length > 0 && (
                          <span className="text-sky-700">{m.components.length} insumos APU</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 sm:justify-end">
                      <div className="text-left sm:text-right">
                        <div className="num text-base font-bold text-slate-900">
                          {formatMoney(m.unitPrice, currencyOf(m))}
                        </div>
                        <Equivalent value={m.unitPrice} from={currencyOf(m)} to={currency} fx={fx} />
                        <div className="text-[11px] text-slate-400">por {m.uom}</div>
                      </div>
                      <button
                        type="button"
                        disabled={!activeBudget}
                        onClick={() => onInsertMatchIntoBudget(m)}
                        className="btn btn-primary btn-sm"
                        title={activeBudget ? `Insertar en ${activeBudget.code}` : 'Crea o selecciona un presupuesto'}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Insertar
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Documentos indexados: en el celular van antes que el buscador, que ocupa varias pantallas */}
        <div className="card order-first p-6 xl:order-none xl:col-span-4">
          <h2 className="text-lg font-bold text-slate-900">Documentos indexados</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {docs.length} archivos guardados en memoria
            {docs.length > 0 && '. Revisa los insumos de cada uno para que entren a tu catálogo.'}
          </p>

          <div className="mt-4 space-y-3">
            {docs.map((d) => (
              <div key={d.id} className="tile p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {d.sourceType === 'xlsx' ? (
                        <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 text-sky-600" />
                      )}
                      <span className="chip bg-slate-100 text-slate-600 uppercase">{d.sourceType}</span>
                      <span className="text-[11px] text-slate-400">{d.itemCount} partidas</span>
                    </div>
                    <div className="mt-1.5 truncate font-semibold text-slate-900">{d.title}</div>
                    {d.client && <div className="truncate text-xs text-slate-500">{d.client}</div>}
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                      <span className="num font-bold text-slate-900">{formatMoney(d.grandTotal, d.currency)}</span>
                      {d.surfaceM2 && d.surfaceM2 > 0 && (
                        <span className="text-slate-500">
                          · {formatQty(d.surfaceM2)} m² ({formatMoney(d.grandTotal / d.surfaceM2, d.currency)}/m²)
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`¿Eliminar "${d.title}" de la memoria histórica?`)) return;
                      await api.deleteMemoryDoc(d.id);
                      await Promise.all([loadDocs(), runSearch(query)]);
                    }}
                    className="icon-btn icon-btn-danger"
                    title="Eliminar documento"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <button type="button" onClick={() => onReviewInputs(d)} className="btn btn-soft btn-sm mt-3 w-full">
                  <PackagePlus className="h-3.5 w-3.5 text-sky-600" />
                  Revisar insumos
                </button>
              </div>
            ))}
            {docs.length === 0 && (
              <div className="well p-6 text-center text-xs text-slate-500">
                Aún no has subido archivos históricos. Sube un Excel, CSV o PDF arriba para construir tu memoria de precios.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
