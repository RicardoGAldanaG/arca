import type { UpaComponent } from './budget';

export type TakeoffConfidence = 'alta' | 'media' | 'baja';

export type TakeoffDocumentType =
  | 'plano_arquitectonico'
  | 'plano_de_instalaciones'
  | 'plano_de_mobiliario'
  | 'corte_o_fachada'
  | 'foto_de_obra'
  | 'render'
  | 'croquis'
  | 'modelo_3d'
  | 'dibujo_cad'
  | 'otro';

/**
 * Material de la referencia frente al de la partida: el mismo, otro, o sin confirmar porque la partida
 * (`item_unknown`) o la referencia (`ref_unknown`) no lo dicen. `null` si ninguna menciona material.
 */
export type MaterialMatch = 'same' | 'different' | 'item_unknown' | 'ref_unknown' | null;

/** Referencia de precio encontrada en la Memoria para una partida cuantificada. */
export interface TakeoffCandidate {
  id: string;
  sourceKind: 'historical' | 'budget' | 'template' | 'catalog';
  sourceLabel: string;
  date: string;
  code: string;
  name: string;
  description: string;
  uom: string;
  unitCost: number;
  unitPrice: number;
  currency: string;
  components: UpaComponent[];
  score: number;
  /** Falta cuando la partida se renombró y todavía no se vuelven a buscar precios. */
  material?: MaterialMatch;
}

export interface TakeoffItem {
  concept: string;
  section: string;
  uom: string;
  quantity: number;
  basis: string;
  space?: string | null;
  confidence: TakeoffConfidence;
  candidates?: TakeoffCandidate[];
  suggestedIndex?: number | null;
  /** Solo en la interfaz: si la partida aparece marcada para agregarse. */
  selected?: boolean;
}

export interface TakeoffSpace {
  name: string;
  areaM2: number | null;
  perimeterM: number | null;
  heightM: number | null;
}

export interface TakeoffResult {
  source: 'ia' | 'local';
  documentType: TakeoffDocumentType;
  summary: string;
  scale: string | null;
  totalAreaM2: number | null;
  spaces: TakeoffSpace[];
  items: TakeoffItem[];
  warnings: string[];
  model?: string;
  elapsedMs?: number;
  usage?: { input?: number; output?: number; thinking?: number };
}

export interface TakeoffFact {
  label: string;
  value: string;
}

export interface TakeoffTable {
  title: string;
  columns: string[];
  rows: string[][];
}

/** Medición hecha en el navegador (DXF, IFC o modelo 3D). Nada sale del equipo salvo el resumen si se pide la IA. */
export interface LocalReading {
  kind: 'dxf' | 'model3d' | 'ifc';
  format: string;
  filename: string;
  documentType: TakeoffDocumentType;
  unit: string;
  unitSource: 'archivo' | 'estimada' | 'elegida';
  summary: string;
  facts: TakeoffFact[];
  tables: TakeoffTable[];
  spaces: TakeoffSpace[];
  totalAreaM2: number | null;
  items: TakeoffItem[];
  warnings: string[];
  /** Resumen compacto que se manda a la IA para interpretar el modelo. */
  modelSummary: Record<string, unknown>;
}

export interface TakeoffConfig {
  aiEnabled: boolean;
  fastModel: string;
  proModel: string;
  rules: string;
  rulesUpdatedAt: string | null;
  rulesUpdatedBy: string;
  maxMediaMB: number;
}

export type TakeoffQuality = 'rapido' | 'preciso';

export interface TakeoffRequest {
  mode: 'media' | 'summary' | 'prices';
  filename?: string;
  contentBase64?: string;
  modelSummary?: Record<string, unknown>;
  items?: TakeoffItem[];
  documentType?: TakeoffDocumentType;
  notes?: string;
  currency?: string;
  domain?: string;
  quality?: TakeoffQuality;
  withPrices?: boolean;
}
