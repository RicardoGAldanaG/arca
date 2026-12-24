import { localDay } from './dates';
import { createSession } from './session';
import type {
  Budget,
  CatalogPending,
  CatalogResource,
  CatalogSync,
  CompanyProfile,
  ComputedBudget,
  ExtractedDoc,
  HistoricalDoc,
  MemorySearchResponse,
  UpaTemplate,
} from '../types/budget';
import type { AuditResult, OpinionResponse } from '../types/audit';
import type { AccessEntry, AuthConfig, AuthUser, UserRole } from '../types/auth';
import type { Intake } from '../types/intake';
import type { ClientQuote, FxRates, QuoteShare, Revision, RevisionDetail, ShareDays } from '../types/revisions';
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

/** Evento global: la sesión venció o la cuenta perdió el acceso (hay que volver a entrar). */
export const UNAUTHORIZED_EVENT = 'arca:unauthorized';
/** Evento global: alguien entró. */
export const SIGNED_IN_EVENT = 'arca:signed-in';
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

/** Sesión de Google en esta pestaña: las peticiones que encuentran la sesión vencida esperan a que alguien vuelva a entrar. */
export const session = createSession(() => window.dispatchEvent(new Event(UNAUTHORIZED_EVENT)));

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

/** Si el servidor no guardó porque alguien más cambió (o eliminó) el presupuesto, devuelve lo que hay ahora. */
export function conflictOf(err: unknown): { current: ComputedBudget | null } | null {
  if (!(err instanceof ApiError) || err.status !== 409 || err.data?.conflict !== true) return null;
  return { current: (err.data.current as ComputedBudget | null) ?? null };
}

/** Con `silent401` la petición no depende de la sesión: si no hay, falla sin avisar ni esperar. */
async function request<T>(path: string, init?: RequestInit, opts: { silent401?: boolean } = {}): Promise<T> {
  const send = async () =>
    fetch(`${apiBase()}${path}`, {
      ...init,
      credentials: CREDENTIALS,
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()), ...(init?.headers || {}) },
    });
  const res = opts.silent401 ? await send() : await session.send(send, Boolean(init?.method));
  if (!res.ok) {
    const text = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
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

  async getBudget(id: string): Promise<ComputedBudget> {
    return request<ComputedBudget>(`/budgets/${encodeURIComponent(id)}`);
  },

  /** Versión guardada de cada presupuesto. Corre sola cada tanto: si la sesión venció no interrumpe lo que se edita. */
  async budgetVersions(): Promise<Record<string, string>> {
    const data = await request<{ versions: Record<string, string> }>('/budgets/versions', undefined, { silent401: true });
    return data.versions;
  },

  /** Guarda un presupuesto nuevo, o uno que alguien eliminó mientras se editaba (conserva su id). */
  async createBudget(budget: Budget): Promise<ComputedBudget> {
    return request<ComputedBudget>('/budgets', { method: 'POST', body: JSON.stringify(budget) });
  },

  /**
   * Guarda los cambios. El servidor compara `updatedAt` con lo que tiene: si alguien más guardó mientras tanto no
   * guarda nada y responde un conflicto (ver conflictOf). Con `keepPrevious` deja antes como revisión lo que había.
   */
  async saveBudget(budget: Budget, opts: { keepPrevious?: boolean } = {}): Promise<ComputedBudget> {
    if (!budget.id) return api.createBudget(budget);
    return request<ComputedBudget>(`/budgets/${encodeURIComponent(budget.id)}`, {
      method: 'PUT',
      body: JSON.stringify(opts.keepPrevious ? { ...budget, keepPrevious: true } : budget),
    });
  },

  async deleteBudget(id: string): Promise<void> {
    await request(`/budgets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  /** Quita los presupuestos de ejemplo y dice cuáles eran. */
  async deleteSamples(): Promise<string[]> {
    return (await request<{ deleted: string[] }>('/samples', { method: 'DELETE' })).deleted;
  },

  // En estas acciones `baseVersion` es el updatedAt de lo que se ve en pantalla: si ya cambió, el servidor avisa.

  async listRevisions(budgetId: string): Promise<Revision[]> {
    return (await request<{ revisions: Revision[] }>(`/budgets/${encodeURIComponent(budgetId)}/revisions`)).revisions;
  },

  async getRevision(budgetId: string, revisionId: string): Promise<RevisionDetail> {
    return request<RevisionDetail>(`/budgets/${encodeURIComponent(budgetId)}/revisions/${encodeURIComponent(revisionId)}`);
  },

  async createRevision(budgetId: string, baseVersion: string, label: string): Promise<Revision[]> {
    const data = await request<{ revisions: Revision[] }>(`/budgets/${encodeURIComponent(budgetId)}/revisions`, {
      method: 'POST',
      body: JSON.stringify({ baseVersion, label }),
    });
    return data.revisions;
  },

  async restoreRevision(
    budgetId: string,
    revisionId: string,
    baseVersion: string
  ): Promise<{ budget: ComputedBudget; revisions: Revision[] }> {
    return request(`/budgets/${encodeURIComponent(budgetId)}/revisions/${encodeURIComponent(revisionId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({ baseVersion }),
    });
  },

  async listShares(budgetId: string): Promise<QuoteShare[]> {
    return (await request<{ shares: QuoteShare[] }>(`/budgets/${encodeURIComponent(budgetId)}/shares`)).shares;
  },

  async createShare(
    budgetId: string,
    body: { baseVersion: string; label: string; days: ShareDays; company: CompanyProfile }
  ): Promise<QuoteShare[]> {
    const data = await request<{ shares: QuoteShare[] }>(`/budgets/${encodeURIComponent(budgetId)}/shares`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return data.shares;
  },

  /** El mismo enlace pasa a mostrar el presupuesto como está ahora. */
  async refreshShare(
    budgetId: string,
    shareId: string,
    body: { baseVersion: string; company: CompanyProfile }
  ): Promise<QuoteShare[]> {
    const data = await request<{ shares: QuoteShare[] }>(
      `/budgets/${encodeURIComponent(budgetId)}/shares/${encodeURIComponent(shareId)}/refresh`,
      { method: 'POST', body: JSON.stringify(body) }
    );
    return data.shares;
  },

  async revokeShare(budgetId: string, shareId: string): Promise<QuoteShare[]> {
    const data = await request<{ shares: QuoteShare[] }>(
      `/budgets/${encodeURIComponent(budgetId)}/shares/${encodeURIComponent(shareId)}`,
      { method: 'DELETE' }
    );
    return data.shares;
  },

  shareUrl(token: string): string {
    return `${PREVIEW_MODE ? previewServer() : window.location.origin}/c/${token}`;
  },

  /** Cotización que ve un cliente con su enlace, sin cuenta. */
  async clientQuote(token: string): Promise<ClientQuote> {
    return request<ClientQuote>(`/public/quotes/${encodeURIComponent(token)}`, undefined, { silent401: true });
  },

  /** Revisa el presupuesto tal como está en pantalla, sin guardarlo. */
  async auditBudget(budget: Budget): Promise<AuditResult> {
    return request<AuditResult>('/audit', { method: 'POST', body: JSON.stringify({ budget, today: localDay() }) });
  },

  async aiOpinion(budgetId: string): Promise<OpinionResponse> {
    return request<OpinionResponse>(`/budgets/${encodeURIComponent(budgetId)}/opinion`);
  },

  async askAiOpinion(budgetId: string, baseVersion: string): Promise<OpinionResponse> {
    return request<OpinionResponse>(`/budgets/${encodeURIComponent(budgetId)}/opinion`, {
      method: 'POST',
      body: JSON.stringify({ baseVersion }),
    });
  },

  /** Datos de la empresa que comparte el equipo; null si nadie los ha capturado. */
  async company(): Promise<CompanyProfile | null> {
    return (await request<{ company: CompanyProfile | null }>('/company')).company;
  },

  async saveCompany(company: CompanyProfile): Promise<void> {
    await request('/company', { method: 'PUT', body: JSON.stringify({ company }) });
  },

  async fxRates(): Promise<FxRates> {
    return request<FxRates>('/fx-rates');
  },

  /** Cambia solo las monedas que recibe; null quita la moneda. */
  async saveFxRates(rates: Record<string, number | null>): Promise<FxRates> {
    return request<FxRates>('/fx-rates', { method: 'PUT', body: JSON.stringify({ rates }) });
  },

  async listCatalog(): Promise<CatalogResource[]> {
    const data = await request<{ items: CatalogResource[] }>('/catalog');
    return data.items;
  },

  /**
   * Con syncBudgets también cambia el precio en los presupuestos que usan el insumo, en la moneda de cada uno, y dice
   * cuáles fueron y a cuáles no se pudo llevar.
   */
  async saveCatalogItem(
    item: Partial<CatalogResource> & { syncBudgets?: boolean }
  ): Promise<CatalogResource & { syncedBudgets?: CatalogSync[]; pendingBudgets?: CatalogPending[] }> {
    if (!item.id) {
      return request('/catalog', {
        method: 'POST',
        body: JSON.stringify(item),
      });
    }
    return request(`/catalog/${encodeURIComponent(item.id)}`, {
      method: 'PUT',
      body: JSON.stringify(item),
    });
  },

  /** Guarda varios juntos, todos o ninguno, y devuelve el catálogo como quedó. Los que traen id actualizan ese insumo. */
  async saveCatalogItems(items: Partial<CatalogResource>[]): Promise<CatalogResource[]> {
    const data = await request<{ items: CatalogResource[] }>('/catalog/batch', { method: 'POST', body: JSON.stringify({ items }) });
    return data.items;
  },

  async deleteCatalogItem(id: string): Promise<void> {
    await request(`/catalog/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  /** `currency` es la de los renglones que no la dicen. */
  async importCatalogCsv(csv: string, currency: string): Promise<{ imported: CatalogResource[]; count: number }> {
    return request('/catalog/import-csv', {
      method: 'POST',
      body: JSON.stringify({ csv, currency }),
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

  /**
   * Descarga un archivo exportado con la identidad de la sesión (en la vista previa, el token). Con un enlace directo el
   * navegador saldría de la app si la sesión ya venció, y se perdería lo que no se ha guardado.
   */
  async download(url: string): Promise<void> {
    const res = await session.send(async () => fetch(url, { credentials: CREDENTIALS, headers: await authHeaders() }));
    if (!res.ok) {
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

  /** Los insumos con precio de un documento, comparados con el catálogo. */
  async docInputs(id: string): Promise<Intake> {
    return request<Intake>(`/memory/docs/${encodeURIComponent(id)}/inputs`);
  },

  async deleteMemoryDoc(id: string): Promise<void> {
    await request(`/memory/docs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  /** `currency` es la moneda del rango de precios; cada resultado conserva la suya. */
  async searchMemory(query: string, uom: string, limit: number, currency: string): Promise<MemorySearchResponse> {
    return request<MemorySearchResponse>('/memory/search', {
      method: 'POST',
      body: JSON.stringify({ query, uom, limit, currency }),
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
