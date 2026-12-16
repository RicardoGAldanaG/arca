export type DomainType = 'construction' | 'manufacturing' | 'services' | 'general';

export type BudgetStatus = 'draft' | 'sent' | 'approved' | 'rejected';

export type ComponentCategory = 'material' | 'labor' | 'equipment' | 'subcontract';

export type PricingMode = 'markup' | 'margin';

export type DiscountType = 'none' | 'percent' | 'fixed';

export interface UpaComponent {
  id: string;
  category: ComponentCategory;
  catalogItemId?: string;
  code: string;
  name: string;
  uom: string;
  quantity: number;
  wastePct: number;
  unitCost: number;
  effectiveQty?: number;
  totalCost?: number;
}

export interface ComputedComponent extends UpaComponent {
  effectiveQty: number;
  totalCost: number;
}

export interface LineItemComputed {
  directMaterials: number;
  directLabor: number;
  directEquipment: number;
  directSubcontract: number;
  directUnitCost: number;
  overheadPct: number;
  overheadAmount: number;
  contingencyPct: number;
  contingencyAmount: number;
  totalUnitCost: number;
  profitPct: number;
  pricingMode: PricingMode;
  profitAmount: number;
  unitPrice: number;
  effectiveMarginPct: number;
  effectiveMarkupPct: number;
  lineDirectTotal: number;
  lineOverheadTotal: number;
  lineContingencyTotal: number;
  lineCostTotal: number;
  lineProfitTotal: number;
  lineSubtotal: number;
  /** Solo con descuento %: precio unitario de lista menos descuento (redondeado si aplica). */
  netUnitPrice?: number;
  lineNetSubtotal?: number;
}

export interface LineItem {
  id: string;
  code: string;
  name: string;
  description: string;
  uom: string;
  quantity: number;
  itemType: 'upa' | 'simple';
  simpleUnitCost?: number;
  overrideRates?: boolean;
  overheadPct?: number;
  contingencyPct?: number;
  profitPct?: number;
  pricingMode?: PricingMode;
  components: UpaComponent[];
  computed?: LineItemComputed;
}

export interface ComputedLineItem extends LineItem {
  components: ComputedComponent[];
  computed: LineItemComputed;
}

export interface BudgetSection {
  id: string;
  title: string;
  items: LineItem[];
  computed?: {
    directTotal: number;
    costTotal: number;
    profitTotal: number;
    subtotal: number;
  };
}

export interface ComputedBudgetSection extends BudgetSection {
  items: ComputedLineItem[];
  computed: {
    directTotal: number;
    costTotal: number;
    profitTotal: number;
    subtotal: number;
  };
}

export interface BudgetSummary {
  directMaterials: number;
  directLabor: number;
  directEquipment: number;
  directSubcontract: number;
  directCostTotal: number;
  overheadTotal: number;
  contingencyTotal: number;
  breakEvenCostTotal: number;
  profitTotal: number;
  subtotalBeforeDiscount: number;
  discountAmount: number;
  netSubtotal: number;
  taxableBase: number;
  taxAmount: number;
  grandTotal: number;
  netProfit: number;
  grossMarginPct: number;
  markupPct: number;
  itemCount: number;
}

export interface Budget {
  id: string;
  code: string;
  title: string;
  domain: DomainType;
  status: BudgetStatus;
  clientName: string;
  clientCompany: string;
  clientEmail: string;
  clientAddress: string;
  currency: string;
  issueDate: string;
  validUntil: string;
  pricingMode: PricingMode;
  overheadPct: number;
  contingencyPct: number;
  profitPct: number;
  discountType: DiscountType;
  discountValue: number;
  taxName: string;
  taxRate: number;
  taxIncluded: boolean;
  notes: string;
  terms: string;
  /** Redondeo de precios netos: 0 sin redondeo, 1 al peso, 10 a decenas, 50 a cincuentas. */
  priceRounding?: number;
  /** Superficie del proyecto (m²) para indicadores por m². */
  surfaceM2?: number;
  /** Porcentaje de anticipo sobre el total con impuestos. */
  advancePct?: number;
  /** Referencias de mercado ($/m² y rango de proyecto), no oficiales. */
  marketMinPerM2?: number;
  marketAvgPerM2?: number;
  marketMaxPerM2?: number;
  marketProjectMin?: number;
  marketProjectMax?: number;
  marketSource?: string;
  sections: BudgetSection[];
  updatedAt?: string;
  summary?: BudgetSummary;
}

export interface ComputedBudget extends Budget {
  sections: ComputedBudgetSection[];
  summary: BudgetSummary;
}

export interface CatalogResource {
  id: string;
  code: string;
  name: string;
  category: ComponentCategory;
  domain: DomainType;
  uom: string;
  unitCost: number;
  supplier: string;
  notes: string;
  updatedAt?: string;
}

export interface UpaTemplate {
  id: string;
  code: string;
  name: string;
  domain: DomainType;
  uom: string;
  description: string;
  components: UpaComponent[];
  updatedAt?: string;
}

export interface CompanyProfile {
  name: string;
  tagline: string;
  address: string;
  email: string;
  phone: string;
  taxId: string;
}
