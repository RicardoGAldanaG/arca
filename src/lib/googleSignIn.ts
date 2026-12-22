import type { Auth } from 'firebase/auth';
import { PREVIEW_MODE, setTokenSource } from './api';
import type { FirebaseWebConfig } from '../types/auth';

/** Errores de Firebase que no merecen mensaje (la persona cerró la ventana de Google). */
const SILENT_CODES = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']);

const MESSAGES: Record<string, string> = {
  'auth/popup-blocked':
    'Tu navegador bloqueó la ventana de Google. Permite las ventanas emergentes para este sitio e inténtalo de nuevo.',
  'auth/unauthorized-domain': 'Este dominio todavía no está autorizado para iniciar sesión con Google.',
  'auth/operation-not-allowed': 'El acceso con Google aún no está activado. Avisa al administrador.',
  'auth/network-request-failed': 'No hay conexión. Revisa tu internet e inténtalo de nuevo.',
  'auth/internal-error': 'Google no respondió. Inténtalo de nuevo en un momento.',
};

export class SignInCancelled extends Error {}

type FirebaseAuthLib = typeof import('firebase/auth');

let prepared: Promise<{ auth: Auth; lib: FirebaseAuthLib }> | null = null;

/**
 * Carga Firebase (solo en la pantalla de acceso, no pesa en el resto de la app) y lo deja listo.
 * Conviene llamarla al mostrar la pantalla: así, al tocar el botón, la ventana de Google se abre
 * de inmediato y Safari no la bloquea por haber esperado la descarga.
 * Sitio publicado: sin sesión guardada en el navegador; la sesión de ARCA vive en la cookie del servidor.
 * Vista previa de AI Studio: la cuenta queda guardada en el navegador y cada consulta lleva su token.
 */
export function prepareGoogleSignIn(config: FirebaseWebConfig) {
  if (!prepared) {
    prepared = (async () => {
      const [{ getApps, initializeApp }, lib] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
      const app = getApps()[0] ?? initializeApp(config);
      const auth = lib.initializeAuth(app, {
        persistence: PREVIEW_MODE
          ? [lib.indexedDBLocalPersistence, lib.browserLocalPersistence, lib.inMemoryPersistence]
          : lib.inMemoryPersistence,
        popupRedirectResolver: lib.browserPopupRedirectResolver,
      });
      if (PREVIEW_MODE) {
        // getIdToken renueva solo el token cuando está por vencer.
        setTokenSource(async () => (auth.currentUser ? auth.currentUser.getIdToken() : null));
      }
      return { auth, lib };
    })().catch((err) => {
      prepared = null; // permite reintentar si falló la descarga
      throw err;
    });
  }
  return prepared;
}

/** Abre la ventana de Google y devuelve el ID token de Firebase y el correo de la cuenta elegida. */
export async function getGoogleIdToken(config: FirebaseWebConfig): Promise<{ idToken: string; email: string }> {
  let ready;
  try {
    ready = await prepareGoogleSignIn(config);
  } catch {
    throw new Error(MESSAGES['auth/network-request-failed']);
  }
  const { auth, lib } = ready;
  const provider = new lib.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await lib.signInWithPopup(auth, provider);
    const idToken = await cred.user.getIdToken();
    // En la vista previa la cuenta sigue conectada: es la que firma cada consulta.
    if (!PREVIEW_MODE) await lib.signOut(auth);
    return { idToken, email: cred.user.email || '' };
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (SILENT_CODES.has(code)) throw new SignInCancelled();
    throw new Error(MESSAGES[code] || 'No se pudo iniciar sesión con Google. Inténtalo de nuevo.');
  }
}

/** Vista previa: espera a que Firebase recupere la cuenta guardada en este navegador (si la hay). */
export async function restorePreviewAccount(config: FirebaseWebConfig): Promise<void> {
  const { auth } = await prepareGoogleSignIn(config);
  await auth.authStateReady();
}

/** Vista previa: desconecta la cuenta de Google de este navegador. */
export async function signOutPreviewAccount(): Promise<void> {
  if (!prepared) return;
  const { auth, lib } = await prepared;
  await lib.signOut(auth);
}
