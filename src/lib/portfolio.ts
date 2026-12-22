import type { ComputedBudget } from '../types/budget';
import type { FxRates } from '../types/revisions';

export interface PortfolioRow {
  budget: ComputedBudget;
  /** Total con impuestos en la moneda elegida; null si falta un tipo de cambio. */
  total: number | null;
}

interface Bucket {
  count: number;
  total: number;
}

export interface Portfolio {
  /** De mayor a menor importe; al final, los que no se pudieron convertir. */
  rows: PortfolioRow[];
  /** Monedas sin tipo de cambio y cuántos presupuestos quedan fuera de todas las sumas. */
  missing: { currency: string; count: number }[];
  /** Todo menos lo rechazado. */
  active: Bucket;
  sent: Bucket & { expired: number };
  approved: Bucket;
  /** De los activos: utilidad entre venta sin impuestos. Null si no hay venta. */
  marginPct: number | null;
  profit: number;
  /** Costo directo de los activos, de mayor a menor. */
  costs: { label: string; value: number; pct: number }[];
}

/** Cuánto vale una unidad de `currency` en la moneda `report`. Null si falta algún tipo de cambio: nunca se supone 1 a 1. */
export function rateTo(report: string, currency: string, fx: FxRates): number | null {
  if (currency === report) return 1;
  const inBase = (code: string) => (code === fx.base ? 1 : fx.rates[code]?.rate);
  const from = inBase(currency);
  const to = inBase(report);
  return from && to ? from / to : null;
}

/** Suma los presupuestos en una sola moneda. `today` es la fecha local, «2026-12-31». */
export function summarizePortfolio(budgets: ComputedBudget[], report: string, fx: FxRates, today: string): Portfolio {
  const missing = new Map<string, number>();
  const active: Bucket = { count: 0, total: 0 };
  const sent = { count: 0, total: 0, expired: 0 };
  const approved: Bucket = { count: 0, total: 0 };
  const costs = { Materiales: 0, 'Mano de obra': 0, Equipos: 0, Subcontratos: 0, 'Precio fijo': 0 };
  let sales = 0;
  let profit = 0;

  const rows = budgets.map((budget): PortfolioRow => {
    const { summary: s, status } = budget;
    const rate = rateTo(report, budget.currency, fx);
    if (rate === null) {
      missing.set(budget.currency, (missing.get(budget.currency) ?? 0) + 1);
      return { budget, total: null };
    }
    const total = s.grandTotal * rate;
    const add = (bucket: Bucket) => {
      bucket.count += 1;
      bucket.total += total;
    };
    if (status === 'sent') {
      add(sent);
      if (budget.validUntil && budget.validUntil < today) sent.expired += 1;
    }
    if (status === 'approved') add(approved);
    if (status !== 'rejected') {
      add(active);
      sales += s.taxableBase * rate;
      profit += s.netProfit * rate;
      const byCategory = [s.directMaterials, s.directLabor, s.directEquipment, s.directSubcontract];
      costs.Materiales += s.directMaterials * rate;
      costs['Mano de obra'] += s.directLabor * rate;
      costs.Equipos += s.directEquipment * rate;
      costs.Subcontratos += s.directSubcontract * rate;
      costs['Precio fijo'] += Math.max(0, s.directCostTotal - byCategory.reduce((a, b) => a + b, 0)) * rate;
    }
    return { budget, total };
  });

  const costTotal = Object.values(costs).reduce((a, b) => a + b, 0);
  return {
    rows: rows.sort((a, b) => (b.total ?? -1) - (a.total ?? -1)),
    missing: [...missing].map(([currency, count]) => ({ currency, count })),
    active,
    sent,
    approved,
    marginPct: sales > 0 ? (profit / sales) * 100 : null,
    profit,
    costs: Object.entries(costs)
      .filter(([, value]) => value >= 0.005)
      .map(([label, value]) => ({ label, value, pct: (value / costTotal) * 100 }))
      .sort((a, b) => b.value - a.value),
  };
}
