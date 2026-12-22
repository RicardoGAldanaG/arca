/** Pasa las partidas cuantificadas al presupuesto, con el precio de la Memoria que elija quien cotiza. */
import type { Budget, BudgetSection, LineItem } from '../../types/budget';
import type { TakeoffCandidate, TakeoffConfidence, TakeoffItem } from '../../types/takeoff';
import { uid } from '../pricing';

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

/** Plantillas APU y catálogo no guardan moneda: son precios de la empresa en la moneda con la que trabaja. */
export function candidateCurrency(c: TakeoffCandidate, budgetCurrency: string): string {
  return c.sourceKind === 'historical' || c.sourceKind === 'budget' ? (c.currency || budgetCurrency).toUpperCase() : budgetCurrency;
}

export function candidateCost(c: TakeoffCandidate): number {
  return c.unitCost > 0 ? c.unitCost : c.unitPrice;
}

export function chosen(row: TakeoffRow): TakeoffCandidate | null {
  return row.choice >= 0 ? row.candidates[row.choice] ?? null : null;
}

/** Monedas distintas a la del presupuesto entre los precios elegidos (piden tipo de cambio). */
export function foreignCurrencies(rows: TakeoffRow[], budgetCurrency: string): string[] {
  const out = new Set<string>();
  for (const r of rows) {
    const c = r.include ? chosen(r) : null;
    if (!c) continue;
    const cur = candidateCurrency(c, budgetCurrency);
    if (cur !== budgetCurrency.toUpperCase()) out.add(cur);
  }
  return [...out];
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
 * Devuelve el presupuesto con las filas marcadas agregadas. `target` = 'auto' crea o reutiliza una sección
 * por cada sección sugerida; si no, es el id de la sección donde van todas.
 */
export function applyRows(
  budget: Budget,
  rows: TakeoffRow[],
  opts: { target: string; rates: Record<string, number>; surfaceM2?: number | null },
): { budget: Budget; added: number; created: number } {
  const currency = (budget.currency || 'MXN').toUpperCase();
  const sections: BudgetSection[] = budget.sections.map((s) => ({ ...s, items: [...s.items] }));
  let created = 0;
  let added = 0;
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
    created += 1;
    return next;
  };

  for (const row of rows) {
    if (!row.include || !(row.quantity > 0) || !row.concept.trim()) continue;
    const cand = chosen(row);
    const cur = cand ? candidateCurrency(cand, currency) : currency;
    const rate = cur === currency ? 1 : opts.rates[cur] || 0;
    const hasComps = !!cand && cand.components.length > 0;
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
      itemType: hasComps ? 'upa' : 'simple',
      simpleUnitCost: hasComps || !cand ? 0 : Math.round(candidateCost(cand) * rate * 10000) / 10000,
      overrideRates: false,
      components: hasComps
        ? cand.components.map((c) => ({ ...c, id: uid('comp'), unitCost: Math.round(c.unitCost * rate * 10000) / 10000 }))
        : [],
    };
    sectionFor(row.section).items.push(item);
    added += 1;
  }

  const next: Budget = { ...budget, sections };
  if (opts.surfaceM2 && opts.surfaceM2 > 0) next.surfaceM2 = Math.round(opts.surfaceM2 * 100) / 100;
  return { budget: next, added, created };
}
