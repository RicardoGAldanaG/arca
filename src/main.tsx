import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/outfit';
import './index.css';

// Cada entrada carga solo lo suyo: un cliente que abre su enlace no descarga la aplicación.
const AuthGate = lazy(() => import('./AuthGate').then((m) => ({ default: m.AuthGate })));
const ClientQuotePage = lazy(() => import('./components/ClientQuotePage'));

const shareToken = /^\/c\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1];
if (shareToken) {
  // Que al salir de la página no viaje la dirección, que es la llave de la cotización.
  const referrer = document.createElement('meta');
  referrer.name = 'referrer';
  referrer.content = 'no-referrer';
  document.head.append(referrer);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>{shareToken ? <ClientQuotePage token={shareToken} /> : <AuthGate />}</Suspense>
  </StrictMode>
);
