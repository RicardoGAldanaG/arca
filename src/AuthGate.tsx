import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import App from './App';
import { LoginScreen, PreviewServerScreen } from './components/LoginScreen';
import { PreviewBanner } from './components/PreviewBanner';
import { PREVIEW_MODE, UNAUTHORIZED_EVENT, api, previewServer } from './lib/api';
import { restorePreviewAccount, signOutPreviewAccount } from './lib/googleSignIn';
import type { AuthConfig, AuthUser } from './types/auth';

type GateState =
  | { status: 'loading' }
  | { status: 'server'; unreachable?: boolean }
  | { status: 'login'; config: AuthConfig; notice?: string }
  | { status: 'ready'; config: AuthConfig | null; user: AuthUser | null };

/**
 * Decide qué mostrar según el acceso del servidor:
 * - Google: pantalla de inicio de sesión hasta tener sesión; luego la app con el menú de cuenta.
 * - Contraseña o uso local: la app directamente (el navegador maneja la contraseña).
 * - Vista previa de AI Studio: consulta el servidor publicado (se pide su dirección una vez) con la
 *   cuenta de Google conectada en este navegador, en solo lectura.
 */
export function AuthGate() {
  const [state, setState] = useState<GateState>({ status: 'loading' });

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
      setState({ status: 'ready', config, user });
    }
  }, []);

  useEffect(() => {
    check();
  }, [check]);

  // Si una petición recibe 401 (sesión vencida o acceso retirado), vuelve al inicio de sesión.
  useEffect(() => {
    const onUnauthorized = () =>
      setState((prev) =>
        prev.status === 'ready' && prev.config?.mode === 'google' && prev.config.firebase
          ? { status: 'login', config: prev.config, notice: 'Tu sesión terminó. Vuelve a entrar para continuar.' }
          : prev
      );
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const logout = useCallback(async () => {
    try {
      if (PREVIEW_MODE) await signOutPreviewAccount();
      else await api.logout();
    } finally {
      setState((prev) => (prev.status === 'ready' && prev.config ? { status: 'login', config: prev.config } : prev));
    }
  }, []);

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Cargando" />
      </div>
    );
  }

  if (state.status === 'server') {
    return <PreviewServerScreen unreachable={state.unreachable} onConnected={check} />;
  }

  if (state.status === 'login' && state.config.firebase) {
    return (
      <LoginScreen
        firebase={state.config.firebase}
        notice={state.notice}
        onLoggedIn={(user) => setState({ status: 'ready', config: state.config, user })}
      />
    );
  }

  const ready = state.status === 'ready' ? state : null;
  const app = <App user={ready?.config?.mode === 'google' ? ready.user : null} onLogout={logout} />;
  return PREVIEW_MODE ? (
    <>
      <PreviewBanner />
      {app}
    </>
  ) : (
    app
  );
}
