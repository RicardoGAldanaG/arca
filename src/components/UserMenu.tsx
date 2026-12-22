import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, LogOut, ShieldCheck, Trash2, UserPlus, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import type { AccessEntry, AuthUser, UserRole } from '../types/auth';

function Avatar({ name, email, picture, size = 36 }: { name: string; email: string; picture?: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  const initial = (name || email || '?').trim().charAt(0).toUpperCase();
  if (picture && !broken) {
    return (
      <img
        src={picture}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="shrink-0 rounded-full object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-sky-500 font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.42 }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}

const ROLE_LABEL: Record<UserRole, string> = { admin: 'Administrador', user: 'Usuario' };

function formatLastLogin(value?: string | null): string {
  if (!value) return 'Aún no entra';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : `Último acceso: ${date.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function AccessManager({ me, onClose }: { me: AuthUser; onClose: () => void }) {
  const [entries, setEntries] = useState<AccessEntry[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('user');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api.listAccess().then(setEntries).catch((err) => setError(err instanceof Error ? err.message : 'No se pudo cargar la lista.'));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (action: () => Promise<AccessEntry[]>) => {
    setBusy(true);
    setError('');
    try {
      setEntries(await action());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar el cambio.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run(() => api.grantAccess(email.trim(), role))) {
      setEmail('');
      setRole('user');
    }
  };

  // Portal al <body>: la barra superior usa backdrop-filter, que atraparía a un modal fijo dentro de ella.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 backdrop-blur-sm sm:items-center sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="access-title"
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-slate-100 shadow-2xl sm:rounded-3xl dark:bg-slate-900"
      >
        <div className="flex items-start justify-between gap-4 bg-white px-5 py-4 sm:px-6 dark:bg-slate-900">
          <div>
            <h2 id="access-title" className="flex items-center gap-2 text-lg font-bold tracking-tight">
              <Users className="h-5 w-5 text-sky-600" />
              Accesos a ARCA
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">Solo estas cuentas de Google pueden entrar.</p>
          </div>
          <button type="button" onClick={onClose} className="icon-btn h-10 w-10" aria-label="Cerrar">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          <form onSubmit={add} className="card p-4">
            <label className="label" htmlFor="access-email">
              Agregar una cuenta
            </label>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row">
              <input
                id="access-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                required
                placeholder="correo@empresa.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="field min-w-0 flex-1"
              />
              <select value={role} onChange={(e) => setRole(e.target.value as UserRole)} className="field sm:w-40" aria-label="Rol">
                <option value="user">Usuario</option>
                <option value="admin">Administrador</option>
              </select>
              <button type="submit" disabled={busy || !email.trim()} className="btn btn-primary">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                Agregar
              </button>
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Los administradores también pueden agregar y quitar cuentas. La persona entra con el botón “Entrar con Google”.
            </p>
          </form>

          {error && (
            <div role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {error}
            </div>
          )}

          <ul className="card divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
            {entries === null && !error && (
              <li className="flex items-center gap-2 px-4 py-6 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
              </li>
            )}
            {entries?.map((entry) => {
              const isMe = entry.email === me.email;
              return (
                <li key={entry.email} className="flex items-center gap-3 px-4 py-3">
                  <Avatar name={entry.name} email={entry.email} picture={entry.picture} size={34} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">
                      {entry.name || entry.email}
                      {isMe && <span className="ml-1.5 text-xs font-normal text-slate-400">(tú)</span>}
                    </div>
                    <div className="truncate text-xs text-slate-500">
                      {entry.name ? `${entry.email} · ` : ''}
                      {formatLastLogin(entry.lastLogin)}
                    </div>
                  </div>
                  <span
                    className={`chip shrink-0 ${entry.role === 'admin' ? 'bg-sky-50 text-sky-700' : 'bg-slate-100 text-slate-600'}`}
                    title={entry.managedByServer ? 'Definido en la configuración del servidor' : undefined}
                  >
                    {entry.managedByServer && <ShieldCheck className="h-3 w-3" />}
                    {ROLE_LABEL[entry.role]}
                  </span>
                  {!entry.managedByServer && !isMe && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        window.confirm(`¿Quitar el acceso de ${entry.email}? Su sesión se cerrará de inmediato.`) &&
                        run(() => api.revokeAccess(entry.email))
                      }
                      className="icon-btn icon-btn-danger h-8 w-8 shrink-0"
                      aria-label={`Quitar acceso a ${entry.email}`}
                      title="Quitar acceso"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>,
    document.body
  );
}

interface UserMenuProps {
  user: AuthUser;
  onLogout: () => void;
}

export function UserMenu({ user, onLogout }: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const [showAccess, setShowAccess] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-10 items-center justify-center rounded-full ring-2 ring-white shadow-sm transition hover:ring-sky-200 dark:ring-slate-800"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Cuenta de ${user.name || user.email}`}
      >
        <Avatar name={user.name} email={user.email} picture={user.picture} />
      </button>

      {open && (
        <div
          role="menu"
          className="card absolute right-0 z-40 mt-2 w-72 overflow-hidden p-2 dark:bg-slate-900"
        >
          <div className="flex items-center gap-3 px-3 py-3">
            <Avatar name={user.name} email={user.email} picture={user.picture} size={40} />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold">{user.name || 'Tu cuenta'}</div>
              <div className="truncate text-xs text-slate-500">{user.email}</div>
              <div className="mt-0.5 text-[11px] text-sky-700 dark:text-sky-400">{ROLE_LABEL[user.role]}</div>
            </div>
          </div>
          <div className="my-1 h-px bg-slate-100 dark:bg-slate-800" />
          {user.role === 'admin' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                setShowAccess(true);
              }}
              className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Users className="h-4 w-4 text-slate-500" />
              Accesos
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LogOut className="h-4 w-4 text-slate-500" />
            Cerrar sesión
          </button>
        </div>
      )}

      {showAccess && <AccessManager me={user} onClose={() => setShowAccess(false)} />}
    </div>
  );
}
