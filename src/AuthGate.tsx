import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import App from './App';
import { LoginScreen } from './components/LoginScreen';
import { UNAUTHORIZED_EVENT, api } from './lib/api';
import type { AuthConfig, AuthUser } from './types/auth';

type GateState =
  | { status: 'loading' }
  | { status: 'login'; config: AuthConfig; notice?: string }
  | { status: 'ready'; config: AuthConfig | null; user: AuthUser | null };

/**
 * Decide qué mostrar según el acceso del servidor:
 * - Google: pantalla de inicio de sesión hasta tener sesión; luego la app con el menú de cuenta.
 * - Contraseña o uso local: la app directamente (el navegador maneja la contraseña).
 */
export function AuthGate() {
  const [state, setState] = useState<GateState>({ status: 'loading' });

  const check = useCallback(async () => {
    let config: AuthConfig | null = null;
    try {
      config = await api.authConfig();
    } catch {
      // Servidor anterior o sin conexión: la app muestra su propio aviso de conexión.
      setState({ status: 'ready', config: null, user: null });
      return;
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
      await api.logout();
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
  return <App user={ready?.config?.mode === 'google' ? ready.user : null} onLogout={logout} />;
}
