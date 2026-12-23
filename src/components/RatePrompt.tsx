import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { Modal, Notice } from './Modal';
import { NO_RATES, convert } from '../lib/currency';
import { formatMoney } from '../lib/pricing';
import type { RateQuestion } from '../lib/useRates';
import type { FxRates } from '../types/revisions';

const BASE = NO_RATES.base;

/** Pide los tipos de cambio que faltan para convertir un precio. Quedan guardados para todo el equipo. */
export function RatePrompt({ missing, onSave, onCancel }: RateQuestion) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const form = useId();
  const first = useRef<HTMLInputElement>(null);

  // La ventana enfoca su panel al abrirse; este efecto corre después.
  useEffect(() => first.current?.focus(), []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSave(Object.fromEntries(missing.map((code) => [code, Number(draft[code])])));
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'No se pudo guardar.');
      setBusy(false);
    }
  };

  return (
    <Modal
      icon={ArrowLeftRight}
      eyebrow="Cambio de moneda"
      title={missing.length === 1 ? `Falta el tipo de cambio de ${missing[0]}` : `Faltan los tipos de cambio de ${missing.join(' y ')}`}
      busy={busy}
      onClose={onCancel}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={busy} className="btn btn-ghost">
            Cancelar
          </button>
          <button type="submit" form={form} disabled={busy} className="btn btn-accent">
            {busy ? 'Guardando…' : 'Guardar y seguir'}
          </button>
        </div>
      }
    >
      <p className="text-sm text-slate-600">
        Sin eso no puedo convertir los precios. Queda guardado para todo el equipo y se cambia en Cartera.
      </p>
      <form id={form} onSubmit={submit} className="card space-y-4 p-4 sm:p-5">
        {missing.map((code, idx) => {
          const rate = Number(draft[code]);
          return (
            <div key={code}>
              <label className="flex items-center gap-3 text-sm text-slate-700">
                <span className="shrink-0 font-semibold text-slate-900">1 {code} =</span>
                <input
                  ref={idx === 0 ? first : undefined}
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  required
                  disabled={busy}
                  value={draft[code] ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, [code]: e.target.value }))}
                  className="field num min-w-0 flex-1 text-right"
                />
                {BASE}
              </label>
              {/* Para notar a tiempo un cero de más o el tipo de cambio al revés. */}
              <p className="mt-1.5 min-h-4 text-right text-xs text-slate-600">
                {rate > 0 && `${formatMoney(100, code)} serían ${formatMoney(100 * rate, BASE)}`}
              </p>
            </div>
          );
        })}
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Modal>
  );
}

/** «≈ $407.00» junto a un precio que está en otra moneda. Nada si es la misma o falta el tipo de cambio. */
export function Equivalent({ value, from, to, fx }: { value: number; from: string; to: string; fx: FxRates }) {
  const converted = from === to ? null : convert(value, from, to, fx);
  if (converted === null) return null;
  return <div className="num text-xs text-slate-600">≈ {formatMoney(converted, to)}</div>;
}
