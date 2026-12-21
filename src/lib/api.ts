import type {
  Budget,
  CatalogResource,
  ComputedBudget,
  ExtractedDoc,
  HistoricalDoc,
  MemorySearchResponse,
  UpaTemplate,
} from '../types/budget';

const API_BASE = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const api = {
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
