import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X, type LucideIcon } from 'lucide-react';

interface ModalProps {
  icon: LucideIcon;
  eyebrow: string;
  title: string;
  /** Mientras trabaja no se cierra con Escape ni con la X. */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/** Las ventanas abiertas, de abajo hacia arriba: una puede pedir algo (un tipo de cambio) sin cerrar la anterior. */
const stack: HTMLElement[] = [];

/** Lo que queda detrás de la última ventana sale del teclado y del lector de pantalla. */
function hideBehind() {
  const layers = [document.getElementById('root'), ...stack];
  layers.forEach((layer, i) => layer?.toggleAttribute('inert', i < layers.length - 1));
}

/** Ventana sobre la app: hoja desde abajo en el celular y centrada en pantallas grandes. Escape la cierra. */
export function Modal({ icon: Icon, eyebrow, title, busy = false, onClose, children, footer }: ModalProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Al cerrar, el foco vuelve a donde estaba.
  useEffect(() => {
    const own = panel.current;
    if (!own) return;
    const previous = document.activeElement as HTMLElement | null;
    stack.push(own);
    hideBehind();
    own.focus();
    return () => {
      stack.splice(stack.indexOf(own), 1);
      hideBehind();
      previous?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // La de encima puede cerrarse antes de que esta reciba la misma tecla: por eso queda marcada como atendida.
      if (e.key !== 'Escape' || e.defaultPrevented || busy || stack.at(-1) !== panel.current) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return createPortal(
    <div className="no-print fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 text-slate-900 backdrop-blur-sm sm:items-center sm:p-6 dark:text-slate-100">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-3xl bg-slate-100 shadow-2xl outline-none sm:max-h-[88vh] sm:rounded-3xl"
      >
        <div className="flex items-start justify-between gap-3 bg-white px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-sky-700">
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{eyebrow}</span>
            </div>
            <h3 id={titleId} className="mt-0.5 text-lg leading-snug font-bold text-slate-900">
              {title}
            </h3>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="icon-btn" aria-label="Cerrar">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6">{children}</div>
        {footer && (
          <div className="border-t border-slate-200 bg-white px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

interface ChoiceProps {
  icon: LucideIcon;
  title: string;
  /** Qué pasa si se elige. */
  detail: string;
  disabled?: boolean;
  onClick: () => void;
}

/** Una de las salidas que ofrece una ventana. */
export function Choice({ icon: Icon, title, detail, disabled, onClick }: ChoiceProps) {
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
        <span className="mt-0.5 block text-xs text-slate-600">{detail}</span>
      </span>
    </button>
  );
}

/** Aviso dentro de una ventana. */
export function Notice({ tone, children }: { tone: 'error' | 'ok' | 'info'; children: ReactNode }) {
  const look = {
    error: 'bg-rose-50 text-rose-800',
    ok: 'bg-emerald-50 text-emerald-700',
    info: 'bg-amber-50 text-amber-900',
  }[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-2xl px-4 py-3 text-sm ${look}`}>
      {children}
    </div>
  );
}
