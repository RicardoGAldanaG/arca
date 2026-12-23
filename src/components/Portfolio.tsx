import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Notice } from './Modal';
import { PREVIEW_MODE } from '../lib/api';
import { isOldRate } from '../lib/currency';
import { formatDay, localDay } from '../lib/dates';
import { summarizePortfolio } from '../lib/portfolio';
import { CURRENCY_OPTIONS, STATUS_META, computeBudget, formatMoney, formatQty } from '../lib/pricing';
import type { Rates } from '../lib/useRates';
import type { Budget, BudgetStatus } from '../types/budget';

const REPORT_KEY = 'arca_cartera_moneda';

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface PortfolioProps {
  /** Los del equipo, sin los de ejemplo. */
  budgets: Budget[];
  rates: Rates;
  /** Cuántos presupuestos de ejemplo hay. */
  samples: number;
  onRemoveSamples: () => void;
  onOpen: (budgetId: string) => void;
}

/** Todos los presupuestos en una sola moneda: cuánto hay enviado, aprobado y con qué margen. */
export function Portfolio({ budgets, rates, samples, onRemoveSamples, onOpen }: PortfolioProps) {
  const { fx, loading, error, refresh } = rates;
  const [status, setStatus] = useState<BudgetStatus | 'all'>('all');
  const [chosen, setChosen] = useState(() => {
    try {
      return localStorage.getItem(REPORT_KEY) || fx.base;
    } catch {
      return fx.base;
    }
  });

  // Alguien del equipo pudo cambiarlos desde que se abrió la app.
  useEffect(() => {
    refresh();
  }, [refresh]);

  const currencies = [fx.base, ...Object.keys(fx.rates).sort()];
  const report = currencies.includes(chosen) ? chosen : fx.base;
  const computed = useMemo(() => budgets.map(computeBudget), [budgets]);
  const data = useMemo(() => summarizePortfolio(computed, report, fx, localDay()), [computed, report, fx]);

  const chooseReport = (code: string) => {
    setChosen(code);
    try {
      localStorage.setItem(REPORT_KEY, code);
    } catch {
      /* localStorage no disponible */
    }
  };

  if (loading) return <div className="card p-16 text-center text-sm text-slate-500">Cargando cartera…</div>;

  const money = (value: number) => formatMoney(value, report);
  /** Sin centavos, para las cifras grandes. */
  const rounded = (value: number) => formatMoney(value, report, 0);
  const excluded = data.missing.reduce((n, m) => n + m.count, 0);
  const rows = data.rows.filter((row) => status === 'all' || row.budget.status === status);
  const tiles = [
    {
      label: 'Cartera activa',
      value: rounded(data.active.total),
      hint: `${plural(data.active.count, 'presupuesto', 'presupuestos')}, sin los rechazados`,
    },
    {
      label: 'Por responder',
      value: rounded(data.sent.total),
      hint: `${plural(data.sent.count, 'enviada', 'enviadas')}${data.sent.expired ? ` · ${plural(data.sent.expired, 'ya venció', 'ya vencieron')}` : ''}`,
    },
    { label: 'Aprobado', value: rounded(data.approved.total), hint: plural(data.approved.count, 'aprobada', 'aprobadas') },
    {
      label: 'Margen de la activa',
      value: data.marginPct === null ? '—' : `${formatQty(data.marginPct, 1)}%`,
      hint: `Utilidad de ${rounded(data.profit)}`,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <h1 className="page-title">Cartera</h1>
          <p className="mt-1 text-sm text-slate-500">Todos los presupuestos en una sola moneda, con impuestos incluidos.</p>
        </div>
        {currencies.length > 1 && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            Ver en
            <select value={report} onChange={(e) => chooseReport(e.target.value)} className="field w-auto rounded-full bg-white">
              {currencies.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {samples > 0 && (
        <Notice tone="info">
          {samples === 1 ? 'Hay un presupuesto de ejemplo que no cuenta aquí.' : `Hay ${samples} presupuestos de ejemplo que no cuentan aquí.`}{' '}
          {!PREVIEW_MODE && (
            <button type="button" onClick={onRemoveSamples} className="cursor-pointer font-semibold underline underline-offset-2">
              {samples === 1 ? 'Quitarlo' : 'Quitarlos'}
            </button>
          )}
        </Notice>
      )}
      {excluded > 0 && (
        <Notice tone="info">
          {excluded === 1 ? 'Un presupuesto no está sumado' : `${excluded} presupuestos no están sumados`}: falta el tipo de
          cambio de {data.missing.map((m) => m.currency).join(', ')}.{' '}
          {!PREVIEW_MODE && (
            <button
              type="button"
              onClick={() => document.getElementById(`tipo-${data.missing[0].currency}`)?.focus()}
              className="cursor-pointer font-semibold underline underline-offset-2"
            >
              Ponerlo
            </button>
          )}
        </Notice>
      )}

      <dl className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className="card min-w-0 p-4 sm:p-5">
            <dt className="eyebrow">{tile.label}</dt>
            <dd className="mt-1.5 text-lg font-bold tracking-tight break-words text-slate-900 sm:text-2xl">{tile.value}</dd>
            <dd className="mt-1 text-xs text-slate-500">{tile.hint}</dd>
          </div>
        ))}
      </dl>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:px-6">
            <h2 className="text-lg font-bold tracking-tight text-slate-900">Presupuestos</h2>
            <div className="max-w-full overflow-x-auto">
              <div className="segmented">
                {(['all', 'draft', 'sent', 'approved', 'rejected'] as const).map((key) => {
                  const count = key === 'all' ? budgets.length : budgets.filter((b) => b.status === key).length;
                  return (
                    <button key={key} type="button" onClick={() => setStatus(key)} aria-pressed={status === key}>
                      {key === 'all' ? 'Todos' : STATUS_META[key].short}
                      <span className="num text-slate-400">{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {rows.length === 0 ? (
            <p className="px-6 pb-10 text-center text-sm text-slate-500">No hay presupuestos con ese estado.</p>
          ) : (
            <table className="table-clean w-full text-left text-sm">
              <thead>
                <tr>
                  <th className="pl-5 sm:pl-6">Proyecto</th>
                  <th className="hidden sm:table-cell">Estado</th>
                  <th className="hidden lg:table-cell">Válida hasta</th>
                  <th className="hidden text-right sm:table-cell">Margen</th>
                  <th className="pr-5 text-right sm:pr-6">Total en {report}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map(({ budget: b, total }) => {
                  const expired = b.status === 'sent' && b.validUntil < localDay();
                  const chip = <span className={`chip ${STATUS_META[b.status].badge}`}>{STATUS_META[b.status].short}</span>;
                  return (
                    <tr key={b.id} onClick={() => onOpen(b.id)} className="cursor-pointer align-top">
                      <td className="py-3.5 pr-3 pl-5 sm:pl-6">
                        <button type="button" className="cursor-pointer text-left leading-snug font-semibold text-slate-900 hover:underline">
                          {b.title || 'Sin título'}
                        </button>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {b.code} · {b.clientCompany || b.clientName || 'Sin cliente'}
                        </div>
                        <div className="mt-2 sm:hidden">{chip}</div>
                      </td>
                      <td className="hidden px-3 py-3.5 sm:table-cell">{chip}</td>
                      <td className={`hidden px-3 py-3.5 whitespace-nowrap lg:table-cell ${expired ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                        {expired ? `Venció el ${formatDay(b.validUntil)}` : formatDay(b.validUntil)}
                      </td>
                      <td className={`num hidden px-3 py-3.5 text-right sm:table-cell ${b.summary.netProfit < 0 ? 'font-semibold text-rose-700' : 'text-slate-600'}`}>
                        {formatQty(b.summary.grossMarginPct, 1)}%
                      </td>
                      <td className="num py-3.5 pr-5 pl-3 text-right whitespace-nowrap sm:pr-6">
                        <div className={total === null ? 'text-xs text-amber-700' : 'font-semibold text-slate-900'}>
                          {total === null ? 'Falta tipo de cambio' : money(total)}
                        </div>
                        {b.currency !== report && (
                          <div className="mt-0.5 text-xs text-slate-500">
                            {b.currency} {formatQty(b.summary.grandTotal, 2)}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-1">
          {data.costs.length > 0 && (
            <section className="card p-5 sm:p-6">
              <h2 className="text-lg font-bold tracking-tight text-slate-900">Costo directo</h2>
              <p className="mt-0.5 text-xs text-slate-500">En qué se va el costo de la cartera activa</p>
              <ul className="mt-5 space-y-4">
                {data.costs.map((cost) => (
                  <li key={cost.label}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="text-slate-700">{cost.label}</span>
                      <span className="num font-semibold text-slate-900">{formatQty(cost.pct, 1)}%</span>
                    </div>
                    <div className="mt-1.5 h-2 rounded-r bg-sky-500" style={{ width: `${Math.max(cost.pct, 0.5)}%` }} />
                    <div className="num mt-1 text-xs text-slate-500">{rounded(cost.value)}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <RatesCard rates={rates} inUse={[...new Set(budgets.map((b) => b.currency))]} />
        </div>
      </div>
    </div>
  );
}

interface RatesCardProps {
  rates: Rates;
  /** Monedas de los presupuestos. */
  inUse: string[];
}

/** Tipos de cambio que captura el equipo, con su fecha. ARCA no los busca ni supone ninguno. */
function RatesCard({ rates, inUse }: RatesCardProps) {
  const { fx } = rates;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const codes = [...new Set([...inUse, ...Object.keys(fx.rates), ...Object.keys(draft)])].filter((c) => c !== fx.base).sort();
  const others = CURRENCY_OPTIONS.map((c) => c.code).filter((c) => c !== fx.base && !codes.includes(c));
  const saved = (code: string) => (fx.rates[code] ? String(fx.rates[code].rate) : '');
  const changed = Object.entries(draft).filter(([code, value]) => value.trim() !== saved(code));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await rates.save(Object.fromEntries(changed.map(([code, value]) => [code, value.trim() ? Number(value) : null])));
      setDraft({});
    } catch (err) {
      setError(messageOf(err, 'No se pudieron guardar.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="card p-5 sm:p-6">
      <h2 className="text-lg font-bold tracking-tight text-slate-900">Tipos de cambio</h2>
      <p className="mt-0.5 text-xs text-slate-500">
        Cuántos pesos ({fx.base}) vale una unidad. Los pones tú: ARCA no los busca. También
        convierten los precios que agregas en otra moneda.
      </p>

      {codes.length > 0 && (
        <ul className="mt-5 space-y-4">
          {codes.map((code) => {
            const rate = fx.rates[code];
            const old = Boolean(rate) && isOldRate(rate.updatedAt);
            return (
              <li key={code}>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <span className="w-16 shrink-0 font-semibold text-slate-900">1 {code} =</span>
                  <input
                    id={`tipo-${code}`}
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    disabled={PREVIEW_MODE || busy}
                    value={draft[code] ?? saved(code)}
                    onChange={(e) => setDraft((d) => ({ ...d, [code]: e.target.value }))}
                    className="field num min-w-0 flex-1 text-right"
                  />
                  {fx.base}
                </label>
                <p className={`mt-1 text-xs ${rate && !old ? 'text-slate-500' : 'text-amber-700'}`}>
                  {rate
                    ? [`${old ? 'Viejo: ' : ''}${formatDay(rate.updatedAt)}`, rate.updatedBy].filter(Boolean).join(' · ')
                    : 'Falta: sus presupuestos no se suman'}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <div className="mt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      {!PREVIEW_MODE && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {changed.length > 0 && (
            <button type="submit" disabled={busy} className="btn btn-accent btn-sm">
              {busy ? 'Guardando…' : 'Guardar'}
            </button>
          )}
          {others.length > 0 && (
            <select
              value=""
              onChange={(e) => setDraft((d) => ({ ...d, [e.target.value]: '' }))}
              aria-label="Agregar otra moneda"
              className="field field-sm w-auto"
            >
              <option value="" disabled>
                Agregar moneda…
              </option>
              {others.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          )}
        </div>
      )}
    </form>
  );
}
