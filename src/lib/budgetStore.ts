import type { Budget, CatalogResource, CatalogSync, ComputedBudget } from '../types/budget';

/**
 * Presupuestos en pantalla y qué hacer cuando otra persona guarda uno de ellos. Son funciones puras: useBudgets.ts las
 * conecta con el servidor y scripts/ui_logic.test.mjs las prueba.
 *
 * La regla es que nada se pierde sin preguntar: lo que no tiene cambios aquí se actualiza solo; lo que sí los tiene
 * se queda como está y lo que guardó la otra persona espera en `remote` hasta que alguien decida.
 */
export interface BudgetStore {
  budgets: Budget[];
  /** Presupuestos con cambios sin guardar. */
  dirty: Record<string, boolean>;
  /** Lo que otra persona guardó mientras tanto en uno de ellos; null si lo eliminó. */
  remote: Record<string, ComputedBudget | null>;
}

export const EMPTY_STORE: BudgetStore = { budgets: [], dirty: {}, remote: {} };

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _removed, ...rest } = map;
  return rest;
}

/** Llegó la lista completa del servidor. */
export function load(store: BudgetStore, server: ComputedBudget[]): BudgetStore {
  const unsaved = store.budgets.filter((b) => store.dirty[b.id]);
  const remote: BudgetStore['remote'] = {};
  for (const mine of unsaved) {
    const theirs = server.find((b) => b.id === mine.id);
    if (!theirs) remote[mine.id] = null;
    else if (theirs.updatedAt !== mine.updatedAt) remote[mine.id] = theirs;
  }
  const deletedElsewhere = unsaved.filter((b) => remote[b.id] === null);
  return {
    budgets: [...deletedElsewhere, ...server.map((b) => unsaved.find((mine) => mine.id === b.id) ?? b)],
    dirty: store.dirty,
    remote,
  };
}

/** La revisión periódica encontró presupuestos nuevos, cambiados (`fresh`) o eliminados (`gone`). */
export function receive(store: BudgetStore, fresh: ComputedBudget[], gone: string[]): BudgetStore {
  let { budgets, remote } = store;
  for (const next of fresh) {
    const mine = budgets.find((b) => b.id === next.id);
    if (!mine) budgets = [next, ...budgets];
    else if ((next.updatedAt ?? '') <= (mine.updatedAt ?? '')) continue; // respuesta atrasada: aquí hay algo más nuevo
    else if (store.dirty[next.id]) remote = { ...remote, [next.id]: next };
    else budgets = budgets.map((b) => (b.id === next.id ? next : b));
  }
  for (const id of gone) {
    if (store.dirty[id]) remote = { ...remote, [id]: null };
    else budgets = budgets.filter((b) => b.id !== id);
  }
  return { budgets, dirty: store.dirty, remote };
}

/** Alguien editó en esta pantalla. */
export function edit(store: BudgetStore, next: Budget): BudgetStore {
  return {
    ...store,
    budgets: store.budgets.map((b) => (b.id === next.id ? next : b)),
    dirty: { ...store.dirty, [next.id]: true },
  };
}

/** El servidor guardó `sent`. Si se siguió escribiendo mientras tanto, esos cambios quedan y siguen sin guardar. */
export function settle(store: BudgetStore, sent: Budget, saved: ComputedBudget): BudgetStore {
  const now = store.budgets.find((b) => b.id === saved.id);
  const editedMeanwhile = now !== undefined && now !== sent;
  const next: Budget = editedMeanwhile
    ? { ...now, updatedAt: saved.updatedAt, updatedBy: saved.updatedBy, updatedByName: saved.updatedByName, updatedVia: undefined }
    : saved;
  return {
    budgets: store.budgets.map((b) => (b.id === saved.id ? next : b)),
    dirty: { ...store.dirty, [saved.id]: editedMeanwhile },
    remote: without(store.remote, saved.id),
  };
}

/** La versión del servidor pasa a ser la de esta pantalla (presupuesto nuevo, restaurado, o «quedarme con la suya»). */
export function adopt(store: BudgetStore, saved: ComputedBudget): BudgetStore {
  const known = store.budgets.some((b) => b.id === saved.id);
  return {
    budgets: known ? store.budgets.map((b) => (b.id === saved.id ? saved : b)) : [saved, ...store.budgets],
    dirty: without(store.dirty, saved.id),
    remote: without(store.remote, saved.id),
  };
}

export function remove(store: BudgetStore, id: string): BudgetStore {
  return {
    budgets: store.budgets.filter((b) => b.id !== id),
    dirty: without(store.dirty, id),
    remote: without(store.remote, id),
  };
}

/** No se pudo guardar: esto es lo que hay ahora en el servidor. */
export function conflict(store: BudgetStore, id: string, current: ComputedBudget | null): BudgetStore {
  return { ...store, remote: { ...store.remote, [id]: current } };
}

/**
 * Se guardó un insumo y el servidor llevó su precio a los presupuestos que lo usan. Los que tienen cambios sin guardar
 * reciben el mismo precio aquí, para que no parezca que otra persona los editó.
 */
export function applyCatalogPrice(store: BudgetStore, item: CatalogResource, synced: CatalogSync[]): BudgetStore {
  const { name, uom, code } = item;
  return {
    ...store,
    // La revisión periódica pudo ver ese cambio antes de que llegara esta respuesta: no es de otra persona.
    remote: Object.fromEntries(
      Object.entries(store.remote).filter(([id, theirs]) => !synced.some((s) => s.id === id && s.to === theirs?.updatedAt))
    ),
    budgets: store.budgets.map((b) => {
      const moved = synced.find((s) => s.id === b.id);
      if (!moved || !store.dirty[b.id] || moved.from !== b.updatedAt) return b;
      return {
        ...b,
        updatedAt: moved.to,
        sections: b.sections.map((sec) => ({
          ...sec,
          items: sec.items.map((it) => ({
            ...it,
            components: (it.components || []).map((c) =>
              c.catalogItemId === item.id ? { ...c, unitCost: moved.unitCost, name, uom, code } : c
            ),
          })),
        })),
      };
    }),
  };
}
