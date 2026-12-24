import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, PackagePlus, Pencil } from 'lucide-react';
import { Modal, Notice } from './Modal';
import { ResourceFields } from './ResourceFields';
import { PREVIEW_MODE, api } from '../lib/api';
import { convert, currencyOf, missingRates } from '../lib/currency';
import {
  allChosen,
  choose,
  chosenRows,
  describeChoice,
  describeSaved,
  draftOf,
  firstProblem,
  groupOf,
  rowsFrom,
  toggleAll,
  type IntakeDefaults,
  type IntakeDraft,
  type IntakeGroup,
  type IntakeRow,
} from '../lib/intake';
import { CATEGORY_META, formatMoney } from '../lib/pricing';
import type { Rates } from '../lib/useRates';
import type { CatalogResource } from '../types/budget';
import type { Intake, IntakeDoc } from '../types/intake';
import type { FxRates } from '../types/revisions';

interface IntakeModalProps {
  doc: { id: string; title: string };
  rates: Rates;
  /** Recibe el catálogo ya con los cambios. */
  onSaved: (catalog: CatalogResource[], message: string) => void;
  onClose: () => void;
}

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : 'No se pudo completar.');

/** Lo que pide una decisión va primero. */
const GROUPS: { id: Exclude<IntakeGroup, 'equal'>; title: string; hint: string; all?: string }[] = [
  {
    id: 'similar',
    title: 'Se parecen a uno que ya tienes',
    hint: 'Di si es el mismo, y se actualiza su precio, o si es otro, y se agrega aparte. Si no eliges, no se guarda.',
  },
  {
    id: 'price',
    title: 'Ya los tienes, con otro precio',
    hint: 'Elige cuáles se ponen al precio de este documento. Los presupuestos que ya los usan no cambian.',
    all: 'Actualizar todos',
  },
  { id: 'new', title: 'Nuevos', hint: 'No hay nada parecido en tu catálogo. Quita los que no te sirvan.', all: 'Marcar todos' },
];

/** Los insumos de un documento de la Memoria frente a los del catálogo: se revisan, se corrigen y se eligen antes de guardar. */
export function IntakeModal({ doc, rates, onSaved, onClose }: IntakeModalProps) {
  const [found, setFound] = useState<Intake | null>(null);
  const [rows, setRows] = useState<IntakeRow[]>([]);
  const [all, setAll] = useState<IntakeDefaults>({ supplier: '', percent: 100 });
  const [editing, setEditing] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { fx } = rates;

  const load = useCallback(async () => {
    setError('');
    try {
      const next = await api.docInputs(doc.id);
      setFound(next);
      setRows(rowsFrom(next));
      setAll({ supplier: next.supplier, percent: 100 });
    } catch (err) {
      setError(messageOf(err));
    }
  }, [doc.id]);

  useEffect(() => {
    load();
  }, [load]);

  const groups = useMemo(() => {
    const by: Record<IntakeGroup, IntakeRow[]> = { similar: [], price: [], new: [], equal: [] };
    if (found) rows.forEach((row) => by[groupOf(row.input, found.doc, all.percent, fx)].push(row));
    return by;
  }, [found, rows, all.percent, fx]);

  const pending = [...groups.similar, ...groups.price, ...groups.new];
  const chosen = chosenRows(pending);

  const change = (next: IntakeRow[]) => {
    const byKey = new Map(next.map((row) => [row.key, row]));
    setRows((prev) => prev.map((row) => byKey.get(row.key) ?? row));
    setTouched(true);
    setError('');
  };

  const close = () => {
    if (touched && !window.confirm('¿Cerrar sin guardar? Se pierde lo que marcaste y corregiste.')) return;
    onClose();
  };

  const save = async () => {
    if (!found) return;
    const problem = firstProblem(chosen, found.doc, all);
    if (problem) {
      setError(problem.message);
      setEditing(problem.key);
      requestAnimationFrame(() => document.getElementById(`insumo-${problem.key}`)?.scrollIntoView({ block: 'center' }));
      return;
    }
    setBusy(true);
    setError('');
    try {
      onSaved(await api.saveCatalogItems(chosen.map((row) => draftOf(row, found.doc, all))), describeSaved(chosen));
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  };

  const fromPrice = rows.filter((row) => row.input.basis === 'price').length;
  const missing = found
    ? missingRates([currencyOf(found.doc), ...rows.flatMap(({ input }) => (input.match ? [currencyOf(input.match.item)] : []))], fx)
    : [];

  return (
    <Modal
      icon={PackagePlus}
      eyebrow="Insumos para el catálogo"
      title={doc.title}
      busy={busy}
      onClose={close}
      footer={
        <div className="space-y-3">
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {PREVIEW_MODE && <span className="mr-auto text-xs text-slate-600">En la vista previa no se guarda.</span>}
            <button type="button" onClick={close} disabled={busy} className="btn btn-ghost">
              {pending.length && !PREVIEW_MODE ? 'Ahora no' : 'Cerrar'}
            </button>
            {!PREVIEW_MODE && pending.length > 0 && (
              <button type="button" onClick={save} disabled={busy || !chosen.length} className="btn btn-primary">
                {busy ? 'Guardando…' : describeChoice(chosen) || 'Nada marcado'}
              </button>
            )}
          </div>
        </div>
      }
    >
      {!found && !error && <p className="py-8 text-center text-sm text-slate-600">Comparando con tu catálogo…</p>}
      {!found && error && (
        <div className="text-center">
          <button type="button" onClick={load} className="btn btn-soft">
            Reintentar
          </button>
        </div>
      )}

      {found && rows.length === 0 && (
        <Notice tone="info">Este documento no trae ningún precio, así que no hay insumos que agregar.</Notice>
      )}
      {found && rows.length > 0 && pending.length === 0 && (
        <Notice tone="ok">Todo lo que trae este documento ya está en tu catálogo, con el mismo precio.</Notice>
      )}

      {found && pending.length > 0 && (
        <>
          <p className="px-1 text-sm text-slate-700">
            {rows.length === 1 ? 'El insumo con precio' : `Los ${rows.length} insumos con precio`} de este documento, comparados
            con tu catálogo. Nada se guarda hasta que lo confirmes.
            {found.unpriced > 0 &&
              (found.unpriced === 1
                ? ' Hay un renglón sin precio que no aparece aquí.'
                : ` Hay ${found.unpriced} renglones sin precio que no aparecen aquí.`)}
          </p>

          {missing.length > 0 && (
            <Notice tone="info">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="min-w-0 flex-1 basis-60">
                  Parte de tu catálogo está en {missing.join(' y ')}. Con su tipo de cambio se pueden comparar los precios.
                </span>
                {!PREVIEW_MODE && (
                  <button type="button" onClick={() => rates.ready(currencyOf(found.doc), ...missing)} className="btn btn-soft btn-sm">
                    Poner tipo de cambio
                  </button>
                )}
              </div>
            </Notice>
          )}

          <div className="card grid gap-3 p-4 sm:grid-cols-2">
            <label className={fromPrice ? '' : 'sm:col-span-2'}>
              <span className="label">Proveedor de los nuevos</span>
              <input
                value={all.supplier}
                onChange={(e) => {
                  setAll({ ...all, supplier: e.target.value });
                  setTouched(true);
                }}
                placeholder="Quién te los vende"
                className="field"
              />
            </label>
            {fromPrice > 0 && (
              <label>
                <span className="label">Costo que se guarda</span>
                <span className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="number"
                    min="1"
                    step="any"
                    inputMode="decimal"
                    value={all.percent || ''}
                    onChange={(e) => {
                      setAll({ ...all, percent: parseFloat(e.target.value) || 0 });
                      setTouched(true);
                    }}
                    className="field num w-20 text-right"
                  />
                  % del precio
                </span>
              </label>
            )}
            {fromPrice > 0 && (
              <p className="text-xs text-slate-600 sm:col-span-2">
                {fromPrice === rows.length ? 'Este documento' : 'Parte de este documento'} trae precios de venta, no costos. Si es
                lo que te cobran a ti, déjalo en 100 %. Si es una cotización tuya, pon qué parte del precio es costo.
              </p>
            )}
          </div>

          {GROUPS.map(({ id, title, hint, all: markAll }) => {
            const group = groups[id];
            if (!group.length) return null;
            return (
              <section key={id} aria-label={title} className="space-y-2.5">
                <div className="flex items-end justify-between gap-3 px-1">
                  <div className="min-w-0">
                    <h4 className="text-sm font-semibold text-slate-900">
                      {title} <span className="num font-normal text-slate-600">({group.length})</span>
                    </h4>
                    <p className="mt-0.5 text-xs text-slate-600">{hint}</p>
                  </div>
                  {markAll && group.length > 1 && (
                    <button type="button" onClick={() => change(toggleAll(group))} className="btn btn-ghost btn-sm -mr-2">
                      {allChosen(group) ? 'Quitar todos' : markAll}
                    </button>
                  )}
                </div>
                <ul className="space-y-2.5">
                  {group.map((row) => (
                    <InputRow
                      key={row.key}
                      row={row}
                      group={id}
                      doc={found.doc}
                      all={all}
                      fx={fx}
                      editing={editing === row.key}
                      onEdit={() => setEditing(editing === row.key ? '' : row.key)}
                      onChange={(next) => change([next])}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}

      {groups.equal.length > 0 && (
        <details className="px-1 text-sm text-slate-700">
          <summary className="cursor-pointer py-1 font-semibold text-slate-900">
            Ya los tienes igual <span className="num font-normal text-slate-600">({groups.equal.length})</span>
          </summary>
          <ul className="mt-1 space-y-1 text-xs">
            {groups.equal.map(({ key, input }) => (
              <li key={key}>
                {input.match?.item.name} ·{' '}
                <span className="num">{input.match && formatMoney(input.match.item.unitCost, currencyOf(input.match.item))}</span> por{' '}
                {input.match?.item.uom}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Modal>
  );
}

interface InputRowProps {
  row: IntakeRow;
  group: Exclude<IntakeGroup, 'equal'>;
  doc: IntakeDoc;
  all: IntakeDefaults;
  fx: FxRates;
  editing: boolean;
  onEdit: () => void;
  onChange: (row: IntakeRow) => void;
}

/** Un insumo: en relieve si se va a guardar, hundido si se queda fuera. */
function InputRow({ row, group, doc, all, fx, editing, onEdit, onChange }: InputRowProps) {
  const { input, edits } = row;
  const draft = draftOf(row, doc, all);
  const name = edits.name ?? input.name;
  const summary = (
    <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:justify-between sm:gap-4">
      <span className="min-w-0">
        <span className="block text-sm font-semibold break-words text-slate-900">{name || 'Sin nombre'}</span>
        <span className="mt-0.5 block text-xs text-slate-600">
          {[draft.code, CATEGORY_META[draft.category].short, input.uses > 1 && `viene ${input.uses} veces`].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="shrink-0 text-xs text-slate-600 sm:text-right">
        <span className="num text-sm font-bold text-slate-900 sm:block">{formatMoney(draft.unitCost, draft.currency)}</span> por{' '}
        {draft.uom}
      </span>
    </span>
  );

  return (
    <li id={`insumo-${row.key}`} className={`p-3 sm:p-4 ${row.include ? 'tile' : 'well'}`}>
      <div className="flex items-start gap-1">
        {group === 'new' ? (
          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={row.include}
              onChange={(e) => onChange({ ...row, include: e.target.checked })}
              className="mt-0.5 h-4 w-4 shrink-0 accent-sky-600"
            />
            {summary}
          </label>
        ) : (
          summary
        )}
        <button
          type="button"
          onClick={onEdit}
          aria-expanded={editing}
          aria-label={`Editar ${name}`}
          title="Editar"
          className="icon-btn -mt-1.5 text-slate-600"
        >
          <Pencil className="h-4 w-4" />
        </button>
      </div>

      {input.costRange && (
        <p className={`mt-2 text-xs text-amber-800 ${group === 'new' ? 'pl-7' : ''}`}>
          Viene con precios de {input.costRange.map((cost) => formatMoney(cost, currencyOf(doc))).join(' a ')}: se propone el más
          repetido.
        </p>
      )}
      {group === 'new' && input.uom === 'lote' && (
        <p className="mt-2 pl-7 text-xs text-amber-800">
          Es un precio por lote de ese proyecto: agrégalo solo si lo vas a repetir.
        </p>
      )}
      {group !== 'new' && <Compared row={row} group={group} fx={fx} draft={draft} onChange={onChange} />}
      {editing && (
        <div className="mt-3 border-t border-slate-200 pt-3">
          <ResourceFields
            value={draft}
            onChange={(change) => onChange({ ...row, include: true, edits: { ...edits, ...change } })}
          />
        </div>
      )}
    </li>
  );
}

/** El insumo del catálogo con el que se compara, cuánto cambia el precio y qué hacer. */
function Compared({
  row,
  group,
  fx,
  draft: { unitCost: cost, currency },
  onChange,
}: Pick<InputRowProps, 'row' | 'fx' | 'onChange'> & { group: 'similar' | 'price'; draft: IntakeDraft }) {
  if (!row.input.match) return null;
  const { item, comparable } = row.input.match;
  const from = currencyOf(item);
  const sameName = item.name.toLowerCase() === row.input.name.toLowerCase();
  const listed = convert(item.unitCost, from, currency, fx);
  const percent = listed ? ((cost - listed) / listed) * 100 : 0;
  const [update, add] = group === 'similar' && comparable ? ['Es el mismo', 'Es otro'] : ['Actualizar precio', 'Agregar aparte'];
  return (
    <div className="mt-2.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
      <p className="min-w-0 text-xs text-slate-700">
        {sameName ? 'En tu catálogo' : group === 'similar' ? 'Se parece a ' : 'En tu catálogo, '}
        {!sameName && <strong className="font-semibold text-slate-900">{item.name}</strong>}:{' '}
        <span className="num">{formatMoney(item.unitCost, from)}</span> por {item.uom}
        {from !== currency && listed !== null && <span className="num"> (≈&nbsp;{formatMoney(listed, currency)})</span>}
        {!comparable && '. Está por otra unidad, así que su precio no se puede tomar'}
        {comparable && Math.abs(percent) >= 0.5 && (
          <strong className="font-semibold text-slate-900">
            {' '}
            · {percent > 0 ? 'sube' : 'baja'}&nbsp;{Math.abs(percent).toFixed(Math.abs(percent) < 10 ? 1 : 0)}&nbsp;%
          </strong>
        )}
        .
      </p>
      <div className="flex shrink-0 gap-2" role="group" aria-label={`Qué hacer con ${row.input.name}`}>
        {(comparable ? (['update', 'add'] as const) : (['add'] as const)).map((mode) => {
          const chosen = row.include && row.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              aria-pressed={chosen}
              onClick={() => onChange(choose(row, mode))}
              className={`btn btn-sm ${chosen ? 'btn-primary' : 'btn-soft'}`}
            >
              {chosen && <Check className="h-3.5 w-3.5" />}
              {mode === 'update' ? update : add}
            </button>
          );
        })}
      </div>
    </div>
  );
}
