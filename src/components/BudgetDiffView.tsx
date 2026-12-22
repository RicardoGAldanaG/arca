import { ArrowRight } from 'lucide-react';
import type { BudgetDiff, FieldChange, ItemChange } from '../lib/compare';
import { formatMoney, formatQty } from '../lib/pricing';

interface BudgetDiffViewProps {
  diff: BudgetDiff;
  beforeLabel: string;
  afterLabel: string;
}

const KIND: Record<ItemChange['kind'], { label: string; look: string }> = {
  added: { label: 'Agregada', look: 'bg-emerald-50 text-emerald-700' },
  removed: { label: 'Eliminada', look: 'bg-rose-50 text-rose-700' },
  changed: { label: 'Cambió', look: 'bg-sky-50 text-sky-700' },
};

const signed = (value: number, text: string) => (value > 0 ? `+${text}` : text);

function Change({ before, after }: { before: string; after: string }) {
  return (
    <span className="min-w-0 break-words">
      <span className="text-slate-500 line-through decoration-slate-400/60">{before || 'Nada'}</span>
      <ArrowRight className="mx-1.5 inline h-3 w-3 text-slate-400" aria-label="cambió a" />
      <span className="font-semibold text-slate-900">{after || 'Nada'}</span>
    </span>
  );
}

function Fields({ fields }: { fields: FieldChange[] }) {
  return (
    <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
      {fields.map((f, i) => (
        <div key={`${f.label}-${i}`} className="contents">
          <dt className="text-slate-500">{f.label}</dt>
          <dd className="num mb-1.5 min-w-0 sm:mb-0">
            <Change before={f.before} after={f.after} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Qué cambió entre dos versiones de un presupuesto: totales, datos generales y partidas. */
export function BudgetDiffView({ diff, beforeLabel, afterLabel }: BudgetDiffViewProps) {
  if (diff.same) {
    return <p className="well px-4 py-3 text-sm text-slate-600">Las dos versiones son iguales.</p>;
  }
  const sameCurrency = diff.currency.before === diff.currency.after;
  const cur = diff.currency.after;
  const totals = [
    { label: 'Total con impuestos', ...diff.total, format: formatMoney },
    { label: 'Costo total', ...diff.cost, format: formatMoney },
    { label: 'Margen', ...diff.margin, format: (v: number) => `${formatQty(v, 2)}%` },
  ];

  return (
    <div className="space-y-3">
      <div className="card overflow-x-auto p-4 sm:p-5">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-slate-500">
              <th className="pb-2 font-medium">
                <span className="sr-only">Dato</span>
              </th>
              <th className="px-3 pb-2 text-right font-medium">{beforeLabel}</th>
              <th className="px-3 pb-2 text-right font-medium">{afterLabel}</th>
              <th className="hidden pb-2 pl-3 text-right font-medium sm:table-cell">Diferencia</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {totals.map(({ label, before, after, format }) => {
              const delta = after - before;
              const isMargin = label === 'Margen';
              return (
                <tr key={label}>
                  <th className="py-2 pr-2 text-xs font-medium text-slate-600">{label}</th>
                  <td className="num px-3 py-2 text-right whitespace-nowrap text-slate-600">{format(before, diff.currency.before)}</td>
                  <td className="num px-3 py-2 text-right font-bold whitespace-nowrap text-slate-900">{format(after, cur)}</td>
                  <td className="num hidden py-2 pl-3 text-right whitespace-nowrap text-slate-600 sm:table-cell">
                    {isMargin
                      ? signed(delta, `${formatQty(delta, 2)} puntos`)
                      : sameCurrency
                      ? `${signed(delta, formatMoney(delta, cur))}${before ? ` (${signed(delta, formatQty((delta / before) * 100, 1))}%)` : ''}`
                      : 'Otra moneda'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {diff.settings.length > 0 && (
        <div className="card p-4 sm:p-5">
          <h4 className="mb-3 text-sm font-semibold text-slate-900">Datos generales</h4>
          <Fields fields={diff.settings} />
        </div>
      )}

      {diff.items.length > 0 && (
        <div className="card p-4 sm:p-5">
          <h4 className="mb-1 text-sm font-semibold text-slate-900">
            {diff.items.length === 1 ? '1 partida' : `${diff.items.length} partidas`}
          </h4>
          <ul className="divide-y divide-slate-100">
            {diff.items.map((item) => (
              <li key={`${item.kind}-${item.id}`} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                  <div className="min-w-0 flex-1 basis-56">
                    <span className={`chip mr-2 align-middle ${KIND[item.kind].look}`}>{KIND[item.kind].label}</span>
                    <span className="align-middle text-sm font-semibold text-slate-900">{item.name || 'Sin nombre'}</span>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {[item.code, item.section].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div className="num text-sm whitespace-nowrap">
                    {item.kind === 'added' && <strong>{formatMoney(item.after, cur)}</strong>}
                    {item.kind === 'removed' && <strong>{formatMoney(item.before, diff.currency.before)}</strong>}
                    {item.kind === 'changed' && Math.abs(item.after - item.before) >= 0.005 && (
                      <Change before={formatMoney(item.before, diff.currency.before)} after={formatMoney(item.after, cur)} />
                    )}
                  </div>
                </div>
                {item.fields.length > 0 && (
                  <div className="mt-2.5">
                    <Fields fields={item.fields} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {diff.repriced.length > 0 && (
        <details className="card p-4 sm:p-5">
          <summary className="cursor-pointer text-sm font-semibold text-slate-900">
            {diff.repriced.length === 1 ? '1 partida cambió' : `${diff.repriced.length} partidas cambiaron`} solo de precio
            <span className="ml-1.5 font-normal text-slate-500">por las tasas o el descuento</span>
          </summary>
          <ul className="mt-2 divide-y divide-slate-100 text-xs">
            {diff.repriced.map((item) => (
              <li key={item.id} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
                <span className="min-w-0 flex-1 basis-48 text-slate-700">{item.name || 'Sin nombre'}</span>
                <span className="num whitespace-nowrap">
                  <Change before={formatMoney(item.before, diff.currency.before)} after={formatMoney(item.after, cur)} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
