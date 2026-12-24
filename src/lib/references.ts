/**
 * Lo que entra al presupuesto desde una plantilla, el catálogo, la Memoria o un plano, con sus costos ya en la moneda del
 * presupuesto. Antes de llamar hay que tener los tipos de cambio: useRates.ready().
 */
import { convertKnownCost, currencyOf } from './currency.ts';
import { uid } from './pricing.ts';
import type { Budget, CatalogResource, LineItem, MemoryMatch, UpaComponent, UpaTemplate } from '../types/budget';
import type { FxRates } from '../types/revisions';

/** Precio encontrado en la Memoria o propuesto para un plano. */
export type PricedReference = Pick<MemoryMatch, 'unitCost' | 'unitPrice' | 'currency' | 'components'>;

/** Si el documento solo trae el precio de venta, se toma ese. */
export const referenceCost = (ref: PricedReference) => (ref.unitCost > 0 ? ref.unitCost : ref.unitPrice);

function componentsIn(source: { currency?: string; components: UpaComponent[] }, currency: string, fx: FxRates): UpaComponent[] {
  const from = currencyOf(source);
  return source.components.map((c) => ({ ...c, id: uid('comp'), unitCost: convertKnownCost(c.unitCost, from, currency, fx) }));
}

/** El análisis de la referencia si lo tiene; si no, su costo directo. */
export function costsFrom(ref: PricedReference, currency: string, fx: FxRates): Partial<LineItem> {
  return ref.components?.length
    ? { itemType: 'upa', components: componentsIn(ref, currency, fx) }
    : { itemType: 'simple', simpleUnitCost: convertKnownCost(referenceCost(ref), currencyOf(ref), currency, fx) };
}

const BLANK = { quantity: 1, simpleUnitCost: 0, overrideRates: false };

/** Un importe dentro de un texto: «Precio de lista $1,200», «US$980», «350 MXN». */
const AMOUNT = /\$\s*\d|\b(?:US|USD|MXN|EUR)\s*\$?\s*\d|\d\s*(?:MXN|USD|EUR|pesos|d[oó]lares)\b/i;

export function itemFromMatch(match: MemoryMatch, currency: string, fx: FxRates): LineItem {
  const text = match.description || '';
  // La descripción la ve el cliente. En el catálogo son notas internas, y la de un documento puede traer lo que cobra el
  // proveedor: las dos se quedan en la nota interna.
  const internal = match.sourceKind === 'catalog' || (match.sourceKind === 'historical' && AMOUNT.test(text));
  return {
    ...BLANK,
    id: uid('item'),
    code: match.code || `HIS-${Math.floor(100 + Math.random() * 899)}`,
    name: match.name,
    description: internal ? '' : text,
    internalNote: [`Referencia: ${match.sourceLabel}`, internal && text].filter(Boolean).join(' · '),
    uom: match.uom || 'unidad',
    itemType: 'simple',
    components: [],
    ...costsFrom(match, currency, fx),
  };
}

export function itemFromTemplate(tpl: UpaTemplate, currency: string, fx: FxRates): LineItem {
  return {
    ...BLANK,
    id: uid('item'),
    code: tpl.code,
    name: tpl.name,
    description: tpl.description,
    uom: tpl.uom,
    itemType: 'upa',
    components: componentsIn(tpl, currency, fx),
  };
}

export function componentFromCatalog(res: CatalogResource, currency: string, fx: FxRates): UpaComponent {
  return {
    id: uid('comp'),
    category: res.category,
    catalogItemId: res.id,
    code: res.code,
    name: res.name,
    uom: res.uom,
    quantity: 1,
    wastePct: res.category === 'material' ? 5 : 0,
    unitCost: convertKnownCost(res.unitCost, currencyOf(res), currency, fx),
  };
}

/** Agrega la partida al final de la sección indicada; sin sección, en la primera. */
export function addItem(budget: Budget, item: LineItem, sectionId?: string): Budget {
  const target = budget.sections.find((sec) => sec.id === sectionId) ?? budget.sections[0];
  if (!target) return { ...budget, sections: [{ id: uid('sec'), title: '01. Alcance General', items: [item] }] };
  return { ...budget, sections: budget.sections.map((sec) => (sec === target ? { ...sec, items: [...sec.items, item] } : sec)) };
}
