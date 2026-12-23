import React, { useEffect, useState } from 'react';
import { ArrowRight, Brain, Layers, Search, Sparkles, X } from 'lucide-react';
import { MemoryStats } from './MemoryStats';
import { Equivalent } from './RatePrompt';
import { api } from '../lib/api';
import { currencyOf } from '../lib/currency';
import { formatMoney } from '../lib/pricing';
import type { Rates } from '../lib/useRates';
import type { MemoryMatch, MemoryPriceStats } from '../types/budget';

interface RagAssistModalProps {
  initialQuery?: string;
  targetUom?: string;
  /** Moneda del presupuesto donde se va a usar. */
  currency: string;
  rates: Rates;
  title?: string;
  onApplyPrice?: (match: MemoryMatch) => void;
  onInsertItem?: (match: MemoryMatch) => void;
  onClose: () => void;
}

const SOURCE_LABELS: Record<MemoryMatch['sourceKind'], { label: string; cls: string }> = {
  historical: { label: 'Archivo histórico', cls: 'bg-violet-50 text-violet-700' },
  budget: { label: 'Presupuesto guardado', cls: 'bg-sky-50 text-sky-700' },
  template: { label: 'Plantilla APU', cls: 'bg-emerald-50 text-emerald-700' },
  catalog: { label: 'Catálogo', cls: 'bg-amber-50 text-amber-700' },
};

export const RagAssistModal: React.FC<RagAssistModalProps> = ({
  initialQuery = '',
  targetUom = '',
  currency,
  rates,
  title = 'Consultar memoria histórica (RAG)',
  onApplyPrice,
  onInsertItem,
  onClose,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<MemoryMatch[]>([]);
  const [stats, setStats] = useState<MemoryPriceStats | null>(null);
  const [corpusSize, setCorpusSize] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      try {
        const res = await api.searchMemory(query, targetUom, 16, currency);
        if (!cancelled) {
          setResults(res.results);
          setStats(res.priceStats);
          setCorpusSize(res.corpusSize);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    const timer = setTimeout(run, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Con otro tipo de cambio el rango de precios es otro.
  }, [query, targetUom, currency, rates.fx]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 backdrop-blur-sm sm:items-center sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl bg-slate-100 shadow-2xl sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3 bg-white px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-sky-600">
              <Brain className="h-3.5 w-3.5" />
              Memoria RAG ({corpusSize} registros indexados)
            </div>
            <h3 className="truncate text-lg font-bold text-slate-900">{title}</h3>
          </div>
          <button type="button" onClick={onClose} className="icon-btn" aria-label="Cerrar asistente RAG">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Ej. losa concreto, tablaroca, piso vinílico, consultorio..."
              className="field rounded-full bg-white pl-10"
            />
          </div>

          {stats && <MemoryStats stats={stats} onAddRate={(missing) => rates.ready(currency, ...missing)} />}

          {loading ? (
            <div className="card p-8 text-center text-sm text-slate-500">Buscando coincidencias…</div>
          ) : results.length === 0 ? (
            <div className="card p-8 text-center text-sm text-slate-500">
              No se encontraron referencias históricas para “{query}”. Sube PDFs o Excels en la pestaña Memoria para ampliar el historial.
            </div>
          ) : (
            <div className="space-y-2.5">
              {results.map((m) => {
                const badge = SOURCE_LABELS[m.sourceKind];
                return (
                  <div key={m.id} className="card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`chip ${badge.cls}`}>{badge.label}</span>
                          {m.code && <span className="num text-[11px] text-slate-400">{m.code}</span>}
                          <span className="text-[11px] text-slate-400">· {m.sourceLabel}</span>
                        </div>
                        <div className="mt-1 font-semibold text-slate-900">{m.name}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                          <span>Unidad: <strong className="text-slate-700">{m.uom}</strong></span>
                          <span>Costo ref.: <strong className="num text-slate-700">{formatMoney(m.unitCost, currencyOf(m))}</strong></span>
                          {m.components.length > 0 && (
                            <span className="inline-flex items-center gap-1 text-sky-700">
                              <Layers className="h-3 w-3" />
                              {m.components.length} insumos APU
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="eyebrow">Precio histórico</div>
                        <div className="num text-lg font-bold text-slate-900">
                          {formatMoney(m.unitPrice, currencyOf(m))}
                        </div>
                        <Equivalent value={m.unitPrice} from={currencyOf(m)} to={currency} fx={rates.fx} />
                        <div className="text-[11px] text-slate-400">por {m.uom}</div>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
                      {onApplyPrice && (
                        <button
                          type="button"
                          onClick={() => onApplyPrice(m)}
                          className="btn btn-soft btn-sm"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                          Aplicar costo / APU
                        </button>
                      )}
                      {onInsertItem && (
                        <button
                          type="button"
                          onClick={() => onInsertItem(m)}
                          className="btn btn-primary btn-sm"
                        >
                          Insertar partida
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
