import { useState, type FormEvent } from 'react';
import { Eye, Loader2, ShieldCheck } from 'lucide-react';
import { ArcaMark, ArcaWordmark } from './ArcaMark';
import { AccessMessage, GoogleButton, useGoogleAccess, type AccessProps } from './GoogleAccess';
import { PREVIEW_MODE, api, normalizeServer, previewServer, savePreviewServer } from '../lib/api';

interface LoginScreenProps extends AccessProps {
  /** Mensaje al volver por una sesión vencida. */
  notice?: string;
}

/** Acceso sin portada: al volver por una sesión vencida y en la vista previa de AI Studio. */
export function LoginScreen({ firebase, onLoggedIn, notice }: LoginScreenProps) {
  const access = useGoogleAccess({ firebase, onLoggedIn });
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10 dark:bg-transparent">
      <div className="card w-full max-w-sm p-8 text-center sm:p-10">
        <div className="flex items-center justify-center gap-3">
          <ArcaMark size={44} />
          <ArcaWordmark className="text-[28px] text-slate-900 dark:text-white" />
        </div>
        <p className="mt-4 text-sm text-slate-500">Presupuestos, análisis de precios unitarios y cotizaciones</p>
        {PREVIEW_MODE && (
          <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900">
            <Eye className="h-3.5 w-3.5" />
            Vista previa de AI Studio · solo lectura
          </p>
        )}

        {notice && !access.error && !access.deniedEmail && (
          <div className="well mt-6 px-4 py-3 text-xs break-words text-slate-600 dark:text-slate-300">{notice}</div>
        )}

        <GoogleButton access={access} className="mt-8 w-full" />
        <AccessMessage access={access} className="mt-5" />

        <p className="mt-8 flex items-center justify-center gap-1.5 text-xs text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5" />
          Solo pueden entrar las cuentas autorizadas.
        </p>
      </div>
    </div>
  );
}

interface PreviewServerScreenProps {
  /** La dirección guardada no respondió (o falta autorizar esta vista previa en el servidor). */
  unreachable?: boolean;
  onConnected: () => void;
}

/** Vista previa de AI Studio: pide una vez la dirección del servidor publicado de ARCA. */
export function PreviewServerScreen({ unreachable, onConnected }: PreviewServerScreenProps) {
  const [value, setValue] = useState(() => previewServer().replace(/^https:\/\//, ''));
  const [error, setError] = useState<'' | 'invalid' | 'unreachable'>(unreachable ? 'unreachable' : '');
  const [busy, setBusy] = useState(false);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    const server = normalizeServer(value);
    if (!server) {
      setError('invalid');
      return;
    }
    setBusy(true);
    setError('');
    savePreviewServer(server);
    try {
      await api.authConfig();
      onConnected();
    } catch {
      setError('unreachable');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10 dark:bg-transparent">
      <form onSubmit={connect} className="card w-full max-w-sm p-8 text-center sm:p-10">
        <div className="flex items-center justify-center gap-3">
          <ArcaMark size={44} />
          <ArcaWordmark className="text-[28px] text-slate-900 dark:text-white" />
        </div>
        <p className="mt-4 text-sm text-slate-500">
          Vista previa de AI Studio: muestra los datos de tu servidor de ARCA, en solo lectura.
        </p>

        <label htmlFor="arca-servidor" className="mt-8 block text-left text-xs font-semibold text-slate-600 dark:text-slate-300">
          Dirección de tu servidor de ARCA
        </label>
        <input
          id="arca-servidor"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="arca.tu-dominio.com"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="field mt-2 h-12"
        />
        <button type="submit" disabled={busy || !value.trim()} className="btn btn-primary mt-4 h-12 w-full text-sm">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-label="Conectando" /> : 'Conectar'}
        </button>

        {error === 'invalid' && (
          <div role="alert" className="mt-5 rounded-2xl bg-rose-50 px-4 py-3 text-left text-sm text-rose-800">
            Escribe una dirección válida, por ejemplo arca.tu-dominio.com.
          </div>
        )}
        {error === 'unreachable' && (
          <div role="alert" className="mt-5 rounded-2xl bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
            No se pudo conectar. Revisa la dirección; si es correcta, falta autorizar esta vista previa en el servidor:
            <span className="mt-2 block select-all break-all font-mono text-xs">{window.location.origin}</span>
          </div>
        )}
      </form>
    </div>
  );
}
