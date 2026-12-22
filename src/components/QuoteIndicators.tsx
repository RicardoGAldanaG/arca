import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Ruler, Store } from 'lucide-react';
import { formatMoney } from '../lib/pricing';
import type { Budget, ComputedBudget } from '../types/budget';

/**
 * Indicadores por m², plan de pagos, comparación con el mercado y escenarios de descuento.
 * Modelo tomado de la hoja "Cotización diseño consultorio dental (cálculos)":
 * hojas Cotización (indicadores), Referencias (mercado) y Escenarios (descuentos).
 */

interface Props {
  budget: Budget;
  computed: ComputedBudget;
  onChange: (patch: Partial<Budget>) => void;
}

const SCENARIOS = [0, 5, 10, 15, 20, 25, 30, 35, 40];
const ROUNDING_OPTIONS = [
  { value: 0, label: 'Sin redondeo' },
  { value: 1, label: 'Al peso (1)' },
  { value: 10, label: 'A decenas (10)' },
  { value: 50, label: 'A cincuentas (50)' },
  { value: 100, label: 'A centenas (100)' },
];

const isAreaUom = (uom: string) => /^\s*m\s*(2|²)\s*$/i.test(uom || '');
const pct = (v: number) => `${(Number.isFinite(v) ? v : 0).toFixed(1)}%`;

function taxSplit(net: number, rate: number, included: boolean) {
  if (included && rate > 0) {
    const base = net / (1 + rate / 100);
    return { tax: net - base, total: net };
  }
  return { tax: net * (rate / 100), total: net * (1 + rate / 100) };
}

export const QuoteIndicators: React.FC<Props> = ({ budget, computed, onChange }) => {
  const [showMarket, setShowMarket] = useState(false);
  const s = computed.summary;
  const cur = computed.currency;
  const area = Number(budget.surfaceM2 || 0);
  const advancePct = budget.advancePct ?? 0;
  const avg = Number(budget.marketAvgPerM2 || 0);
  const mMin = Number(budget.marketMinPerM2 || 0);
  const mMax = Number(budget.marketMaxPerM2 || 0);
  const pMin = Number(budget.marketProjectMin || 0);
  const pMax = Number(budget.marketProjectMax || 0);
  const hasProjectRange = pMax > 0 && pMax >= pMin;
  const inProjectRange = (v: number) => v >= pMin && v <= pMax;

  const perM2 = (v: number) => (area > 0 ? v / area : 0);
  // Parte del subtotal que depende de los m² (importes netos si hay descuento %)
  const allItems = computed.sections.flatMap((sec) => sec.items);
  const lineValue = (it: (typeof allItems)[number]) => it.computed.lineNetSubtotal ?? it.computed.lineSubtotal;
  const totalLines = allItems.reduce((acc, it) => acc + lineValue(it), 0);
  const areaShare =
    totalLines > 0
      ? (allItems.filter((it) => isAreaUom(it.uom)).reduce((acc, it) => acc + lineValue(it), 0) / totalLines) * 100
      : 0;
  const advance = s.grandTotal * (advancePct / 100);

  const numberInput = (
    label: string,
    value: number | undefined,
    field: keyof Budget,
    opts: { step?: string; suffix?: string } = {}
  ) => (
    <label className="min-w-0">
      <span className="label">{label}</span>
      <span className="relative block">
        <input
          type="number"
          min="0"
          step={opts.step ?? 'any'}
          value={value ?? ''}
          placeholder="0"
          onChange={(e) => onChange({ [field]: e.target.value === '' ? undefined : parseFloat(e.target.value) } as Partial<Budget>)}
          className={`field field-sm num bg-white ${opts.suffix ? 'pr-9' : ''}`}
        />
        {opts.suffix && (
          <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[11px] text-slate-400">
            {opts.suffix}
          </span>
        )}
      </span>
    </label>
  );

  // Si los precios ya incluyen impuestos, los subtotales también los traen.
  const beforeTax = (v: number) => (budget.taxIncluded ? v / (1 + Number(budget.taxRate || 0) / 100) : v);
  const tiles = [
    { label: 'Precio neto por m² (sin IVA)', value: perM2(beforeTax(s.netSubtotal)), hint: 'Subtotal neto entre superficie' },
    { label: 'Precio de lista por m² (sin IVA)', value: perM2(beforeTax(s.subtotalBeforeDiscount)), hint: 'Subtotal de lista entre superficie' },
    { label: `Total con ${budget.taxName || 'IVA'} por m²`, value: perM2(s.grandTotal), hint: 'Lo que paga el cliente por m²' },
  ];

  // Posición en el rango de mercado ($/m²)
  const scaleMin = Math.min(mMin || Infinity, perM2(s.netSubtotal), perM2(s.subtotalBeforeDiscount)) * 0.9;
  const scaleMax = Math.max(mMax, perM2(s.subtotalBeforeDiscount), avg) * 1.05;
  const pos = (v: number) => `${Math.min(100, Math.max(0, ((v - scaleMin) / (scaleMax - scaleMin || 1)) * 100))}%`;
  const hasMarket = area > 0 && mMax > 0;

  return (
    <div className="card p-6 sm:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-bold tracking-tight">
            <Ruler className="h-4 w-4 text-sky-600" />
            Indicadores, pagos y escenarios
          </h3>
          <p className="text-xs text-slate-500">Cotización por superficie, anticipo y simulación de descuentos.</p>
        </div>
        <div className="grid w-full grid-cols-2 gap-3 sm:flex sm:w-auto">
          <div className="sm:w-28">{numberInput('Superficie', budget.surfaceM2, 'surfaceM2', { suffix: 'm²' })}</div>
          <div className="sm:w-24">{numberInput('Anticipo', budget.advancePct, 'advancePct', { step: '5', suffix: '%' })}</div>
          <label className="col-span-2 sm:w-40">
            <span className="label">Redondeo de netos</span>
            <select
              value={budget.priceRounding ?? 0}
              onChange={(e) => onChange({ priceRounding: Number(e.target.value) })}
              disabled={budget.discountType !== 'percent'}
              title={budget.discountType !== 'percent' ? 'Aplica con descuento en porcentaje' : undefined}
              className="field field-sm bg-white"
            >
              {ROUNDING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Indicadores */}
      <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className="tile min-w-0 p-4">
            <div className="eyebrow line-clamp-2" title={t.label}>{t.label}</div>
            <div className="num mt-1.5 truncate text-lg font-bold text-slate-900 sm:text-xl">
              {area > 0 ? formatMoney(t.value, cur) : '—'}
            </div>
            <div className="mt-0.5 truncate text-xs text-slate-400">{area > 0 ? t.hint : 'Captura la superficie'}</div>
          </div>
        ))}
        <div className="tile min-w-0 p-4">
          <div className="eyebrow">Parte que depende de los m²</div>
          <div className="num mt-1.5 text-lg font-bold text-sky-700 sm:text-xl">{pct(areaShare)}</div>
          <div className="mt-0.5 truncate text-xs text-slate-400">Partidas cobradas por m²</div>
        </div>
        <div className="panel-dark col-span-2 min-w-0 p-4 lg:col-span-1">
          <div className="text-xs font-medium text-sky-300">Plan de pagos</div>
          <div className="mt-2 flex items-baseline justify-between gap-2 text-sm">
            <span className="text-slate-300">Anticipo {advancePct}%</span>
            <span className="num font-bold">{formatMoney(advance, cur)}</span>
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2 text-sm">
            <span className="text-slate-300">Pago final {Math.max(0, 100 - advancePct)}%</span>
            <span className="num font-bold">{formatMoney(s.grandTotal - advance, cur)}</span>
          </div>
        </div>
      </div>

      {/* Mercado */}
      <div className="mt-6">
        <button
          type="button"
          onClick={() => setShowMarket((v) => !v)}
          aria-expanded={showMarket}
          className="btn btn-ghost btn-sm -ml-3 h-auto min-h-9 flex-wrap py-1.5 whitespace-normal"
        >
          {showMarket ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <Store className="h-3.5 w-3.5" />
          Referencias de mercado
          {hasMarket && avg > 0 && (
            <span className="chip ml-1 bg-sky-50 text-sky-700">
              Neto al {pct((perM2(s.netSubtotal) / avg) * 100)} del promedio
            </span>
          )}
        </button>

        {showMarket && (
          <div className="well mt-3 space-y-5 p-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {numberInput('Mínimo $/m²', budget.marketMinPerM2, 'marketMinPerM2')}
              {numberInput('Promedio $/m²', budget.marketAvgPerM2, 'marketAvgPerM2')}
              {numberInput('Máximo $/m²', budget.marketMaxPerM2, 'marketMaxPerM2')}
              {numberInput('Proyecto mínimo $', budget.marketProjectMin, 'marketProjectMin')}
              {numberInput('Proyecto máximo $', budget.marketProjectMax, 'marketProjectMax')}
            </div>
            <label className="block">
              <span className="label">Fuente</span>
              <input
                type="text"
                value={budget.marketSource || ''}
                onChange={(e) => onChange({ marketSource: e.target.value })}
                placeholder="Ej. marketplaces consultados y fecha. Referencia no oficial."
                className="field field-sm bg-white"
              />
            </label>

            {hasMarket ? (
              <div className="tile p-5">
                <div className="relative h-14">
                  {/* Riel */}
                  <div className="absolute top-6 right-0 left-0 h-2 rounded-full bg-slate-100 shadow-[inset_0_1px_2px_rgb(15_23_42/0.12)]" />
                  {mMin > 0 && (
                    <div
                      className="absolute top-6 h-2 rounded-full bg-gradient-to-r from-sky-200 to-sky-400"
                      style={{ left: pos(mMin), width: `calc(${pos(mMax)} - ${pos(mMin)})` }}
                      title="Rango de mercado"
                    />
                  )}
                  {avg > 0 && (
                    <div className="absolute top-4 h-6 w-0.5 -translate-x-1/2 rounded bg-sky-700" style={{ left: pos(avg) }}>
                      <span className="absolute -top-4 left-1/2 -translate-x-1/2 text-[10px] whitespace-nowrap text-sky-700">
                        Promedio {formatMoney(avg, cur, 0)}
                      </span>
                    </div>
                  )}
                  {[
                    { v: perM2(s.netSubtotal), label: 'Neto', cls: 'bg-emerald-500' },
                    { v: perM2(s.subtotalBeforeDiscount), label: 'Lista', cls: 'bg-slate-900' },
                  ].map((m) => (
                    <div key={m.label} className="absolute top-[18px] -translate-x-1/2" style={{ left: pos(m.v) }}>
                      <span className={`block h-4 w-4 rounded-full border-2 border-white ${m.cls} shadow-e1`} />
                      <span className="absolute top-5 left-1/2 -translate-x-1/2 text-[10px] font-semibold whitespace-nowrap text-slate-700">
                        {m.label} {formatMoney(m.v, cur, 0)}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  {[
                    ['Neto vs. promedio', avg > 0 ? pct((perM2(s.netSubtotal) / avg) * 100) : '—'],
                    ['Lista vs. promedio', avg > 0 ? pct((perM2(s.subtotalBeforeDiscount) / avg) * 100) : '—'],
                    ['Neto vs. piso del rango', mMin > 0 ? pct((perM2(s.netSubtotal) / mMin) * 100) : '—'],
                    [
                      'Neto en rango de proyecto',
                      hasProjectRange ? (inProjectRange(s.netSubtotal) ? 'Sí' : `No (${formatMoney(s.netSubtotal - pMin, cur)} vs. mínimo)`) : '—',
                    ],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <div className="text-slate-500">{k}</div>
                      <div className="num mt-0.5 font-semibold text-slate-900">{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Captura la superficie y el rango de mercado para ver la comparación.</p>
            )}
          </div>
        )}
      </div>

      {/* Escenarios de descuento */}
      <div className="mt-6">
        <div className="flex items-baseline justify-between gap-3">
          <h4 className="text-sm font-semibold text-slate-900">Escenarios de descuento</h4>
          <span className="text-xs text-slate-400">Sobre el subtotal de lista, sin redondeo. Haz clic para aplicar.</span>
        </div>
        <div className="relative mt-3 overflow-x-auto rounded-2xl shadow-[inset_0_0_0_1px_rgb(15_23_42/0.06)]">
          <table className="table-clean w-full text-left text-[13px]">
            <thead>
              <tr>
                <th className="pl-4">Descuento</th>
                <th className="text-right">Subtotal neto</th>
                <th className="hidden text-right sm:table-cell">{budget.taxName || 'IVA'}</th>
                <th className="text-right">Total</th>
                <th className="text-right">Neto por m²</th>
                <th className="hidden text-right sm:table-cell">% del promedio</th>
                <th className="pr-4 text-right">Rango de proyecto</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {SCENARIOS.map((d) => {
                const net = s.subtotalBeforeDiscount * (1 - d / 100);
                const { tax, total } = taxSplit(net, budget.taxRate, budget.taxIncluded);
                const active =
                  (d === 0 && budget.discountType === 'none') ||
                  (budget.discountType === 'percent' && Number(budget.discountValue) === d);
                return (
                  <tr
                    key={d}
                    onClick={() =>
                      onChange(d === 0 ? { discountType: 'none', discountValue: 0 } : { discountType: 'percent', discountValue: d })
                    }
                    className={`cursor-pointer ${active ? 'bg-sky-50/70' : ''}`}
                  >
                    <td className="py-2.5 pl-4">
                      <span className={`chip num ${active ? 'bg-sky-500 text-white' : 'bg-slate-100 text-slate-700'}`}>{d}%</span>
                    </td>
                    <td className="num px-3 text-right font-semibold">{formatMoney(net, cur)}</td>
                    <td className="num hidden px-3 text-right text-slate-500 sm:table-cell">{formatMoney(tax, cur)}</td>
                    <td className="num px-3 text-right font-bold">{formatMoney(total, cur)}</td>
                    <td className="num px-3 text-right">{area > 0 ? formatMoney(net / area, cur) : '—'}</td>
                    <td className="num hidden px-3 text-right sm:table-cell">{area > 0 && avg > 0 ? pct((net / area / avg) * 100) : '—'}</td>
                    <td className="pr-4 text-right">
                      {hasProjectRange ? (
                        <span className={`chip ${inProjectRange(net) ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                          {inProjectRange(net) ? 'Dentro' : 'Fuera'}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
