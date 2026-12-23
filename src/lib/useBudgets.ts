import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { SIGNED_IN_EVENT, api, conflictOf, session } from './api';
import * as store from './budgetStore';
import type { Budget, CatalogResource, CatalogSync, ComputedBudget } from '../types/budget';

const CHECK_EVERY_MS = 45_000;
/** Al volver a la pestaña llegan varios eventos juntos: con uno basta. */
const MIN_GAP_MS = 4_000;

interface Options {
  /** Mensaje breve en pantalla. */
  notify: (message: string) => void;
  activeId: string | null;
  /** Correo de la sesión, para distinguir a otra persona de otra pestaña propia. */
  me?: string;
}

const messageOf = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Presupuestos en pantalla, guardado con aviso de edición simultánea y revisión periódica de lo que cambian otros. */
export function useBudgets({ notify, activeId, me }: Options) {
  const [state, setState] = useState(store.EMPTY_STORE);
  const [saving, setSaving] = useState(false);
  /** Presupuesto cuyo conflicto se está resolviendo en pantalla. */
  const [conflictId, setConflictId] = useState<string | null>(null);

  // La copia en ref es la que leen las respuestas del servidor, que llegan fuera del ciclo de React.
  const live = useRef(state);
  const context = useRef({ notify, activeId, me });
  useEffect(() => {
    context.current = { notify, activeId, me };
  });

  const update = useCallback((change: (s: store.BudgetStore) => store.BudgetStore) => {
    live.current = change(live.current);
    setState(live.current);
  }, []);

  /** Como update, pero para respuestas del servidor: pinta de inmediato para que nadie siga editando sobre lo anterior. */
  const updateNow = useCallback(
    (change: (s: store.BudgetStore) => store.BudgetStore) => flushSync(() => update(change)),
    [update]
  );

  const load = useCallback(async () => {
    const budgets = await api.listBudgets();
    updateNow((s) => store.load(s, budgets));
    return budgets;
  }, [updateNow]);

  const busy = useRef(false);

  /**
   * Guarda y devuelve lo guardado, o null si no se pudo. Con `over` reemplaza a sabiendas esa versión de otra persona,
   * que queda en Revisiones.
   */
  const save = useCallback(
    async (budget: Budget, over?: string): Promise<ComputedBudget | null> => {
      busy.current = true;
      setSaving(true);
      try {
        const saved = over
          ? await api.saveBudget({ ...budget, updatedAt: over }, { keepPrevious: true })
          : await api.saveBudget(budget);
        updateNow((s) => store.settle(s, budget, saved));
        setConflictId(null);
        return saved;
      } catch (err) {
        const found = conflictOf(err);
        if (found) {
          updateNow((s) => store.conflict(s, budget.id, found.current));
          setConflictId(budget.id);
        } else {
          context.current.notify(messageOf(err, 'No se pudo guardar.'));
        }
        return null;
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
    [updateNow]
  );

  /** Guarda un presupuesto nuevo (o, con el mismo id, uno que alguien eliminó) y lo deja en pantalla. */
  const create = useCallback(
    async (budget: Budget): Promise<ComputedBudget> => {
      busy.current = true;
      setSaving(true);
      try {
        const saved = await api.createBudget(budget);
        updateNow((s) => store.adopt(s, saved));
        return saved;
      } finally {
        busy.current = false;
        setSaving(false);
      }
    },
    [updateNow]
  );

  /**
   * Una acción sobre lo guardado (congelar, compartir, restaurar) se rechazó porque alguien más guardó. Pone al día la
   * pantalla y devuelve qué decirle a la persona, o null si el error era otro.
   */
  const reconcile = useCallback(
    (budgetId: string, err: unknown): string | null => {
      const found = conflictOf(err);
      if (!found) return null;
      const { current } = found;
      if (live.current.dirty[budgetId]) {
        updateNow((s) => store.conflict(s, budgetId, current));
        setConflictId(budgetId);
        return 'Alguien más guardó cambios en este presupuesto.';
      }
      updateNow((s) => (current ? store.adopt(s, current) : store.remove(s, budgetId)));
      return current
        ? `${current.updatedByName || 'Alguien más'} acaba de guardar cambios. Ya ves su versión: revísala y vuelve a intentarlo.`
        : 'Alguien eliminó este presupuesto.';
    },
    [updateNow]
  );

  const lastCheck = useRef(0);
  const check = useCallback(async () => {
    if (document.visibilityState !== 'visible' || busy.current || Date.now() - lastCheck.current < MIN_GAP_MS) return;
    if (session.expired) return; // se retoma cuando alguien vuelva a entrar
    if (live.current === store.EMPTY_STORE) return; // aún no carga la primera lista
    lastCheck.current = Date.now();
    const before = new Set(live.current.budgets.map((b) => b.id));
    try {
      const versions = await api.budgetVersions();
      const local = new Map(live.current.budgets.map((b) => [b.id, b]));
      const changed = Object.keys(versions).filter((id) => local.get(id)?.updatedAt !== versions[id]);
      // Solo cuentan como eliminados los que ya estaban aquí al preguntar: uno recién creado aún no viene en la respuesta.
      const gone = [...before].filter((id) => !(id in versions) && local.has(id));
      const fresh =
        changed.length > 4
          ? (await api.listBudgets()).filter((b) => changed.includes(b.id))
          : await Promise.all(changed.map((id) => api.getBudget(id)));
      if (!fresh.length && !gone.length) return;

      const previous = live.current;
      updateNow((s) => store.receive(s, fresh, gone));
      const { notify: say, activeId: open, me: mine } = context.current;
      const shown = previous.budgets.find((b) => b.id === open);
      if (!shown || previous.dirty[shown.id]) return; // con cambios sin guardar avisa la franja, no un mensaje breve
      const next = live.current.budgets.find((b) => b.id === open);
      if (!next) say(`Alguien eliminó «${shown.title}».`);
      else if (next !== shown) {
        const other = next.updatedByName && next.updatedBy !== mine ? next.updatedByName : '';
        say(other ? `${other} actualizó este presupuesto. Ya ves su versión.` : 'Este presupuesto se actualizó desde otra sesión.');
      }
    } catch {
      /* sin conexión o sesión vencida: se intenta en la siguiente vuelta */
    }
  }, [updateNow]);

  useEffect(() => {
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    window.addEventListener('focus', check);
    window.addEventListener(SIGNED_IN_EVENT, check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener(SIGNED_IN_EVENT, check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [check]);

  return {
    ...state,
    saving,
    conflictId,
    setConflictId,
    load,
    save,
    create,
    reconcile,
    /** Cambia un presupuesto a partir de como esté en ese momento: sirve también después de esperar una respuesta. */
    edit: useCallback(
      (id: string, change: (now: Budget) => Budget) =>
        update((s) => {
          const now = s.budgets.find((b) => b.id === id);
          return now ? store.edit(s, change(now)) : s;
        }),
      [update]
    ),
    adopt: useCallback((saved: ComputedBudget) => updateNow((s) => store.adopt(s, saved)), [updateNow]),
    remove: useCallback((id: string) => updateNow((s) => store.remove(s, id)), [updateNow]),
    applyCatalogPrice: useCallback(
      (item: CatalogResource, synced: CatalogSync[]) => updateNow((s) => store.applyCatalogPrice(s, item, synced)),
      [updateNow]
    ),
  };
}
