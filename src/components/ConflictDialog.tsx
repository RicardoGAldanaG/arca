import { useMemo } from 'react';
import { Copy, Replace, RotateCcw, Trash2, UserCheck, Users, type LucideIcon } from 'lucide-react';
import { BudgetDiffView } from './BudgetDiffView';
import { Modal } from './Modal';
import { PREVIEW_MODE } from '../lib/api';
import { compareBudgets } from '../lib/compare';
import { formatWhen } from '../lib/dates';
import { computeBudget } from '../lib/pricing';
import type { Budget, ComputedBudget } from '../types/budget';

interface ConflictDialogProps {
  mine: Budget;
  /** Lo que guardó la otra persona; null si eliminó el presupuesto. */
  theirs: ComputedBudget | null;
  busy: boolean;
  /** Guarda la mía encima; la otra queda en Revisiones. */
  onReplace: () => void;
  /** Guarda la mía como otro presupuesto y deja este con la otra versión. */
  onSaveCopy: () => void;
  onTakeTheirs: () => void;
  /** El presupuesto se eliminó: guardarlo otra vez o dejarlo ir. */
  onSaveAgain: () => void;
  onDiscard: () => void;
  onClose: () => void;
}

function Choice({ icon: Icon, title, detail, disabled, onClick }: { icon: LucideIcon; title: string; detail: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="tile card-hover flex cursor-pointer items-start gap-3 p-4 text-left disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-900">{title}</span>
        <span className="mt-0.5 block text-xs text-slate-500">{detail}</span>
      </span>
    </button>
  );
}

/** Dos personas editaron el mismo presupuesto: muestra en qué difieren y deja elegir, sin perder nada a escondidas. */
export function ConflictDialog({
  mine,
  theirs,
  busy,
  onReplace,
  onSaveCopy,
  onTakeTheirs,
  onSaveAgain,
  onDiscard,
  onClose,
}: ConflictDialogProps) {
  const diff = useMemo(() => (theirs ? compareBudgets(theirs, computeBudget(mine)) : null), [theirs, mine]);

  if (!theirs || !diff) {
    return (
      <Modal
        icon={Users}
        eyebrow={mine.code}
        title="Alguien eliminó este presupuesto"
        busy={busy}
        onClose={onClose}
        footer={
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice icon={RotateCcw} title="Guardarlo de nuevo" detail="Vuelve a la lista con tus cambios." disabled={busy} onClick={onSaveAgain} />
            <Choice
              icon={Trash2}
              title="Descartarlo"
              detail="Se pierde lo que tienes en pantalla."
              disabled={busy}
              onClick={() => window.confirm(`¿Descartar «${mine.title}» con tus cambios sin guardar?`) && onDiscard()}
            />
          </div>
        }
      >
        <p className="text-sm text-slate-600">
          Lo eliminaron mientras lo editabas. Lo que tienes en pantalla sigue aquí, pero no está guardado en ningún lado. Sus
          revisiones y enlaces para clientes también se eliminaron.
        </p>
      </Modal>
    );
  }

  const name = theirs.updatedByName || '';
  const first = name.split(' ')[0];
  const theirVersion = first ? `La de ${first}` : 'La otra';
  const when = formatWhen(theirs.updatedAt);

  return (
    <Modal
      icon={Users}
      eyebrow={mine.code}
      title={`${name || 'Alguien más'} guardó cambios en este presupuesto`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <div className={PREVIEW_MODE ? '' : 'grid gap-3 sm:grid-cols-3'}>
            {!PREVIEW_MODE && (
              <>
                <Choice
                  icon={Replace}
                  title="Guardar la mía"
                  detail={`${theirVersion} queda en Revisiones, por si hay que volver.`}
                  disabled={busy}
                  onClick={onReplace}
                />
                <Choice
                  icon={Copy}
                  title="Guardar la mía aparte"
                  detail={`Crea una copia con tus cambios. Aquí se queda ${theirVersion.toLowerCase().replace(first.toLowerCase(), first)}.`}
                  disabled={busy}
                  onClick={onSaveCopy}
                />
              </>
            )}
            <Choice
              icon={UserCheck}
              title={first ? `Quedarme con la de ${first}` : 'Quedarme con la otra'}
              detail="Se descartan tus cambios sin guardar."
              disabled={busy}
              onClick={() => (diff.same || window.confirm('Se descartan tus cambios sin guardar. ¿Continuar?')) && onTakeTheirs()}
            />
          </div>
          <div className="mt-3 text-center">
            <button type="button" onClick={onClose} disabled={busy} className="btn btn-ghost btn-sm">
              Decidir después y seguir editando
            </button>
          </div>
        </>
      }
    >
      <p className="text-sm text-slate-600">
        {theirs.updatedVia === 'catalog'
          ? `Actualizó precios desde el catálogo${when ? ` ${when}` : ''}, después de que abriste el presupuesto.`
          : `Guardó${when ? ` ${when}` : ''}, después de que lo abriste.`}{' '}
        Tus cambios siguen aquí, sin guardar. Esto es lo que difiere:
      </p>
      <BudgetDiffView diff={diff} beforeLabel={theirVersion} afterLabel="La tuya" />
    </Modal>
  );
}
