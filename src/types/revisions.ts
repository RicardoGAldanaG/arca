import type { BudgetStatus, CompanyProfile, ComputedBudget, DiscountType } from './budget';

/** 'manual' si la pidió una persona; las demás las guarda ARCA sola antes de compartir, restaurar o reemplazar. */
export type RevisionReason = 'manual' | 'shared' | 'before_restore' | 'overwritten';

/** Versión congelada de un presupuesto, con los totales que tenía en ese momento. */
export interface Revision {
  id: string;
  budgetId: string;
  number: number;
  label: string;
  reason: RevisionReason;
  status: BudgetStatus;
  currency: string;
  grandTotal: number;
  marginPct: number;
  itemCount: number;
  /** updatedAt del guardado que congeló. */
  sourceVersion: string;
  createdAt: string;
  createdBy: string;
  createdByName: string;
}

export interface RevisionDetail extends Revision {
  budget: ComputedBudget;
}

export type ShareDays = 7 | 30 | 90;

/** Enlace de solo lectura para un cliente. Muestra una revisión congelada. */
export interface QuoteShare {
  id: string;
  token: string;
  label: string;
  state: 'active' | 'expired' | 'revoked';
  /** El presupuesto cambió en algo que el cliente vería distinto. */
  outdated: boolean;
  revisionId: string;
  revisionNumber: number;
  company: CompanyProfile;
  createdAt: string;
  createdByName: string;
  expiresAt: string;
  viewCount: number;
  lastViewedAt: string | null;
}

/**
 * Lo que necesita el documento de cotización. Un presupuesto calculado cumple con esta forma; el enlace del cliente
 * solo trae estos campos (server/shares.py los filtra), así que el documento no puede mostrar costos ni márgenes.
 */
export interface QuoteData {
  code: string;
  title: string;
  clientName: string;
  clientCompany: string;
  clientEmail: string;
  clientAddress: string;
  currency: string;
  issueDate: string;
  validUntil: string;
  discountType: DiscountType;
  discountValue: number;
  taxName: string;
  taxRate: number;
  taxIncluded: boolean;
  notes: string;
  terms: string;
  surfaceM2?: number | null;
  advancePct?: number | null;
  sections: {
    id: string;
    title: string;
    computed: { subtotal: number };
    items: {
      id: string;
      code: string;
      name: string;
      description: string;
      uom: string;
      quantity: number;
      computed: { unitPrice: number; netUnitPrice?: number; lineSubtotal: number; lineNetSubtotal?: number };
    }[];
  }[];
  summary: {
    subtotalBeforeDiscount: number;
    discountAmount: number;
    netSubtotal: number;
    taxableBase: number;
    taxAmount: number;
    grandTotal: number;
  };
}

export interface ClientQuote {
  company: CompanyProfile;
  quote: QuoteData;
  expiresAt: string;
}

/** Tipos de cambio: cuántos pesos (MXN) vale una unidad de cada moneda. Una moneda que falta no tiene tipo de cambio. */
export interface FxRates {
  base: 'MXN';
  rates: Record<string, { rate: number; updatedAt: string; updatedBy: string }>;
}
