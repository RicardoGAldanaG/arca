import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { AccessProps } from './GoogleAccess';
import { LoginScreen } from './LoginScreen';
import { api } from '../lib/api';

interface SessionExpiredProps extends AccessProps {
  /** Cuenta cuya sesión terminó. */
  email: string;
}

/**
 * La sesión terminó con la app abierta: el acceso la cubre, y ella sigue detrás con lo que no se había guardado.
 * Es un <dialog> modal porque así el navegador lo pone encima de cualquier ventana abierta y deja lo demás fuera del
 * alcance del teclado y del lector de pantalla.
 */
export function SessionExpired({ firebase, email, onLoggedIn }: SessionExpiredProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.focus(); // y no el botón: quien estaba escribiendo lo pulsaría sin querer
    // Escape no lo cierra, ni llega a la ventana que haya quedado abierta detrás.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      dialog.close(); // el foco vuelve a donde estaba
    };
  }, []);

  // También vale entrar desde otra pestaña: al volver a esta, sigue sola.
  useEffect(() => {
    let mounted = true;
    const look = async () => {
      if (document.visibilityState !== 'visible') return;
      const user = await api.me().catch(() => null);
      if (user && mounted) onLoggedIn(user);
    };
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      mounted = false;
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [onLoggedIn]);

  return createPortal(
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label="Tu sesión terminó"
      // El botón «atrás» del celular también lo cierra: vuelve a abrirse mientras no haya sesión.
      onClose={(e) => !e.currentTarget.open && e.currentTarget.showModal()}
      className="fixed inset-0 h-full max-h-none w-full max-w-none bg-slate-100 text-slate-900 outline-none dark:bg-slate-950 dark:text-slate-100"
    >
      <LoginScreen
        firebase={firebase}
        onLoggedIn={onLoggedIn}
        notice={`Tu sesión terminó. Vuelve a entrar con ${email} y sigue donde te quedaste.`}
      />
    </dialog>,
    document.body
  );
}
