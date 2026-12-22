import { useCallback, useEffect, useState } from 'react';
import { FileX2, Loader2, Printer } from 'lucide-react';
import { DocumentSheet, QuoteBody } from './QuoteDocument';
import { ApiError, api } from '../lib/api';
import { formatDay } from '../lib/dates';
import type { ClientQuote } from '../types/revisions';

interface Contact {
  name?: string;
  email?: string;
  phone?: string;
}

type PageState =
  | { status: 'loading' }
  | { status: 'ready'; data: ClientQuote }
  | { status: 'unavailable'; reason: 'expired' | 'revoked' | 'unknown'; contact: Contact }
  | { status: 'offline' };

const REASONS = {
  expired: { title: 'Este enlace ya venció', detail: 'Pide uno nuevo a quien te lo envió.' },
  revoked: { title: 'Este enlace ya no está disponible', detail: 'Pide uno nuevo a quien te lo envió.' },
  unknown: { title: 'No encontramos esta cotización', detail: 'Revisa que el enlace esté completo, tal como te lo enviaron.' },
};

function ContactLinks({ contact }: { contact: Contact }) {
  return (
    <>
      {contact.email && (
        <a href={`mailto:${contact.email}`} className="font-medium text-sky-700 underline-offset-2 hover:underline">
          {contact.email}
        </a>
      )}
      {contact.email && contact.phone && ' · '}
      {contact.phone && (
        <a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`} className="font-medium text-sky-700 underline-offset-2 hover:underline">
          {contact.phone}
        </a>
      )}
    </>
  );
}

/** Página pública de una cotización: lo que ve el cliente con su enlace, sin cuenta. */
export default function ClientQuotePage({ token }: { token: string }) {
  const [state, setState] = useState<PageState>({ status: 'loading' });

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      setState({ status: 'ready', data: await api.clientQuote(token) });
    } catch (err) {
      const reason = err instanceof ApiError ? (err.data?.state as keyof typeof REASONS | undefined) : undefined;
      if (err instanceof ApiError && reason && reason in REASONS) {
        setState({ status: 'unavailable', reason, contact: (err.data?.company as Contact) ?? {} });
      } else {
        setState({ status: 'offline' });
      }
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  const code = state.status === 'ready' ? state.data.quote.code : '';
  useEffect(() => {
    // También es el nombre que propone el navegador al guardar en PDF.
    document.title = code ? `Cotización ${code}` : 'Cotización';
  }, [code]);

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin" aria-label="Cargando la cotización" />
      </div>
    );
  }

  if (state.status !== 'ready') {
    const { title, detail } =
      state.status === 'offline'
        ? { title: 'No se pudo cargar la cotización', detail: 'Revisa tu conexión e inténtalo de nuevo.' }
        : REASONS[state.reason];
    const contact = state.status === 'unavailable' ? state.contact : {};
    return (
      <main className="flex min-h-screen items-center justify-center p-5">
        <div className="card w-full max-w-md p-8 text-center">
          <FileX2 className="mx-auto h-8 w-8 text-slate-400" />
          <h1 className="mt-4 text-xl font-bold tracking-tight text-slate-900">{title}</h1>
          <p className="mt-2 text-sm text-slate-600">{detail}</p>
          {(contact.email || contact.phone) && (
            <p className="mt-5 border-t border-slate-200 pt-5 text-sm text-slate-600">
              {contact.name && <span className="block font-semibold text-slate-900">{contact.name}</span>}
              <ContactLinks contact={contact} />
            </p>
          )}
          {state.status === 'offline' && (
            <button type="button" onClick={load} className="btn btn-primary mt-6">
              Reintentar
            </button>
          )}
        </div>
      </main>
    );
  }

  const { company, quote, expiresAt } = state.data;
  return (
    <div className="min-h-screen pb-10 print:min-h-0 print:pb-0">
      <header className="no-print sticky top-0 z-30 border-b border-slate-200/70 bg-white/90 px-4 py-3 backdrop-blur-xl sm:px-8 dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-slate-900">{company.name}</div>
            <div className="truncate text-xs text-slate-500">Cotización {quote.code}</div>
          </div>
          <button type="button" onClick={() => window.print()} className="btn btn-primary">
            <Printer className="h-4 w-4" />
            Guardar en PDF
          </button>
        </div>
      </header>

      <main className="px-4 sm:px-8 print:px-0">
        <DocumentSheet company={company} quote={quote} heading="Cotización">
          <QuoteBody company={company} quote={quote} />
        </DocumentSheet>
      </main>

      <footer className="no-print mx-auto mt-6 max-w-5xl px-6 text-center text-xs text-slate-500">
        {(company.email || company.phone) && (
          <p>
            ¿Tienes dudas? Escribe o llama a {company.name}: <ContactLinks contact={company} />
          </p>
        )}
        <p className="mt-1">Este enlace funciona hasta el {formatDay(expiresAt)}.</p>
      </footer>
    </div>
  );
}
