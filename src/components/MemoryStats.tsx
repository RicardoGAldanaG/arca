import { formatMoney } from '../lib/pricing';
import type { MemoryPriceStats } from '../types/budget';

interface MemoryStatsProps {
  stats: MemoryPriceStats;
  className?: string;
  /** Pide los tipos de cambio que faltan para contar todos los precios. */
  onAddRate: (missing: string[]) => void;
}

/** Rango de precios de lo que se encontró: de una sola unidad y en una sola moneda. */
export function MemoryStats({ stats, className = '', onAddRate }: MemoryStatsProps) {
  const { count, uom, currency, withoutRate } = stats;
  // Un solo precio no hace un rango: ya se lee en el resultado.
  if (count < 2 && !withoutRate.length) return null;
  const tiles: [string, number][] = [
    ['Mínimo', stats.min],
    ['Promedio', stats.avg],
    ['Mediana', stats.median],
    ['Máximo', stats.max],
  ];
  return (
    <section aria-label="Rango de precios" className={`space-y-2 ${className}`}>
      {count > 1 && (
        <>
          <p className="px-1 text-xs text-slate-600">
            {count} precios por {uom}, en {currency}
          </p>
          <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {tiles.map(([label, value]) => (
              <div key={label} className="tile min-w-0 p-3">
                <dt className="eyebrow">{label}</dt>
                <dd className="num mt-0.5 text-base font-bold break-words text-slate-900">{formatMoney(value, currency)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {withoutRate.length > 0 && (
        <p className="px-1 text-xs text-amber-700">
          No cuento los precios en {withoutRate.join(' y ')}: falta su tipo de cambio.{' '}
          <button
            type="button"
            onClick={() => onAddRate(withoutRate)}
            className="cursor-pointer font-semibold underline underline-offset-2"
          >
            Ponerlo
          </button>
        </p>
      )}
    </section>
  );
}
