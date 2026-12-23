import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, CircleAlert, ClipboardCheck, Info, Sparkles, TriangleAlert } from 'lucide-react';
import { Modal, Notice } from './Modal';
import { PREVIEW_MODE, api } from '../lib/api';
import { formatWhen } from '../lib/dates';
import type { AuditResult, CatalogFix, Finding, FindingSeverity, OpinionResponse } from '../types/audit';
import type { ComputedBudget } from '../types/budget';

export interface ItemRef {
  sectionId: string;
  itemId: string;
}

interface AuditModalProps {
  /** Lo que está en pantalla, con o sin cambios sin guardar. */
  budget: ComputedBudget;
  dirty: boolean;
  /** Guarda lo que está en pantalla; null si no se pudo. */
  onSave: () => Promise<ComputedBudget | null>;
  reconcile: (err: unknown) => string | null;
  onOpenItem: (item: ItemRef) => void;
  onUseCatalogPrices: (fixes: CatalogFix[]) => void;
  onClose: () => void;
}

const GROUPS: { severity: FindingSeverity; title: string; icon: typeof Info; look: string }[] = [
  { severity: 'high', title: 'Corrige antes de mandarlo', icon: CircleAlert, look: 'bg-rose-50 text-rose-700' },
  { severity: 'medium', title: 'Conviene revisar', icon: TriangleAlert, look: 'bg-amber-50 text-amber-700' },
  { severity: 'low', title: 'Para tener en cuenta', icon: Info, look: 'bg-slate-100 text-slate-600' },
];

const LOOK = Object.fromEntries(GROUPS.map((g) => [g.severity, g])) as Record<FindingSeverity, (typeof GROUPS)[number]>;

/** Hallazgos que se corrigen tomando el costo del catálogo. */
const CATALOG_FIXES: Record<string, string> = {
  unconverted: 'Convertir estos precios',
  catalog_price: 'Usar los precios del catálogo',
};

/** Partidas que se ven sin desplegar la lista completa. */
const VISIBLE_ROWS = 4;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : 'No se pudo completar.');

/** Revisión de precios antes de mandar un presupuesto: reglas de ARCA y, si se pide, la opinión de la IA. */
export function AuditModal({
  budget,
  dirty,
  onSave,
  reconcile,
  onOpenItem,
  onUseCatalogPrices,
  onClose,
}: AuditModalProps) {
  const [result, setResult] = useState<AuditResult | null>(null);
  const [ai, setAi] = useState<OpinionResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [aiError, setAiError] = useState('');

  // Se repite sola si cambia lo que hay en pantalla, por ejemplo al tomar los precios del catálogo.
  useEffect(() => {
    let current = true;
    setError('');
    api
      .auditBudget(budget)
      .then((next) => current && setResult(next))
      .catch((err) => current && setError(messageOf(err)));
    return () => {
      current = false;
    };
  }, [budget]);

  useEffect(() => {
    let current = true;
    api
      .aiOpinion(budget.id)
      .then((next) => current && setAi(next))
      .catch((err) => current && setAiError(messageOf(err)));
    return () => {
      current = false;
    };
  }, [budget.id]);

  const askAi = async () => {
    setAsking(true);
    setAiError('');
    try {
      const version = dirty ? (await onSave())?.updatedAt : budget.updatedAt;
      if (version) setAi(await api.askAiOpinion(budget.id, version));
    } catch (err) {
      setAiError(reconcile(err) ?? messageOf(err));
    } finally {
      setAsking(false);
    }
  };

  const opinion = ai?.opinion;
  const showAi = ai && (opinion || (ai.aiEnabled && !PREVIEW_MODE));

  return (
    <Modal icon={ClipboardCheck} eyebrow={budget.code} title="Auditar precios" busy={asking} onClose={onClose}>
      {error && <Notice tone="error">{error}</Notice>}
      {!result && !error && <p className="py-6 text-center text-sm text-slate-500">Revisando el presupuesto…</p>}

      {result && (
        <>
          {result.findings.length === 0 && <Notice tone="ok">Todo en orden: no encontré nada que corregir.</Notice>}
          {GROUPS.map(({ severity, title }) => {
            const group = result.findings.filter((f) => f.severity === severity);
            if (group.length === 0) return null;
            return (
              <section key={severity} aria-label={title} className="space-y-3">
                <h4 className="px-1 text-sm font-semibold text-slate-900">{title}</h4>
                {group.map((finding) => (
                  <FindingCard key={finding.kind} finding={finding} onOpenItem={onOpenItem}>
                    {finding.kind in CATALOG_FIXES && !PREVIEW_MODE && (
                      <button
                        type="button"
                        onClick={() => onUseCatalogPrices(result.catalogFixes.filter((fix) => fix.kind === finding.kind))}
                        className="btn btn-soft btn-sm"
                      >
                        {CATALOG_FIXES[finding.kind]}
                      </button>
                    )}
                  </FindingCard>
                ))}
              </section>
            );
          })}
          <p className="px-1 text-xs text-slate-500">
            Se revisaron {plural(result.checked.items, 'partida', 'partidas')} y{' '}
            {plural(result.checked.inputs, 'insumo', 'insumos')}.{' '}
            {result.checked.compared > 0
              ? `${plural(result.checked.compared, 'partida se comparó', 'partidas se compararon')} con trabajos parecidos de tu Memoria.`
              : 'Tu Memoria no tiene trabajos parecidos para comparar.'}
          </p>
        </>
      )}

      {aiError && <Notice tone="error">{aiError}</Notice>}
      {showAi && (
        <section aria-label="Opinión de la IA" className="space-y-3 border-t border-slate-200 pt-4">
          <div className="card p-4 sm:p-5">
            <h4 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Sparkles className="h-4 w-4 text-violet-600" />
              Opinión de la IA
            </h4>
            {opinion ? (
              <>
                <p className="mt-2 text-sm text-slate-700">{opinion.summary}</p>
                <p className="mt-2 text-xs text-slate-500">
                  {[formatWhen(opinion.createdAt), opinion.createdByName].filter(Boolean).join(' · ')}. Es una estimación y
                  puede equivocarse: no consulta precios en línea.
                  {(dirty || opinion.sourceVersion !== budget.updatedAt) && ' El presupuesto cambió desde entonces.'}
                </p>
              </>
            ) : (
              <p className="mt-1 text-xs text-slate-500">
                Busca costos fuera de rango, insumos que falten y trabajos sin cotizar. Usa saldo de Gemini.
              </p>
            )}
            {ai.aiEnabled && !PREVIEW_MODE && (
              <>
                <button type="button" onClick={askAi} disabled={asking} className="btn btn-soft mt-3">
                  <Sparkles className="h-4 w-4 text-violet-600" />
                  {asking ? 'Revisando, puede tardar un minuto…' : opinion ? 'Pedir otra' : dirty ? 'Guardar y pedir opinión' : 'Pedir opinión'}
                </button>
                <p className="mt-2 text-xs text-slate-500">
                  Se mandan a Google las partidas, sus insumos y los porcentajes. No se mandan el cliente, el título, las
                  notas ni los datos de tu empresa.
                </p>
              </>
            )}
          </div>
          {opinion?.findings.map((finding, idx) => (
            <FindingCard key={idx} finding={finding} onOpenItem={onOpenItem} />
          ))}
          {opinion && opinion.missing.length > 0 && (
            <div className="card p-4 sm:p-5">
              <h4 className="text-sm font-semibold text-slate-900">Trabajos que podrían faltar</h4>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
                {opinion.missing.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </Modal>
  );
}

function FindingCard({
  finding,
  onOpenItem,
  children,
}: {
  finding: Finding;
  onOpenItem: (item: ItemRef) => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { icon: Icon, look } = LOOK[finding.severity];
  const rows = open ? finding.items : finding.items.slice(0, VISIBLE_ROWS);
  const more = finding.items.length > VISIBLE_ROWS;
  return (
    <article className="card p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${look}`}>
          <Icon className="h-4 w-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <h5 className="text-sm font-semibold text-slate-900">{finding.title}</h5>
            {finding.detail && <p className="mt-0.5 text-xs text-slate-600">{finding.detail}</p>}
          </div>
          {finding.impact && <div className="num text-sm font-semibold text-slate-900">{finding.impact}</div>}
        </div>
      </div>
      {rows.length > 0 && (
        <ul className={`mt-3 divide-y divide-slate-100 border-t border-slate-100 ${more || children ? '' : '-mb-2'}`}>
          {rows.map((row, idx) => (
            <li key={idx}>
              <button
                type="button"
                onClick={() => onOpenItem({ sectionId: row.sectionId, itemId: row.itemId })}
                className="group flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-slate-900">
                    {row.code && <span className="mr-2 text-xs font-normal text-slate-500">{row.code}</span>}
                    {row.name}
                  </span>
                  {row.note && <span className="mt-0.5 block text-xs text-slate-600">{row.note}</span>}
                </span>
                {row.amount && <span className="num shrink-0 text-xs font-semibold text-slate-700">{row.amount}</span>}
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition group-hover:text-slate-700 dark:group-hover:text-slate-200" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(more || children) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {more && (
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="btn btn-ghost btn-sm">
              {open ? 'Ver menos' : `Ver las ${finding.items.length}`}
            </button>
          )}
          {children}
        </div>
      )}
    </article>
  );
}
