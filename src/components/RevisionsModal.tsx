import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeft, GitCompare, History, Lock, RotateCcw } from 'lucide-react';
import { BudgetDiffView } from './BudgetDiffView';
import { Modal, Notice } from './Modal';
import { PREVIEW_MODE, api } from '../lib/api';
import { compareBudgets } from '../lib/compare';
import { formatWhen } from '../lib/dates';
import { STATUS_META, computeBudget, formatMoney, formatQty } from '../lib/pricing';
import type { Budget, ComputedBudget } from '../types/budget';
import type { Revision, RevisionDetail } from '../types/revisions';

interface RevisionsModalProps {
  /** Lo que está en pantalla, con o sin cambios sin guardar. */
  budget: Budget;
  dirty: boolean;
  /** Guarda lo que está en pantalla; null si no se pudo. */
  onSave: () => Promise<ComputedBudget | null>;
  onRestored: (restored: ComputedBudget) => void;
  /** Si el error es porque alguien más guardó, pone al día la pantalla y devuelve qué decir. */
  reconcile: (err: unknown) => string | null;
  onClose: () => void;
}

const nameOf = (rev: Revision) => (rev.label ? `Revisión ${rev.number} · ${rev.label}` : `Revisión ${rev.number}`);

/** Versiones congeladas de un presupuesto: crear, comparar y volver a una. */
export function RevisionsModal({ budget, dirty, onSave, onRestored, reconcile, onClose }: RevisionsModalProps) {
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [comparing, setComparing] = useState<{ from: RevisionDetail; to: RevisionDetail | null } | null>(null);

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setDone('');
    try {
      await task();
    } catch (err) {
      setError(reconcile(err) ?? (err instanceof Error ? err.message : 'No se pudo completar.'));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let current = true;
    api
      .listRevisions(budget.id)
      .then((list) => current && setRevisions(list))
      .catch((err) => current && setError(err instanceof Error ? err.message : 'No se pudieron cargar las revisiones.'));
    return () => {
      current = false;
    };
  }, [budget.id]);

  const freeze = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const version = dirty ? (await onSave())?.updatedAt : budget.updatedAt;
      if (!version) return;
      const list = await api.createRevision(budget.id, version, label);
      setRevisions(list);
      setLabel('');
      setDone(`Listo: ${nameOf(list[0])}.`);
    });
  };

  const restore = (rev: Revision) => {
    const kept = dirty ? 'Lo que tienes ahora, con tus cambios sin guardar, queda' : 'Lo que hay ahora queda';
    if (!window.confirm(`¿Volver a la revisión ${rev.number}? ${kept} como otra revisión.`)) return;
    run(async () => {
      const version = dirty ? (await onSave())?.updatedAt : budget.updatedAt;
      if (!version) return;
      const { budget: restored, revisions: list } = await api.restoreRevision(budget.id, rev.id, version);
      onRestored(restored);
      setRevisions(list);
      setComparing(null);
      setDone(`El presupuesto volvió a la revisión ${rev.number}. Lo que había quedó como la revisión ${list[0].number}.`);
    });
  };

  const compare = (fromId: string, toId = '') =>
    run(async () => {
      const [from, to] = await Promise.all([
        comparing?.from.id === fromId ? comparing.from : api.getRevision(budget.id, fromId),
        toId ? api.getRevision(budget.id, toId) : null,
      ]);
      setComparing({ from, to });
    });

  const diff = useMemo(
    () => comparing && compareBudgets(comparing.from.budget, comparing.to?.budget ?? computeBudget(budget)),
    [comparing, budget]
  );

  return (
    <Modal icon={History} eyebrow={budget.code} title="Revisiones" busy={busy} onClose={onClose}>
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="ok">{done}</Notice>}

      {comparing && diff ? (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <button type="button" onClick={() => setComparing(null)} className="btn btn-soft btn-sm">
              <ArrowLeft className="h-3.5 w-3.5" />
              Todas las revisiones
            </button>
            <label className="flex min-w-0 items-center gap-2 text-xs text-slate-600">
              Comparar con
              <select
                value={comparing.to?.id ?? ''}
                onChange={(e) => compare(comparing.from.id, e.target.value)}
                disabled={busy}
                className="field field-sm w-auto max-w-56 bg-white"
              >
                <option value="">Lo que hay ahora</option>
                {(revisions ?? [])
                  .filter((r) => r.id !== comparing.from.id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {nameOf(r)}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <p className="text-sm text-slate-600">
            De <strong className="text-slate-900">{nameOf(comparing.from)}</strong>, {formatWhen(comparing.from.createdAt)}, a{' '}
            <strong className="text-slate-900">{comparing.to ? nameOf(comparing.to) : 'lo que hay ahora'}</strong>
            {comparing.to ? `, ${formatWhen(comparing.to.createdAt)}` : dirty ? ', con tus cambios sin guardar' : ''}.
          </p>
          <BudgetDiffView
            diff={diff}
            beforeLabel={`Revisión ${comparing.from.number}`}
            afterLabel={comparing.to ? `Revisión ${comparing.to.number}` : 'Ahora'}
          />
          {!PREVIEW_MODE && (
            <button type="button" onClick={() => restore(comparing.from)} disabled={busy} className="btn btn-soft">
              <RotateCcw className="h-4 w-4" />
              Volver a la revisión {comparing.from.number}
            </button>
          )}
        </>
      ) : (
        <>
          {!PREVIEW_MODE && (
            <form onSubmit={freeze} className="card p-4 sm:p-5">
              <label htmlFor="revision-label" className="text-sm font-semibold text-slate-900">
                Congelar como está ahora
              </label>
              <p className="mt-0.5 text-xs text-slate-500">
                Guarda una copia fija, con sus precios y totales, para compararla o volver a ella después.
              </p>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <input
                  id="revision-label"
                  type="text"
                  value={label}
                  maxLength={120}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Nombre, por ejemplo: Primera propuesta"
                  className="field min-w-0 flex-1"
                />
                <button type="submit" disabled={busy} className="btn btn-accent">
                  <Lock className="h-4 w-4" />
                  {dirty ? 'Guardar y congelar' : 'Congelar'}
                </button>
              </div>
            </form>
          )}

          {!revisions ? (
            !error && <p className="py-6 text-center text-sm text-slate-500">Cargando revisiones…</p>
          ) : revisions.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">Este presupuesto aún no tiene revisiones.</p>
          ) : (
            <ul className="space-y-3">
              {revisions.map((rev) => (
                <li key={rev.id} className="card p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-60">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900">
                        <span className="break-words">{nameOf(rev)}</span>
                        {rev.reason !== 'manual' && (
                          <span className="chip bg-slate-100 text-slate-600" title="La guardó ARCA antes de un cambio o al compartir">
                            Automática
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {[formatWhen(rev.createdAt), rev.createdByName, STATUS_META[rev.status]?.label].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <div className="sm:text-right">
                      <div className="num text-sm font-bold text-slate-900">{formatMoney(rev.grandTotal, rev.currency)}</div>
                      <div className="num mt-0.5 text-xs text-slate-500">
                        {rev.itemCount} {rev.itemCount === 1 ? 'partida' : 'partidas'} · margen {formatQty(rev.marginPct, 1)}%
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => compare(rev.id)} disabled={busy} className="btn btn-soft btn-sm">
                      <GitCompare className="h-3.5 w-3.5" />
                      Comparar
                    </button>
                    {!PREVIEW_MODE && (
                      <button type="button" onClick={() => restore(rev)} disabled={busy} className="btn btn-soft btn-sm">
                        <RotateCcw className="h-3.5 w-3.5" />
                        Volver a esta
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}
