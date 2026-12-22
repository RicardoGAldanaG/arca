import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import App from './App';
import { LoginScreen, PreviewServerScreen } from './components/LoginScreen';
import { PreviewBanner } from './components/PreviewBanner';
import { SessionExpired } from './components/SessionExpired';
import { PREVIEW_MODE, SIGNED_IN_EVENT, UNAUTHORIZED_EVENT, api, previewServer, session } from './lib/api';
import { restorePreviewAccount, signOutPreviewAccount } from './lib/googleSignIn';
import type { AuthConfig, AuthUser } from './types/auth';

// La portada solo la descarga quien llega sin sesión.
const Landing = lazy(() => import('./components/Landing'));

function Loading() {
  return (
    <div className="flex min-h-screen items-center justify-center text-slate-400">
      <Loader2 className="h-6 w-6 animate-spin" aria-label="Cargando" />
    </div>
  );
}

type GateState =
  | { status: 'loading' }
  | { status: 'server'; unreachable?: boolean }
  | { status: 'login'; config: AuthConfig; notice?: string }
  /** `expired`: la sesión terminó; la app sigue abierta detrás del acceso para no perder lo que no se ha guardado. */
  | { status: 'ready'; config: AuthConfig | null; user: AuthUser | null; expired?: boolean };

/**
 * Decide qué mostrar según el acceso del servidor:
 * - Google: la portada hasta tener sesión; luego la app con el menú de cuenta, cubierta por el acceso si la sesión vence.
 * - Contraseña o uso local: la app directamente (el navegador maneja la contraseña).
 * - Vista previa de AI Studio: consulta el servidor publicado (se pide su dirección una vez) con la
 *   cuenta de Google conectada en este navegador, en solo lectura.
 */
export function AuthGate() {
  const [state, setState] = useState<GateState>({ status: 'loading' });

  /** Alguien entró, por primera vez o porque su sesión había terminado. */
  const enter = useCallback((config: AuthConfig, user: AuthUser | null) => {
    if (config.mode === 'google' && user && !PREVIEW_MODE) session.open(user.email);
    setState({ status: 'ready', config, user });
    window.dispatchEvent(new Event(SIGNED_IN_EVENT));
  }, []);

  const check = useCallback(async () => {
    setState({ status: 'loading' });
    if (PREVIEW_MODE && !previewServer()) {
      setState({ status: 'server' });
      return;
    }
    let config: AuthConfig | null = null;
    try {
      config = await api.authConfig();
    } catch {
      if (PREVIEW_MODE) {
        // Sin el servidor publicado la vista previa no tiene datos: pide (o corrige) su dirección.
        setState({ status: 'server', unreachable: true });
        return;
      }
      // Servidor anterior o sin conexión: la app muestra su propio aviso de conexión.
      setState({ status: 'ready', config: null, user: null });
      return;
    }
    if (PREVIEW_MODE && config.mode === 'google' && config.firebase) {
      try {
        await restorePreviewAccount(config.firebase);
      } catch {
        /* Firebase no cargó: se muestra el inicio de sesión */
      }
    }
    let user: AuthUser | null = null;
    try {
      user = await api.me();
    } catch {
      user = null;
    }
    if (!user && config.mode === 'google' && config.firebase) {
      setState({ status: 'login', config });
    } else {
      enter(config, user);
    }
  }, [enter]);

  useEffect(() => {
    check();
  }, [check]);

  // Si una petición recibe 401 (sesión vencida o acceso retirado), pide entrar de nuevo.
  useEffect(() => {
    const onUnauthorized = () =>
      setState((prev) => {
        if (prev.status !== 'ready' || prev.config?.mode !== 'google' || !prev.config.firebase) return prev;
        return PREVIEW_MODE
          ? { status: 'login', config: prev.config, notice: 'Tu sesión terminó. Vuelve a entrar para continuar.' }
          : { ...prev, expired: true };
      });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const logout = useCallback(async () => {
    try {
      if (PREVIEW_MODE) await signOutPreviewAccount();
      else await api.logout();
    } finally {
      session.close();
      setState((prev) => (prev.status === 'ready' && prev.config ? { status: 'login', config: prev.config } : prev));
    }
  }, []);

  if (state.status === 'loading') return <Loading />;

  if (state.status === 'server') {
    return <PreviewServerScreen unreachable={state.unreachable} onConnected={check} />;
  }

  if (state.status === 'login' && state.config.firebase) {
    const access = { firebase: state.config.firebase, onLoggedIn: (user: AuthUser) => enter(state.config, user) };
    if (PREVIEW_MODE) return <LoginScreen {...access} notice={state.notice} />;
    return (
      <Suspense fallback={<Loading />}>
        <Landing {...access} />
      </Suspense>
    );
  }

  const { config, user, expired } = state.status === 'ready' ? state : { config: null, user: null };
  return (
    <>
      {PREVIEW_MODE && <PreviewBanner />}
      <App user={config?.mode === 'google' ? user : null} onLogout={logout} />
      {expired && config?.firebase && user && (
        <SessionExpired firebase={config.firebase} email={user.email} onLoggedIn={(next) => enter(config, next)} />
      )}
    </>
  );
}
