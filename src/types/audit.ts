export type FindingSeverity = 'high' | 'medium' | 'low';

/** Partida donde aparece un hallazgo. `note` y `amount` ya vienen escritos por el servidor. */
export interface FindingItem {
  sectionId: string;
  itemId: string;
  code: string;
  name: string;
  note: string;
  amount: string;
}

/** Un tipo de problema, con todas las partidas donde aparece. */
export interface Finding {
  kind: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  impact: string;
  items: FindingItem[];
}

/** Costo del catálogo, ya en la moneda del presupuesto. */
export interface CatalogFix {
  /** Hallazgo que corrige. */
  kind: string;
  itemId: string;
  componentId: string;
  unitCost: number;
}

export interface AuditResult {
  findings: Finding[];
  /** Insumos que cambiarían de costo al tomar el precio del catálogo. */
  catalogFixes: CatalogFix[];
  checked: { items: number; inputs: number; compared: number };
}

/** Segunda opinión de la IA sobre una versión guardada. */
export interface AiOpinion {
  summary: string;
  findings: Finding[];
  missing: string[];
  model: string;
  sourceVersion: string;
  createdAt: string;
  createdByName: string;
}

export interface OpinionResponse {
  opinion: AiOpinion | null;
  aiEnabled: boolean;
}
