import type {
  Budget,
  CatalogResource,
  ComputedBudget,
  ExtractedDoc,
  HistoricalDoc,
  MemorySearchResponse,
  UpaTemplate,
} from '../types/budget';
import type { AccessEntry, AuthConfig, AuthUser, UserRole } from '../types/auth';
import type { TakeoffConfig, TakeoffRequest, TakeoffResult } from '../types/takeoff';

/**
 * Vista previa de AI Studio: ahí no corre el servidor de ARCA (Python), así que la interfaz consulta
 * el servidor publicado con la cuenta de Google y en solo lectura. El servidor solo lo permite desde
 * las direcciones de vista previa que tenga autorizadas (ARCA_PREVIEW_ORIGINS). Su dirección no va en
 * el código (el repositorio es público): viene de VITE_ARCA_SERVER o se escribe una vez en la vista previa.
 */
const ENV: Partial<ImportMetaEnv> = import.meta.env ?? {};
export const PREVIEW_MODE = ENV.VITE_ARCA_PREVIEW === '1' || /^ais-.+\.run\.app$/i.test(window.location.hostname);
const SERVER_KEY = 'arca_servidor';
let serverInMemory = '';

/** Deja solo el origen: "arca.ejemplo.com/algo" → "https://arca.ejemplo.com". Devuelve '' si no es válida. */
export function normalizeServer(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).origin;
  } catch {
    return '';
  }
}

/** Servidor que consulta la vista previa ('' mientras no se sepa). */
export function previewServer(): string {
  let saved = '';
  try {
    saved = localStorage.getItem(SERVER_KEY) || '';
  } catch {
    /* almacenamiento bloqueado: se usa el de memoria */
  }
  return normalizeServer(ENV.VITE_ARCA_SERVER || '') || serverInMemory || normalizeServer(saved);
}

export function savePreviewServer(server: string) {
  serverInMemory = server;
  try {
    localStorage.setItem(SERVER_KEY, server);
  } catch {
    /* almacenamiento bloqueado: se pedirá de nuevo al recargar */
  }
}

function apiBase(): string {
  return PREVIEW_MODE ? `${previewServer()}/api` : '/api';
}

/** Evento global: la sesión venció o la cuenta perdió el acceso (la app vuelve al inicio de sesión). */
export const UNAUTHORIZED_EVENT = 'arca:unauthorized';
/** Evento global: el servidor rechazó un cambio porque esta vista es de solo lectura. */
export const READ_ONLY_EVENT = 'arca:read-only';

type TokenSource = () => Promise<string | null>;
let tokenSource: TokenSource | null = null;

/** Vista previa: cada consulta lleva el ID token de Google de quien inició sesión. */
export function setTokenSource(source: TokenSource | null) {
  tokenSource = source;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = PREVIEW_MODE && tokenSource ? await tokenSource() : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** En la vista previa no viaja la cookie del sitio: la identidad va en el token. */
const CREDENTIALS: RequestCredentials = PREVIEW_MODE ? 'omit' : 'same-origin';

/** Error HTTP con el código y el cuerpo JSON (si lo hay) de la respuesta. */
export class ApiError extends Error {
  status: number;
  data: Record<string, unknown> | null;

  constructor(status: number, message: string, data: Record<string, unknown> | null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, init?: RequestInit, opts: { silent401?: boolean } = {}): Promise<T> {
  const res = await fetch(`${apiBase()}${path}`, {
    ...init,
    credentials: CREDENTIALS,
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()), ...(init?.headers || {}) },
  });
  if (!res.ok) {
    const text = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (res.status === 401 && !opts.silent401) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    if (res.status === 403 && data?.readOnly === true) {
      window.dispatchEvent(new Event(READ_ONLY_EVENT));
    }
    const message = typeof data?.error === 'string' ? data.error : text || `Request failed (${res.status})`;
    throw new ApiError(res.status, message, data);
  }
  return res.json() as Promise<T>;
}

export const api = {
  async authConfig(): Promise<AuthConfig> {
    return request<AuthConfig>('/auth/config', undefined, { silent401: true });
  },

  /** Usuario de la sesión actual, o null si no hay sesión. */
  async me(): Promise<AuthUser | null> {
    const data = await request<{ user: AuthUser | null }>('/auth/me', undefined, { silent401: true });
    return data.user;
  },

  /** Cambia el ID token de Google por la sesión de ARCA (cookie). */
  async createSession(idToken: string): Promise<AuthUser> {
    const data = await request<{ user: AuthUser }>(
      '/auth/session',
      { method: 'POST', body: JSON.stringify({ idToken }) },
      { silent401: true }
    );
    return data.user;
  },

  async logout(): Promise<void> {
    await request('/auth/logout', { method: 'POST' }, { silent401: true });
  },

  async listAccess(): Promise<AccessEntry[]> {
    const data = await request<{ users: AccessEntry[] }>('/users');
    return data.users;
  },

  async grantAccess(email: string, role: UserRole): Promise<AccessEntry[]> {
    const data = await request<{ users: AccessEntry[] }>('/users', {
      method: 'POST',
      body: JSON.stringify({ email, role }),
    });
    return data.users;
  },

  async revokeAccess(email: string): Promise<AccessEntry[]> {
    const data = await request<{ users: AccessEntry[] }>(`/users/${encodeURIComponent(email)}`, {
      method: 'DELETE',
    });
    return data.users;
  },

  async listBudgets(): Promise<ComputedBudget[]> {
    const data = await request<{ budgets: ComputedBudget[] }>('/budgets');
    return data.budgets;
  },

  async saveBudget(budget: Budget): Promise<ComputedBudget> {
    const isNew = !budget.id;
    if (isNew) {
      return request<ComputedBudget>('/budgets', {
        method: 'POST',
        body: JSON.stringify(budget),
      });
    }
    return request<ComputedBudget>(`/budgets/${encodeURIComponent(budget.id)}`, {
      method: 'PUT',
      body: JSON.stringify(budget),
    });
  },

  async deleteBudget(id: string): Promise<void> {
    await request(`/budgets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async listCatalog(): Promise<CatalogResource[]> {
    const data = await request<{ items: CatalogResource[] }>('/catalog');
    return data.items;
  },

  async saveCatalogItem(
    item: Partial<CatalogResource> & { syncBudgets?: boolean }
  ): Promise<CatalogResource> {
    if (!item.id) {
      return request<CatalogResource>('/catalog', {
        method: 'POST',
        body: JSON.stringify(item),
      });
    }
    return request<CatalogResource>(`/catalog/${encodeURIComponent(item.id)}`, {
      method: 'PUT',
      body: JSON.stringify(item),
    });
  },

  async deleteCatalogItem(id: string): Promise<void> {
    await request(`/catalog/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async importCatalogCsv(csv: string): Promise<{ imported: CatalogResource[]; count: number }> {
    return request('/catalog/import-csv', {
      method: 'POST',
      body: JSON.stringify({ csv }),
    });
  },

  async listTemplates(): Promise<UpaTemplate[]> {
    const data = await request<{ templates: UpaTemplate[] }>('/templates');
    return data.templates;
  },

  async saveTemplate(tpl: Partial<UpaTemplate>): Promise<UpaTemplate> {
    if (!tpl.id) {
      return request<UpaTemplate>('/templates', {
        method: 'POST',
        body: JSON.stringify(tpl),
      });
    }
    return request<UpaTemplate>(`/templates/${encodeURIComponent(tpl.id)}`, {
      method: 'PUT',
      body: JSON.stringify(tpl),
    });
  },

  async deleteTemplate(id: string): Promise<void> {
    await request(`/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  exportCsvUrl(budgetId: string, mode: 'summary' | 'upa'): string {
    return `${apiBase()}/budgets/${encodeURIComponent(budgetId)}/export/csv?mode=${mode}`;
  },

  exportXlsxUrl(budgetId: string): string {
    return `${apiBase()}/budgets/${encodeURIComponent(budgetId)}/export/xlsx`;
  },

  /** Descarga un archivo exportado con la identidad de la sesión (en la vista previa, el token). */
  async download(url: string): Promise<void> {
    const res = await fetch(url, { credentials: CREDENTIALS, headers: await authHeaders() });
    if (!res.ok) {
      if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      throw new ApiError(res.status, `No se pudo descargar el archivo (${res.status}).`, null);
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'arca-exportacion';
    const href = URL.createObjectURL(await res.blob());
    const link = Object.assign(document.createElement('a'), { href, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
  },

  async listMemoryDocs(): Promise<{ docs: HistoricalDoc[]; geminiConfigured: boolean }> {
    return request<{ docs: HistoricalDoc[]; geminiConfigured: boolean }>('/memory/docs');
  },

  async extractMemoryFile(filename: string, contentBase64: string): Promise<ExtractedDoc> {
    return request<ExtractedDoc>('/memory/extract', {
      method: 'POST',
      body: JSON.stringify({ filename, contentBase64 }),
    });
  },

  async saveMemoryDoc(doc: ExtractedDoc): Promise<HistoricalDoc> {
    return request<HistoricalDoc>('/memory/docs', {
      method: 'POST',
      body: JSON.stringify(doc),
    });
  },

  async deleteMemoryDoc(id: string): Promise<void> {
    await request(`/memory/docs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async searchMemory(query: string, uom = '', limit = 20): Promise<MemorySearchResponse> {
    return request<MemorySearchResponse>('/memory/search', {
      method: 'POST',
      body: JSON.stringify({ query, uom, limit }),
    });
  },

  async takeoffConfig(): Promise<TakeoffConfig> {
    return request<TakeoffConfig>('/takeoff/config');
  },

  async saveTakeoffRules(rules: string): Promise<TakeoffConfig> {
    return request<TakeoffConfig>('/takeoff/rules', { method: 'PUT', body: JSON.stringify({ rules }) });
  },

  /** Lee un plano o imagen con IA, interpreta un modelo medido o solo busca precios (según mode). */
  async analyzeTakeoff(body: TakeoffRequest, signal?: AbortSignal): Promise<TakeoffResult> {
    return request<TakeoffResult>('/takeoff/analyze', { method: 'POST', body: JSON.stringify(body), signal });
  },
};
