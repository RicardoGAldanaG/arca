/**
 * Revisión de los insumos de un documento antes de que entren al catálogo: qué pasa con cada uno y qué se guardaría.
 */
import type { CatalogResource } from '../types/budget';
import type { Intake, IntakeDoc, IntakeInput } from '../types/intake';
import type { FxRates } from '../types/revisions';
import { convert, currencyOf } from './currency.ts';
import { roundMoney } from './pricing.ts';

/** Diferencia con el catálogo que no cuenta como otro precio. Las mismas de server/audit.py. */
const SAME_PRICE = 0.005;
const SAME_PRICE_ABROAD = 0.03;

/** El insumo como quedaría en el catálogo. Con id actualiza el que ya está; sin id es nuevo. */
export type IntakeDraft = Omit<CatalogResource, 'id' | 'updatedAt'> & { id?: string };

export interface IntakeRow {
  key: string;
  input: IntakeInput;
  include: boolean;
  mode: 'add' | 'update';
  /** Lo que la persona corrigió a mano. Lo demás sale del documento, del catálogo y de los valores para todos. */
  edits: Partial<IntakeDraft>;
}

/** Lo que vale para todos los insumos del documento. */
export interface IntakeDefaults {
  supplier: string;
  /** Qué parte del precio de venta se toma como costo cuando el documento no trae costos. */
  percent: number;
}

/**
 * - new: no hay nada parecido en el catálogo.
 * - similar: se parece a uno; la persona dice si es el mismo.
 * - price: es el mismo, con otro precio.
 * - equal: ya está y cuesta lo mismo; no hay nada que hacer.
 */
export type IntakeGroup = 'new' | 'similar' | 'price' | 'equal';

const sourceOf = (doc: Pick<IntakeDoc, 'title'>) => `Precio de «${doc.title}»`;

export function rowsFrom({ doc, inputs }: Intake): IntakeRow[] {
  return inputs.map((found, i) => {
    // Si ya se tomó de aquí su precio es que alguien dijo que era el mismo: no se le vuelve a preguntar.
    const settled = found.match?.comparable && found.match.item.notes.includes(sourceOf(doc));
    const input: IntakeInput = settled && found.match ? { ...found, match: { ...found.match, kind: 'same' } } : found;
    return {
      key: `i${i}`,
      input,
      // Los nuevos entran salvo que alguien los quite. Lo que ya está no se toca sin que alguien lo pida, y un precio por
      // lote es de ese proyecto: casi nunca sirve en otro.
      include: !input.match && input.uom !== 'lote',
      mode: input.match?.kind === 'same' ? 'update' : 'add',
      edits: {},
    };
  });
}

function proposedCost(input: IntakeInput, percent: number): number {
  if (input.basis === 'cost' || percent === 100) return input.cost;
  const cost = (input.cost * percent) / 100;
  return roundMoney(cost, cost >= 10 ? 2 : 4);
}

/** El precio del catálogo en la moneda del documento; null si falta el tipo de cambio. */
export function listedCost(input: IntakeInput, doc: IntakeDoc, fx: FxRates): number | null {
  return input.match && convert(input.match.item.unitCost, currencyOf(input.match.item), currencyOf(doc), fx);
}

/** Depende de lo que dice el documento y no de lo corregido a mano: así un renglón no cambia de lugar mientras se edita. */
export function groupOf(input: IntakeInput, doc: IntakeDoc, percent: number, fx: FxRates): IntakeGroup {
  if (!input.match) return 'new';
  if (input.match.kind === 'similar') return 'similar';
  const listed = listedCost(input, doc, fx);
  const margin = currencyOf(input.match.item) === currencyOf(doc) ? SAME_PRICE : SAME_PRICE_ABROAD;
  return listed !== null && Math.abs(proposedCost(input, percent) - listed) <= margin * listed ? 'equal' : 'price';
}

/** Anota de dónde salió el precio, en lugar de la anotación anterior. Las notas del catálogo no las ve el cliente. */
function withSource(notes: string, doc: IntakeDoc): string {
  const own = notes.replace(/(?:^| · )Precio de «[^»]*»/g, '').trim();
  return [own, sourceOf(doc)].filter(Boolean).join(' · ');
}

export function draftOf(row: IntakeRow, doc: IntakeDoc, all: IntakeDefaults): IntakeDraft {
  const { input, mode, edits } = row;
  const price = { unitCost: proposedCost(input, all.percent), currency: currencyOf(doc) };
  if (mode === 'update' && input.match) {
    const { updatedAt: _, ...listed } = input.match.item;
    return { ...listed, ...price, notes: withSource(listed.notes, doc), ...edits };
  }
  const { code, name, category, uom, detail } = input;
  return { code, name, category, domain: doc.domain, uom, ...price, supplier: all.supplier.trim(), notes: withSource(detail, doc), ...edits };
}

/**
 * Qué hacer con uno que ya está en el catálogo: actualizarlo o agregarlo aparte. Elegir lo mismo otra vez lo deja fuera.
 * Lo corregido a mano para uno no vale para el otro, salvo el precio.
 */
export function choose(row: IntakeRow, mode: IntakeRow['mode']): IntakeRow {
  if (row.mode === mode) return { ...row, include: !row.include };
  const { unitCost, currency } = row.edits;
  return { ...row, include: true, mode, edits: { ...(unitCost !== undefined && { unitCost }), ...(currency && { currency }) } };
}

const usualMode = (row: IntakeRow): IntakeRow['mode'] => (row.input.match?.kind === 'same' ? 'update' : 'add');

export const allChosen = (group: IntakeRow[]) => group.every((row) => row.include && row.mode === usualMode(row));

/** Marca todos los de un grupo con lo que les toca (agregar los nuevos, actualizar los que ya están) o los quita todos. */
export function toggleAll(group: IntakeRow[]): IntakeRow[] {
  const include = !allChosen(group);
  return group.map((row) => (include && row.mode !== usualMode(row) ? choose(row, usualMode(row)) : { ...row, include }));
}

export const chosenRows = (rows: IntakeRow[]) => rows.filter((row) => row.include);

/** El primer renglón marcado que no se puede guardar y qué le falta, o null si todo está bien. */
export function firstProblem(rows: IntakeRow[], doc: IntakeDoc, all: IntakeDefaults): { key: string; message: string } | null {
  const updated = new Set<string>();
  for (const row of chosenRows(rows)) {
    const draft = draftOf(row, doc, all);
    const name = draft.name.trim();
    const problem = !name
      ? 'Hay un insumo marcado sin nombre.'
      : !(draft.unitCost > 0)
        ? `Falta el costo de «${name}».`
        : draft.id && updated.has(draft.id)
          ? `Dos renglones cambian el precio de «${row.input.match?.item.name}»: deja solo uno.`
          : '';
    if (problem) return { key: row.key, message: problem };
    if (draft.id) updated.add(draft.id);
  }
  return null;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('#', String(n)));

function count(rows: IntakeRow[]): { added: number; updates: number } {
  const chosen = chosenRows(rows);
  const updates = chosen.filter((row) => row.mode === 'update').length;
  return { added: chosen.length - updates, updates };
}

/** Lo que dice el botón antes de guardar; vacío si no hay nada marcado. */
export function describeChoice(rows: IntakeRow[]): string {
  const { added, updates } = count(rows);
  if (added && updates) return `Agregar ${added} y actualizar ${updates}`;
  if (added) return plural(added, 'Agregar un insumo', 'Agregar # insumos');
  return updates ? plural(updates, 'Actualizar un precio', 'Actualizar # precios') : '';
}

/** Lo que se cuenta después de guardar. */
export function describeSaved(rows: IntakeRow[]): string {
  const { added, updates } = count(rows);
  return [
    added > 0 && plural(added, 'Se agregó un insumo al catálogo.', 'Se agregaron # insumos al catálogo.'),
    updates > 0 && plural(updates, 'Se actualizó un precio.', 'Se actualizaron # precios.'),
  ]
    .filter(Boolean)
    .join(' ');
}
