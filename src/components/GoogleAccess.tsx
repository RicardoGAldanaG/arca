import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ApiError, PREVIEW_MODE, api } from '../lib/api';
import { SignInCancelled, getGoogleIdToken, prepareGoogleSignIn, signOutPreviewAccount } from '../lib/googleSignIn';
import type { AuthUser, FirebaseWebConfig } from '../types/auth';

export interface AccessProps {
  firebase: FirebaseWebConfig;
  onLoggedIn: (user: AuthUser) => void;
}

export interface GoogleAccess {
  busy: boolean;
  error: string;
  /** Cuenta de Google que no está en la lista de acceso. */
  deniedEmail: string;
  signIn: () => Promise<void>;
}

/** Entrar con Google, para la portada y para la pantalla de acceso. */
export function useGoogleAccess({ firebase, onLoggedIn }: AccessProps): GoogleAccess {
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
      const { idToken, email } = await getGoogleIdToken(firebase);
      if (PREVIEW_MODE) {
        // Vista previa: la cuenta queda conectada y el servidor la reconoce por su token, sin cookie.
        const user = await api.me();
        if (user) {
          onLoggedIn(user);
        } else {
          await signOutPreviewAccount();
          setDeniedEmail(email || 'elegida');
        }
        return;
      }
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

  return { busy, error, deniedEmail, signIn };
}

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

interface GoogleButtonProps {
  access: GoogleAccess;
  /** Botón azul de la portada. El logotipo va sobre blanco porque Google no permite ponerlo sobre color. */
  solid?: boolean;
  className?: string;
}

export function GoogleButton({ access, solid = false, className = '' }: GoogleButtonProps) {
  const look = solid ? 'btn-sky rounded-xl pr-6 pl-2.5 text-[15px] gap-3' : 'btn-soft text-sm';
  const logo = solid ? (
    <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#fff]">
      <GoogleLogo />
    </span>
  ) : (
    <GoogleLogo />
  );
  return (
    <button type="button" onClick={access.signIn} disabled={access.busy} className={`btn h-12 ${look} ${className}`}>
      {access.busy ? <Loader2 className={`h-5 w-5 animate-spin ${solid ? 'mx-1.5' : ''}`} /> : logo}
      {access.busy ? 'Abriendo Google…' : 'Entrar con Google'}
    </button>
  );
}

/** Por qué no se pudo entrar. No ocupa lugar mientras no haya nada que decir. */
export function AccessMessage({ access, className = '' }: { access: GoogleAccess; className?: string }) {
  if (access.deniedEmail) {
    return (
      <div role="alert" className={`rounded-2xl bg-amber-50 px-4 py-3 text-left text-sm text-amber-900 ${className}`}>
        La cuenta <span className="font-semibold break-all">{access.deniedEmail}</span> no tiene acceso a ARCA. Pide a un
        administrador que la agregue, o entra con otra cuenta.
      </div>
    );
  }
  if (access.error) {
    return (
      <div role="alert" className={`rounded-2xl bg-rose-50 px-4 py-3 text-left text-sm text-rose-800 ${className}`}>
        {access.error}
      </div>
    );
  }
  return null;
}
