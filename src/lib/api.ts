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

const API_BASE = '/api';

/** Evento global: la sesión venció o la cuenta perdió el acceso (la app vuelve al inicio de sesión). */
export const UNAUTHORIZED_EVENT = 'arca:unauthorized';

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
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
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
    return `${API_BASE}/budgets/${encodeURIComponent(budgetId)}/export/csv?mode=${mode}`;
  },

  exportXlsxUrl(budgetId: string): string {
    return `${API_BASE}/budgets/${encodeURIComponent(budgetId)}/export/xlsx`;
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
};
