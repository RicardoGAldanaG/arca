import { useEffect, useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';
import { ArcaMark, ArcaWordmark } from './ArcaMark';
import { ApiError, api } from '../lib/api';
import { SignInCancelled, getGoogleIdToken, prepareGoogleSignIn } from '../lib/googleSignIn';
import type { AuthUser, FirebaseWebConfig } from '../types/auth';

function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

interface LoginScreenProps {
  firebase: FirebaseWebConfig;
  onLoggedIn: (user: AuthUser) => void;
  /** Mensaje al volver por una sesión vencida. */
  notice?: string;
}

export function LoginScreen({ firebase, onLoggedIn, notice }: LoginScreenProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deniedEmail, setDeniedEmail] = useState('');

  // Carga Firebase desde que aparece la pantalla, para que el botón abra Google al instante.
  useEffect(() => {
    prepareGoogleSignIn(firebase).catch(() => undefined);
  }, [firebase]);

  const signIn = async () => {
    setBusy(true);
    setError('');
    setDeniedEmail('');
    try {
      const idToken = await getGoogleIdToken(firebase);
      onLoggedIn(await api.createSession(idToken));
    } catch (err) {
      if (err instanceof SignInCancelled) return;
      if (err instanceof ApiError && err.status === 403 && typeof err.data?.email === 'string') {
        setDeniedEmail(err.data.email);
      } else {
        setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10 dark:bg-transparent">
      <div className="card w-full max-w-sm p-8 text-center sm:p-10">
        <div className="flex items-center justify-center gap-3">
          <ArcaMark size={44} />
          <ArcaWordmark className="text-[28px] text-slate-900 dark:text-white" />
        </div>
        <p className="mt-4 text-sm text-slate-500">Presupuestos, análisis de precios unitarios y cotizaciones</p>

        {notice && !error && !deniedEmail && (
          <div className="well mt-6 px-4 py-3 text-xs text-slate-600 dark:text-slate-300">{notice}</div>
        )}

        <button type="button" onClick={signIn} disabled={busy} className="btn btn-soft mt-8 h-12 w-full text-sm">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <GoogleLogo />}
          {busy ? 'Abriendo Google…' : 'Entrar con Google'}
        </button>

        {deniedEmail && (
          <div role="alert" className="mt-5 rounded-2xl bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
            La cuenta <span className="font-semibold break-all">{deniedEmail}</span> no tiene acceso a ARCA. Pide a un
            administrador que la agregue, o entra con otra cuenta.
          </div>
        )}
        {error && (
          <div role="alert" className="mt-5 rounded-2xl bg-rose-50 px-4 py-3 text-left text-sm text-rose-800">
            {error}
          </div>
        )}

        <p className="mt-8 flex items-center justify-center gap-1.5 text-xs text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5" />
          Solo pueden entrar las cuentas autorizadas.
        </p>
      </div>
    </div>
  );
}
