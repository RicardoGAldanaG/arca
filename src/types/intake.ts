/** Insumos de un documento de la Memoria, comparados con el catálogo. Los arma server/intake.py. */
import type { CatalogResource, ComponentCategory, HistoricalDoc } from './budget';

export interface IntakeMatch {
  /** 'same': es el mismo insumo; 'similar': uno que se le parece y hay que confirmar. */
  kind: 'same' | 'similar';
  item: CatalogResource;
  /** Si los dos precios son por la misma medida; si no, no se puede tomar uno por el otro. */
  comparable: boolean;
}

export interface IntakeInput {
  code: string;
  name: string;
  category: ComponentCategory;
  uom: string;
  cost: number;
  /** De dónde sale: el costo que dice el documento o, si no lo trae, su precio de venta. */
  basis: 'cost' | 'price';
  detail: string;
  /** Cuántas veces viene en el documento. */
  uses: number;
  /** El menor y el mayor, si no siempre viene con el mismo precio. */
  costRange: [number, number] | null;
  match: IntakeMatch | null;
}

export type IntakeDoc = Omit<HistoricalDoc, 'itemCount'>;

export interface Intake {
  doc: IntakeDoc;
  /** Quién cotizó, si el título lo dice. */
  supplier: string;
  inputs: IntakeInput[];
  /** Renglones del documento sin precio, que no se proponen. */
  unpriced: number;
}
