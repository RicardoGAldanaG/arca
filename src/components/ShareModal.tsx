import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Building2, Check, Copy, ExternalLink, Link2, RefreshCw, Unlink } from 'lucide-react';
import { Modal, Notice } from './Modal';
import { PREVIEW_MODE, api } from '../lib/api';
import { formatDay, formatWhen } from '../lib/dates';
import type { CompanyProfile, ComputedBudget } from '../types/budget';
import type { QuoteShare, ShareDays } from '../types/revisions';

interface ShareModalProps {
  budget: ComputedBudget;
  dirty: boolean;
  company: CompanyProfile;
  /** Los datos de la empresa siguen siendo los de ejemplo. */
  sampleCompany: boolean;
  onEditCompany: () => void;
  /** Guarda lo que está en pantalla; null si no se pudo. */
  onSave: () => Promise<ComputedBudget | null>;
  /** Si el error es porque alguien más guardó, pone al día la pantalla y devuelve qué decir. */
  reconcile: (err: unknown) => string | null;
  onClose: () => void;
}

const DAYS: ShareDays[] = [7, 30, 90];

function viewsText(share: QuoteShare): string {
  if (!share.viewCount) return 'Nadie lo ha abierto todavía';
  return `Abierto ${share.viewCount === 1 ? 'una vez' : `${share.viewCount} veces`}, la última ${formatWhen(share.lastViewedAt)}`;
}

/** Enlaces de solo lectura para clientes: crear, copiar, actualizar y desactivar. */
export function ShareModal({
  budget,
  dirty,
  company,
  sampleCompany,
  onEditCompany,
  onSave,
  reconcile,
  onClose,
}: ShareModalProps) {
  const [shares, setShares] = useState<QuoteShare[] | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<ShareDays>(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let current = true;
    api
      .listShares(budget.id)
      .then((list) => current && setShares(list))
      .catch((err) => current && setError(err instanceof Error ? err.message : 'No se pudieron cargar los enlaces.'));
    return () => {
      current = false;
      window.clearTimeout(copyTimer.current);
    };
  }, [budget.id]);

  const run = async (task: () => Promise<QuoteShare[] | null>) => {
    setBusy(true);
    setError('');
    try {
      const list = await task();
      if (list) setShares(list);
    } catch (err) {
      setError(reconcile(err) ?? (err instanceof Error ? err.message : 'No se pudo completar.'));
    } finally {
      setBusy(false);
    }
  };

  /** Versión guardada de lo que está en pantalla; undefined si no se pudo guardar. */
  const savedVersion = async () => (dirty ? (await onSave())?.updatedAt : budget.updatedAt);

  const create = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const baseVersion = await savedVersion();
      if (!baseVersion) return null;
      const list = await api.createShare(budget.id, { baseVersion, label, days, company });
      setLabel('');
      return list;
    });
  };

  const refresh = (share: QuoteShare) =>
    run(async () => {
      const baseVersion = await savedVersion();
      return baseVersion ? api.refreshShare(budget.id, share.id, { baseVersion, company }) : null;
    });

  const revoke = (share: QuoteShare) => {
    if (!window.confirm('¿Desactivar este enlace? Quien lo tenga ya no podrá ver la cotización.')) return;
    run(() => api.revokeShare(budget.id, share.id));
  };

  const copy = async (share: QuoteShare) => {
    try {
      await navigator.clipboard.writeText(api.shareUrl(share.token));
      setCopied(share.id);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(''), 2500);
    } catch {
      setError('El navegador no dejó copiar. Selecciona el enlace y cópialo a mano.');
    }
  };

  const unpriced = budget.sections.flatMap((sec) => sec.items).filter((item) => !(item.computed.lineSubtotal > 0));
  const active = (shares ?? []).filter((s) => s.state === 'active');
  const past = (shares ?? []).filter((s) => s.state !== 'active');

  return (
    <Modal icon={Link2} eyebrow={budget.code} title="Compartir con el cliente" busy={busy} onClose={onClose}>
      {error && <Notice tone="error">{error}</Notice>}

      {!PREVIEW_MODE && (
        <form onSubmit={create} className="card p-4 sm:p-5">
          <p className="text-sm text-slate-600">
            Quien tenga el enlace ve la cotización y puede guardarla en PDF, sin cuenta. No ve costos, márgenes, análisis de
            precios ni notas internas.
          </p>
          {sampleCompany && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <span className="min-w-0 flex-1 basis-60">
                La cotización saldría a nombre de «{company.name}», que es un ejemplo. Pon antes los datos de tu empresa.
              </span>
              <button type="button" onClick={onEditCompany} className="btn btn-soft btn-sm">
                <Building2 className="h-3.5 w-3.5" />
                Poner mis datos
              </button>
            </div>
          )}
          {unpriced.length > 0 && (
            <p className="mt-4 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {unpriced.length === 1 ? 'El cliente vería en $0 esta partida: ' : `El cliente vería en $0 estas ${unpriced.length} partidas: `}
              {unpriced.slice(0, 3).map((item) => item.name || 'Sin nombre').join(', ')}
              {unpriced.length > 3 && ` y ${unpriced.length - 3} más`}.
            </p>
          )}
          <div className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <label htmlFor="share-label" className="label">
                Para quién es (solo lo ves tú)
              </label>
              <input
                id="share-label"
                type="text"
                value={label}
                maxLength={120}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Por ejemplo: Compras"
                className="field w-full"
              />
            </div>
            <fieldset>
              <legend className="label">Dura</legend>
              <div className="segmented">
                {DAYS.map((d) => (
                  <button key={d} type="button" onClick={() => setDays(d)} aria-pressed={days === d}>
                    {d} días
                  </button>
                ))}
              </div>
            </fieldset>
          </div>
          <button type="submit" disabled={busy} className="btn btn-accent mt-4 w-full sm:w-auto">
            <Link2 className="h-4 w-4" />
            {dirty ? 'Guardar y crear enlace' : 'Crear enlace'}
          </button>
        </form>
      )}

      {!shares && !error && <p className="py-6 text-center text-sm text-slate-500">Cargando enlaces…</p>}
      {shares && active.length === 0 && (
        <p className="py-4 text-center text-sm text-slate-500">No hay enlaces activos de esta cotización.</p>
      )}

      {active.map((share) => {
        const url = api.shareUrl(share.token);
        return (
          <section key={share.id} className="card p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h4 className="min-w-0 text-sm font-semibold break-words text-slate-900">{share.label || 'Enlace sin nombre'}</h4>
              <span className="text-xs text-slate-500">
                Revisión {share.revisionNumber} · vence el {formatDay(share.expiresAt)}
              </span>
            </div>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                readOnly
                value={url}
                onFocus={(e) => e.target.select()}
                aria-label={`Enlace ${share.label}`}
                className="field num min-w-0 flex-1 text-xs"
              />
              <button type="button" onClick={() => copy(share)} className="btn btn-primary">
                {copied === share.id ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied === share.id ? 'Copiado' : 'Copiar'}
              </button>
            </div>
            <p className="mt-3 text-xs text-slate-500">{viewsText(share)}.</p>

            {(share.outdated || dirty) && (
              <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-xs text-amber-900">
                {share.outdated
                  ? 'El presupuesto cambió después de crear el enlace. El cliente sigue viendo la versión anterior.'
                  : 'El cliente no ve los cambios que aún no guardas.'}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {(share.outdated || dirty) && !PREVIEW_MODE && (
                <button type="button" onClick={() => refresh(share)} disabled={busy} className="btn btn-soft btn-sm">
                  <RefreshCw className="h-3.5 w-3.5" />
                  {dirty ? 'Guardar y mostrarle esta versión' : 'Mostrarle la versión actual'}
                </button>
              )}
              <a href={url} target="_blank" rel="noopener noreferrer" className="btn btn-soft btn-sm">
                <ExternalLink className="h-3.5 w-3.5" />
                Ver como cliente
              </a>
              {!PREVIEW_MODE && (
                <button type="button" onClick={() => revoke(share)} disabled={busy} className="btn btn-ghost btn-sm">
                  <Unlink className="h-3.5 w-3.5" />
                  Desactivar
                </button>
              )}
            </div>
          </section>
        );
      })}

      {past.length > 0 && (
        <section className="px-1">
          <h4 className="text-xs font-semibold text-slate-500">Ya no funcionan</h4>
          <ul className="mt-2 divide-y divide-slate-200 text-xs text-slate-500">
            {past.map((share) => (
              <li key={share.id} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2">
                <span className="min-w-0 break-words text-slate-600">
                  {share.label || 'Enlace sin nombre'} · revisión {share.revisionNumber}
                </span>
                <span>
                  {share.state === 'revoked' ? 'Desactivado' : `Venció el ${formatDay(share.expiresAt)}`} · {viewsText(share)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Modal>
  );
}
