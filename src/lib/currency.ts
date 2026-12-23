/**
 * Conversión entre monedas con los tipos de cambio que captura el equipo. Nunca se supone 1 a 1: si falta uno, estas
 * funciones devuelven null y useRates.ts lo pide.
 */
import { formatDay } from './dates.ts';
import { ROUNDING_OPTIONS, formatMoney, roundMoney } from './pricing.ts';
import type { Budget } from '../types/budget';
import type { FxRates } from '../types/revisions';

export const NO_RATES: FxRates = { base: 'MXN', rates: {} };

/** Días a partir de los que un tipo de cambio se marca como viejo. */
const OLD_RATE_DAYS = 30;

export const isOldRate = (updatedAt: string, now = Date.now()) => now - new Date(updatedAt).getTime() > OLD_RATE_DAYS * 86_400_000;

/** Lo guardado antes de que se anotara la moneda está en dólares: así lo mostraba la pantalla. */
export const currencyOf = (record: { currency?: string }) => (record.currency || 'USD').toUpperCase();

/** Cuántos pesos vale una unidad; undefined si nadie ha puesto su tipo de cambio. */
const inPesos = (code: string, fx: FxRates): number | undefined => (code === fx.base ? 1 : fx.rates[code]?.rate);

/** Las monedas que hay que preguntar para convertir entre todas estas. */
export function missingRates(codes: string[], fx: FxRates): string[] {
  const distinct = [...new Set(codes)];
  return distinct.length < 2 ? [] : distinct.filter((code) => !inPesos(code, fx));
}

export function convert(value: number, from: string, to: string, fx: FxRates): number | null {
  if (from === to) return value;
  const source = inPesos(from, fx);
  const target = inPesos(to, fx);
  return source && target ? (value * source) / target : null;
}

/**
 * Costo listo para guardarse en un presupuesto: a centavos, o con 4 decimales si es menor que 10, para que un tornillo
 * de $0.85 no quede en USD 0.05. Idéntico a convert_cost() de server/pricing.py.
 */
export function convertCost(value: number, from: string, to: string, fx: FxRates): number | null {
  const converted = convert(value, from, to, fx);
  if (converted === null || from === to) return converted;
  return roundMoney(converted, converted >= 10 ? 2 : 4);
}

/** Como convertCost, para cuando ya se comprobó que están los tipos de cambio. */
export function convertKnownCost(value: number, from: string, to: string, fx: FxRates): number {
  const converted = convertCost(value, from, to, fx);
  if (converted === null) throw new Error(`Falta un tipo de cambio para pasar de ${from} a ${to}.`);
  return converted;
}

/** «1 USD = $18.50 y 1 EUR = $20.10», con la fecha de los que ya son viejos. */
export function describeRates(codes: string[], fx: FxRates, now = Date.now()): string {
  return [...new Set(codes)]
    .filter((code) => fx.rates[code])
    .map((code) => {
      const { rate, updatedAt } = fx.rates[code];
      const amount = formatMoney(rate, fx.base, roundMoney(rate, 2) === rate ? 2 : 4);
      return `1 ${code} = ${amount}${isOldRate(updatedAt, now) ? ` (del ${formatDay(updatedAt)})` : ''}`;
    })
    .join(' y ');
}

/** Lo que se le dice a la persona después de convertir. Vacío si no hizo falta. */
export function describeConversion(from: string, to: string, fx: FxRates, now = Date.now()): string {
  return from === to ? '' : `Convertido de ${from} a ${to}: ${describeRates([from, to], fx, now)}.`;
}

const MARKET_FIELDS = ['marketMinPerM2', 'marketAvgPerM2', 'marketMaxPerM2', 'marketProjectMin', 'marketProjectMax'] as const;

/** Si no hay ningún importe, cambiar la moneda no cambia nada más. */
export function hasPrices(budget: Budget): boolean {
  return (
    (budget.discountType === 'fixed' && budget.discountValue > 0) ||
    MARKET_FIELDS.some((field) => budget[field]) ||
    budget.sections.some((sec) =>
      sec.items.some((item) => Boolean(item.simpleUnitCost) || (item.components || []).some((c) => c.unitCost))
    )
  );
}

/** El presupuesto en otra moneda, con todos sus importes convertidos. */
export function convertBudget(budget: Budget, currency: string, fx: FxRates): Budget {
  const from = currencyOf(budget);
  const cost = (value: number) => convertKnownCost(value, from, currency, fx);
  const next: Budget = {
    ...budget,
    currency,
    discountValue: budget.discountType === 'fixed' ? cost(budget.discountValue) : budget.discountValue,
    sections: budget.sections.map((sec) => ({
      ...sec,
      items: sec.items.map((item) => ({
        ...item,
        simpleUnitCost: item.simpleUnitCost && cost(item.simpleUnitCost),
        components: (item.components || []).map((c) => ({ ...c, unitCost: cost(c.unitCost) })),
      })),
    })),
  };
  for (const field of MARKET_FIELDS) {
    const value = budget[field];
    if (value) next[field] = cost(value);
  }
  // Redondear a 50 pesos no es redondear a 50 dólares: queda el redondeo más parecido que no sea más tosco.
  const rounding = budget.priceRounding ?? 0;
  if (rounding > 0) {
    const limit = Math.min(rounding, cost(rounding));
    next.priceRounding = Math.max(...ROUNDING_OPTIONS.map((o) => o.value).filter((value) => value <= limit));
  }
  return next;
}
