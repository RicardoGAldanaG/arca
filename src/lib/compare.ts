import { STATUS_META, formatMoney, formatQty, roundMoney } from './pricing.ts';
import type { Budget, ComputedBudget, ComputedLineItem } from '../types/budget';

/** Un dato que cambió. `before` o `after` vacío: no estaba. */
export interface FieldChange {
  label: string;
  before: string;
  after: string;
}

export interface ItemChange {
  kind: 'added' | 'removed' | 'changed';
  id: string;
  code: string;
  name: string;
  section: string;
  /** Importe de la partida (neto si hay descuento por porcentaje); 0 si no estaba. */
  before: number;
  after: number;
  fields: FieldChange[];
}

export interface BudgetDiff {
  total: { before: number; after: number };
  cost: { before: number; after: number };
  margin: { before: number; after: number };
  /** Con monedas distintas los importes no se pueden restar. */
  currency: { before: string; after: string };
  settings: FieldChange[];
  items: ItemChange[];
  /** Partidas que nadie tocó: solo cambiaron de precio por las tasas o el descuento del presupuesto. */
  repriced: ItemChange[];
  same: boolean;
}

const DOMAIN: Record<Budget['domain'], string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

const text = (value: unknown) => String(value ?? '').trim();
const pct = (value: unknown) => `${formatQty(Number(value || 0), 2)}%`;
/** Cero o vacío: el dato no se usa. */
const amount = (value: unknown, suffix = '') => (Number(value || 0) ? `${formatQty(Number(value), 2)}${suffix}` : '');
const money = (value: unknown, b: Budget) => (Number(value || 0) ? formatMoney(Number(value), b.currency) : '');

/** Datos generales del presupuesto, en el orden en que se muestran. */
const SETTINGS: [string, (b: Budget) => string][] = [
  ['Título', (b) => text(b.title)],
  ['Código', (b) => text(b.code)],
  ['Estado', (b) => STATUS_META[b.status]?.label ?? text(b.status)],
  ['Giro', (b) => DOMAIN[b.domain] ?? text(b.domain)],
  ['Moneda', (b) => text(b.currency)],
  ['Indirectos', (b) => pct(b.overheadPct)],
  ['Imprevistos', (b) => pct(b.contingencyPct)],
  ['Utilidad', (b) => `${pct(b.profitPct)} ${b.pricingMode === 'margin' ? 'sobre el precio' : 'sobre el costo'}`],
  [
    'Descuento',
    (b) => {
      if (b.discountType === 'percent') return amount(b.discountValue, '%');
      return b.discountType === 'fixed' ? money(b.discountValue, b) : '';
    },
  ],
  ['Impuesto', (b) => `${text(b.taxName)} ${pct(b.taxRate)}${b.taxIncluded ? ' incluido en los precios' : ''}`],
  ['Redondeo', (b) => amount(b.priceRounding)],
  ['Anticipo', (b) => amount(b.advancePct, '%')],
  ['Superficie', (b) => amount(b.surfaceM2, ' m²')],
  ['Empresa del cliente', (b) => text(b.clientCompany)],
  ['Contacto', (b) => text(b.clientName)],
  ['Correo del cliente', (b) => text(b.clientEmail)],
  ['Dirección del cliente', (b) => text(b.clientAddress)],
  ['Fecha de emisión', (b) => text(b.issueDate)],
  ['Válida hasta', (b) => text(b.validUntil)],
  ['Notas del alcance', (b) => text(b.notes)],
  ['Notas internas', (b) => text(b.internalNotes)],
  ['Condiciones de pago', (b) => text(b.terms)],
  ['Mercado: mínimo por m²', (b) => money(b.marketMinPerM2, b)],
  ['Mercado: promedio por m²', (b) => money(b.marketAvgPerM2, b)],
  ['Mercado: máximo por m²', (b) => money(b.marketMaxPerM2, b)],
  ['Mercado: proyecto mínimo', (b) => money(b.marketProjectMin, b)],
  ['Mercado: proyecto máximo', (b) => money(b.marketProjectMax, b)],
  ['Mercado: fuente', (b) => text(b.marketSource)],
];

/** Datos generales que cambian el precio de todas las partidas. */
const RATES = ['Indirectos', 'Imprevistos', 'Utilidad', 'Descuento', 'Redondeo'];
const PRICE_FIELDS = ['Precio unitario', 'Precio con descuento'];

interface Row {
  item: ComputedLineItem;
  sectionId: string;
  section: string;
}

const rowsOf = (b: ComputedBudget): Row[] =>
  b.sections.flatMap((sec) => sec.items.map((item) => ({ item, sectionId: sec.id, section: sec.title })));

const lineTotal = (item: ComputedLineItem) => item.computed.lineNetSubtotal ?? item.computed.lineSubtotal;

/** Insumos sin los valores calculados ni el id interno: dos análisis iguales dan el mismo texto. */
const analysis = (item: ComputedLineItem) =>
  (item.itemType || 'upa') === 'simple'
    ? 'Costo directo fijo'
    : JSON.stringify(item.components.map((c) => [c.category, c.code, c.name, c.uom, c.quantity, c.wastePct, c.unitCost]));

function describeAnalysis(item: ComputedLineItem): string {
  if ((item.itemType || 'upa') === 'simple') return 'Costo directo fijo';
  return `${item.components.length} ${item.components.length === 1 ? 'insumo' : 'insumos'}`;
}

function ownRates(item: ComputedLineItem): string {
  if (!item.overrideRates) return '';
  const c = item.computed;
  return `${pct(c.overheadPct)} indirectos, ${pct(c.contingencyPct)} imprevistos, ${pct(c.profitPct)} utilidad`;
}

function itemFields(before: Row, after: Row, was: Budget, is: Budget): FieldChange[] {
  const a = before.item;
  const b = after.item;
  const fields: FieldChange[] = [];
  const add = (label: string, x: string, y: string) => {
    if (x !== y) fields.push({ label, before: x, after: y });
  };
  add('Concepto', text(a.name), text(b.name));
  add('Código', text(a.code), text(b.code));
  // Si solo le cambiaron el nombre a la sección ya se dice una vez en los datos generales.
  if (before.sectionId !== after.sectionId) add('Sección', before.section, after.section);
  add('Unidad', text(a.uom), text(b.uom));
  add('Cantidad', formatQty(a.quantity), formatQty(b.quantity));
  if (analysis(a) !== analysis(b)) {
    const [x, y] = [describeAnalysis(a), describeAnalysis(b)];
    fields.push({ label: 'Análisis de precio', before: x, after: x === y ? `${y}, con cambios` : y });
  }
  add('Costo directo', formatMoney(a.computed.directUnitCost, was.currency), formatMoney(b.computed.directUnitCost, is.currency));
  add('Tasas propias', ownRates(a), ownRates(b));
  add('Precio unitario', formatMoney(a.computed.unitPrice, was.currency), formatMoney(b.computed.unitPrice, is.currency));
  const net = (it: ComputedLineItem, cur: string) =>
    it.computed.netUnitPrice === undefined ? '' : formatMoney(it.computed.netUnitPrice, cur);
  add('Precio con descuento', net(a, was.currency), net(b, is.currency));
  add('Descripción', text(a.description), text(b.description));
  add('Nota interna', text(a.internalNote), text(b.internalNote));
  return fields;
}

const nameKey = ({ item }: Row) => `${text(item.code)}\n${text(item.name)}`.toLowerCase();

/** Empareja por el id de la partida; si no coincide (se volvió a importar, por ejemplo), por código y concepto. */
function pair(before: Row[], after: Row[]): [Row | null, Row | null][] {
  const left = new Set(after);
  const pairs: [Row | null, Row | null][] = [];
  const take = (match: (candidate: Row) => boolean) => {
    const twin = [...left].find(match);
    if (twin) left.delete(twin);
    return twin;
  };
  const unmatched = before.filter((row) => {
    const twin = take((r) => r.item.id === row.item.id);
    if (twin) pairs.push([row, twin]);
    return !twin;
  });
  for (const row of unmatched) pairs.push([row, take((r) => nameKey(r) === nameKey(row)) ?? null]);
  for (const row of left) pairs.push([null, row]);
  return pairs;
}

function sectionChanges(before: ComputedBudget, after: ComputedBudget): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const sec of before.sections) {
    const twin = after.sections.find((s) => s.id === sec.id);
    if (twin && text(twin.title) !== text(sec.title)) changes.push({ label: 'Sección', before: sec.title, after: twin.title });
    if (!twin && !after.sections.some((s) => text(s.title) === text(sec.title))) changes.push({ label: 'Sección', before: sec.title, after: '' });
  }
  for (const sec of after.sections) {
    const known = before.sections.some((s) => s.id === sec.id || text(s.title) === text(sec.title));
    if (!known) changes.push({ label: 'Sección', before: '', after: sec.title });
  }
  return changes;
}

/** Qué cambió de un presupuesto a otro. */
export function compareBudgets(before: ComputedBudget, after: ComputedBudget): BudgetDiff {
  const settings = SETTINGS.map(([label, read]) => ({ label, before: read(before), after: read(after) })).filter(
    (f) => f.before !== f.after
  );
  settings.push(...sectionChanges(before, after));

  const ratesChanged = settings.some((f) => RATES.includes(f.label));
  const items: ItemChange[] = [];
  const repriced: ItemChange[] = [];
  for (const [a, b] of pair(rowsOf(before), rowsOf(after))) {
    const shown = (b ?? a)!;
    const fields = a && b ? itemFields(a, b, before, after) : [];
    if (a && b && fields.length === 0) continue;
    const untouched = a && b && ratesChanged && fields.every((f) => PRICE_FIELDS.includes(f.label));
    // Sin cantidad, su importe sigue en cero: no hay nada que comparar.
    if (untouched && roundMoney(lineTotal(a.item), 2) === roundMoney(lineTotal(b.item), 2)) continue;
    (untouched ? repriced : items).push({
      kind: !a ? 'added' : !b ? 'removed' : 'changed',
      id: shown.item.id,
      code: text(shown.item.code),
      name: text(shown.item.name),
      section: shown.section,
      before: a ? lineTotal(a.item) : 0,
      after: b ? lineTotal(b.item) : 0,
      fields,
    });
  }

  const order = (b: ComputedBudget) => b.sections.map((s) => [s.id, ...s.items.map((it) => it.id)].join()).join('\n');
  if (!settings.length && !items.length && order(before) !== order(after)) {
    settings.push({ label: 'Orden de las partidas', before: '', after: 'Cambió' });
  }

  return {
    total: { before: before.summary.grandTotal, after: after.summary.grandTotal },
    cost: { before: before.summary.breakEvenCostTotal, after: after.summary.breakEvenCostTotal },
    margin: { before: before.summary.grossMarginPct, after: after.summary.grossMarginPct },
    currency: { before: before.currency, after: after.currency },
    settings,
    items,
    repriced,
    same: settings.length === 0 && items.length === 0,
  };
}
