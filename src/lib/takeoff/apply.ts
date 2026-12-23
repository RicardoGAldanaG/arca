/** Pasa las partidas cuantificadas al presupuesto, con el precio de la Memoria que elija quien cotiza. */
import type { Budget, BudgetSection, LineItem } from '../../types/budget';
import type { FxRates } from '../../types/revisions';
import type { TakeoffCandidate, TakeoffConfidence, TakeoffItem } from '../../types/takeoff';
import { convert, currencyOf } from '../currency.ts';
import { uid } from '../pricing.ts';
import { costsFrom, referenceCost } from '../references.ts';

export interface TakeoffRow {
  key: string;
  include: boolean;
  concept: string;
  section: string;
  uom: string;
  quantity: number;
  basis: string;
  space: string | null;
  confidence: TakeoffConfidence;
  candidates: TakeoffCandidate[];
  /** Índice del precio elegido, o -1 para agregarla sin precio. */
  choice: number;
}

export function rowsFromItems(items: TakeoffItem[], prefix: string): TakeoffRow[] {
  return items.map((it, i) => ({
    key: `${prefix}-${i}`,
    include: it.selected ?? true,
    concept: it.concept,
    section: it.section || 'Cuantificación',
    uom: it.uom || 'unidad',
    quantity: it.quantity,
    basis: it.basis || '',
    space: it.space ?? null,
    confidence: it.confidence,
    candidates: it.candidates || [],
    choice: it.suggestedIndex ?? -1,
  }));
}

/** El material se comparó con el nombre anterior de la partida: al renombrarla deja de valer hasta buscar otra vez. */
export function forgetMaterial(candidates: TakeoffCandidate[]): TakeoffCandidate[] {
  return candidates.map((c) => ({ ...c, material: undefined }));
}

export function chosen(row: TakeoffRow): TakeoffCandidate | null {
  return row.choice >= 0 ? row.candidates[row.choice] ?? null : null;
}

/** Las que se van a agregar. */
export const selectedRows = (rows: TakeoffRow[]) => rows.filter((r) => r.include && r.quantity > 0 && r.concept.trim());

/** Monedas de los precios elegidos en las partidas que se van a agregar. */
export function chosenCurrencies(rows: TakeoffRow[]): string[] {
  return [...new Set(selectedRows(rows).flatMap((r) => chosen(r) ?? []).map(currencyOf))];
}

/** Costo directo de lo elegido en la moneda del presupuesto; null si falta un tipo de cambio. */
export function estimateCost(rows: TakeoffRow[], currency: string, fx: FxRates): number | null {
  let total = 0;
  for (const row of selectedRows(rows)) {
    const c = chosen(row);
    const cost = c ? convert(referenceCost(c), currencyOf(c), currency, fx) : 0;
    if (cost === null) return null;
    total += row.quantity * cost;
  }
  return total;
}

const norm = (title: string) =>
  title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^\s*\d+\s*[.)-]?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Devuelve el presupuesto con las filas marcadas agregadas y sus costos en la moneda del presupuesto. `target` = 'auto'
 * crea o reutiliza una sección por cada sección sugerida; si no, es el id de la sección donde van todas.
 */
export function applyRows(
  budget: Budget,
  rows: TakeoffRow[],
  opts: { target: string; fx: FxRates; surfaceM2?: number | null },
): Budget {
  const currency = currencyOf(budget);
  const sections: BudgetSection[] = budget.sections.map((s) => ({ ...s, items: [...s.items] }));
  const used = budget.sections.flatMap((s) => s.items.map((it) => it.code));
  let seq = used.reduce((max, code) => {
    const m = /^CUA-(\d+)$/.exec(code || '');
    return m ? Math.max(max, parseInt(m[1], 10)) : max;
  }, 0);

  const sectionFor = (title: string): BudgetSection => {
    if (opts.target !== 'auto') {
      const fixed = sections.find((s) => s.id === opts.target);
      if (fixed) return fixed;
    }
    const wanted = norm(title || 'Cuantificación');
    // Igual al título, o contenido como palabras completas («Pisos» → «02. Estructura y Pisos»).
    const words = (t: string) => ` ${norm(t).replace(/[^a-z0-9]+/g, ' ').trim()} `;
    const found = sections.find((s) => norm(s.title) === wanted) || sections.find((s) => words(s.title).includes(words(wanted)));
    if (found) return found;
    const next: BudgetSection = { id: uid('sec'), title: `${String(sections.length + 1).padStart(2, '0')}. ${title || 'Cuantificación'}`, items: [] };
    sections.push(next);
    return next;
  };

  for (const row of selectedRows(rows)) {
    const cand = chosen(row);
    seq += 1;
    const measured = [row.basis, row.space ? `Espacio: ${row.space}` : ''].filter(Boolean).join(' · ');
    const item: LineItem = {
      id: uid('item'),
      code: cand?.code || `CUA-${String(seq).padStart(3, '0')}`,
      name: row.concept.trim(),
      description: measured.slice(0, 900),
      internalNote: cand ? `Precio de referencia: ${cand.name} (${cand.sourceLabel})` : 'Sin precio: captura el costo.',
      uom: row.uom || 'unidad',
      quantity: Math.round(row.quantity * 1000) / 1000,
      itemType: 'simple',
      simpleUnitCost: 0,
      overrideRates: false,
      components: [],
      ...(cand && costsFrom(cand, currency, opts.fx)),
    };
    sectionFor(row.section).items.push(item);
  }

  const next: Budget = { ...budget, sections };
  if (opts.surfaceM2 && opts.surfaceM2 > 0) next.surfaceM2 = Math.round(opts.surfaceM2 * 100) / 100;
  return next;
}
