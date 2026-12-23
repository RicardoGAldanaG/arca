import type {
  Budget,
  BudgetStatus,
  ComponentCategory,
  ComputedBudget,
  ComputedBudgetSection,
  ComputedComponent,
  ComputedLineItem,
  LineItem,
  PricingMode,
  UpaComponent,
} from '../types/budget';

export const CURRENCY_OPTIONS = [
  { code: 'USD', label: 'USD ($)' },
  { code: 'MXN', label: 'MXN ($)' },
  { code: 'EUR', label: 'EUR (€)' },
  { code: 'COP', label: 'COP ($)' },
  { code: 'PEN', label: 'PEN (S/)' },
  { code: 'CAD', label: 'CAD ($)' },
  { code: 'GBP', label: 'GBP (£)' },
];

/** Redondeo de precios netos. */
export const ROUNDING_OPTIONS = [
  { value: 0, label: 'Sin redondeo' },
  { value: 1, label: 'Al peso (1)' },
  { value: 10, label: 'A decenas (10)' },
  { value: 50, label: 'A cincuentas (50)' },
  { value: 100, label: 'A centenas (100)' },
];

export const UOM_OPTIONS = [
  'm2',
  'm3',
  'm',
  'ml',
  'kg',
  'ton',
  'unidad',
  'pza',
  'juego',
  'lote',
  'hr',
  'día',
  'servicio',
  'bulto',
  'hoja',
  'viaje',
];

export const CATEGORY_META: Record<
  ComponentCategory,
  { label: string; short: string; color: string; bg: string; bar: string }
> = {
  material: {
    label: 'Materiales Directos',
    short: 'Materiales',
    color: 'text-sky-700',
    bg: 'bg-sky-50 border-sky-200',
    bar: 'bg-sky-500',
  },
  labor: {
    label: 'Mano de Obra Directa',
    short: 'Mano de Obra',
    color: 'text-amber-700',
    bg: 'bg-amber-50 border-amber-200',
    bar: 'bg-amber-500',
  },
  equipment: {
    label: 'Maquinaria y Equipos',
    short: 'Equipos',
    color: 'text-violet-700',
    bg: 'bg-violet-50 border-violet-200',
    bar: 'bg-violet-500',
  },
  subcontract: {
    label: 'Subcontratos y Otros',
    short: 'Subcontratos',
    color: 'text-teal-700',
    bg: 'bg-teal-50 border-teal-200',
    bar: 'bg-teal-500',
  },
};

export function roundMoney(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round((Number(value || 0) + Number.EPSILON) * factor) / factor;
}

export const STATUS_META: Record<BudgetStatus, { label: string; short: string; badge: string }> = {
  draft: { label: 'Borrador', short: 'Borrador', badge: 'bg-slate-100 text-slate-700 border-transparent' },
  sent: { label: 'Cotización enviada', short: 'Enviada', badge: 'bg-sky-50 text-sky-700 border-sky-200' },
  approved: { label: 'Aprobada', short: 'Aprobada', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  rejected: { label: 'Rechazada', short: 'Rechazada', badge: 'bg-rose-50 text-rose-700 border-rose-200' },
};

export function formatMoney(value: number, currency = 'USD', decimals = 2): string {
  try {
    return new Intl.NumberFormat('es-MX', {
      style: 'currency',
      currency,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(Number(value || 0));
  } catch {
    return `${currency} ${Number(value || 0).toFixed(decimals)}`;
  }
}

export function formatQty(value: number, maxDecimals = 4): string {
  return new Intl.NumberFormat('es-MX', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  }).format(Number(value || 0));
}

export function computeComponent(component: UpaComponent): ComputedComponent {
  const quantity = Number(component.quantity || 0);
  const wastePct = Number(component.wastePct || 0);
  const unitCost = Number(component.unitCost || 0);
  const effectiveQty = quantity * (1 + wastePct / 100);
  const totalCost = effectiveQty * unitCost;
  return {
    ...component,
    quantity,
    wastePct,
    unitCost,
    effectiveQty: roundMoney(effectiveQty, 6),
    totalCost: roundMoney(totalCost, 4),
  };
}

export function computeLineItem(
  item: LineItem,
  budgetSettings: {
    overheadPct: number;
    contingencyPct: number;
    profitPct: number;
    pricingMode: PricingMode;
  }
): ComputedLineItem {
  const components = (item.components || []).map(computeComponent);
  const itemType = item.itemType || 'upa';
  const quantity = Number(item.quantity || 0);

  const catTotals: Record<ComponentCategory, number> = {
    material: 0,
    labor: 0,
    equipment: 0,
    subcontract: 0,
  };

  for (const comp of components) {
    const cat = comp.category in catTotals ? comp.category : 'material';
    catTotals[cat] += comp.totalCost;
  }

  const directUnitCost =
    itemType === 'simple'
      ? Number(item.simpleUnitCost || 0)
      : catTotals.material + catTotals.labor + catTotals.equipment + catTotals.subcontract;

  const useOverride = Boolean(item.overrideRates);
  const overheadPct = Number(
    useOverride && item.overheadPct !== undefined ? item.overheadPct : budgetSettings.overheadPct || 0
  );
  const contingencyPct = Number(
    useOverride && item.contingencyPct !== undefined ? item.contingencyPct : budgetSettings.contingencyPct || 0
  );
  const profitPct = Number(
    useOverride && item.profitPct !== undefined ? item.profitPct : budgetSettings.profitPct || 0
  );
  const pricingMode: PricingMode =
    useOverride && item.pricingMode ? item.pricingMode : budgetSettings.pricingMode || 'markup';

  const overheadAmount = directUnitCost * (overheadPct / 100);
  const afterOverhead = directUnitCost + overheadAmount;
  const contingencyAmount = afterOverhead * (contingencyPct / 100);
  const totalUnitCost = afterOverhead + contingencyAmount;

  let profitAmount = 0;
  let unitPrice = totalUnitCost;
  if (pricingMode === 'margin') {
    const capped = Math.min(Math.max(profitPct, 0), 99.9);
    unitPrice = capped < 100 ? totalUnitCost / (1 - capped / 100) : totalUnitCost;
    profitAmount = unitPrice - totalUnitCost;
  } else {
    profitAmount = totalUnitCost * (profitPct / 100);
    unitPrice = totalUnitCost + profitAmount;
  }

  const effectiveMarginPct = unitPrice > 0 ? (profitAmount / unitPrice) * 100 : 0;
  const effectiveMarkupPct = totalUnitCost > 0 ? (profitAmount / totalUnitCost) * 100 : 0;

  return {
    ...item,
    quantity,
    components,
    computed: {
      directMaterials: roundMoney(catTotals.material),
      directLabor: roundMoney(catTotals.labor),
      directEquipment: roundMoney(catTotals.equipment),
      directSubcontract: roundMoney(catTotals.subcontract),
      directUnitCost: roundMoney(directUnitCost),
      overheadPct,
      overheadAmount: roundMoney(overheadAmount),
      contingencyPct,
      contingencyAmount: roundMoney(contingencyAmount),
      totalUnitCost: roundMoney(totalUnitCost),
      profitPct,
      pricingMode,
      profitAmount: roundMoney(profitAmount),
      unitPrice: roundMoney(unitPrice),
      effectiveMarginPct: roundMoney(effectiveMarginPct, 2),
      effectiveMarkupPct: roundMoney(effectiveMarkupPct, 2),
      lineDirectTotal: roundMoney(directUnitCost * quantity),
      lineOverheadTotal: roundMoney(overheadAmount * quantity),
      lineContingencyTotal: roundMoney(contingencyAmount * quantity),
      lineCostTotal: roundMoney(totalUnitCost * quantity),
      lineProfitTotal: roundMoney(profitAmount * quantity),
      lineSubtotal: roundMoney(unitPrice * quantity),
    },
  };
}

export function computeBudget(budget: Budget): ComputedBudget {
  const settings = {
    overheadPct: Number(budget.overheadPct || 0),
    contingencyPct: Number(budget.contingencyPct || 0),
    profitPct: Number(budget.profitPct || 0),
    pricingMode: budget.pricingMode || 'markup',
  };

  let directMaterials = 0;
  let directLabor = 0;
  let directEquipment = 0;
  let directSubcontract = 0;
  let directCostTotal = 0;
  let overheadTotal = 0;
  let contingencyTotal = 0;
  let breakEvenCostTotal = 0;
  let profitTotal = 0;
  let subtotalBeforeDiscount = 0;
  let itemCount = 0;

  const computedSections: ComputedBudgetSection[] = (budget.sections || []).map((section) => {
    const computedItems = (section.items || []).map((it) => computeLineItem(it, settings));
    let secDirect = 0;
    let secCost = 0;
    let secProfit = 0;
    let secSubtotal = 0;

    for (const it of computedItems) {
      const c = it.computed;
      const q = it.quantity;
      if ((it.itemType || 'upa') === 'upa') {
        directMaterials += c.directMaterials * q;
        directLabor += c.directLabor * q;
        directEquipment += c.directEquipment * q;
        directSubcontract += c.directSubcontract * q;
      }
      directCostTotal += c.lineDirectTotal;
      overheadTotal += c.lineOverheadTotal;
      contingencyTotal += c.lineContingencyTotal;
      breakEvenCostTotal += c.lineCostTotal;
      profitTotal += c.lineProfitTotal;
      subtotalBeforeDiscount += c.lineSubtotal;
      itemCount += 1;

      secDirect += c.lineDirectTotal;
      secCost += c.lineCostTotal;
      secProfit += c.lineProfitTotal;
      secSubtotal += c.lineSubtotal;
    }

    return {
      ...section,
      items: computedItems,
      computed: {
        directTotal: roundMoney(secDirect),
        costTotal: roundMoney(secCost),
        profitTotal: roundMoney(secProfit),
        subtotal: roundMoney(secSubtotal),
      },
    };
  });

  const discVal = Number(budget.discountValue || 0);
  // Precio unitario neto por partida y redondeo de netos: idéntico a server/pricing.py.
  const priceRounding = Number(budget.priceRounding || 0);
  let netLineSum = 0;
  if (budget.discountType === 'percent') {
    const discFactor = 1 - Math.min(Math.max(discVal, 0), 100) / 100;
    for (const sec of computedSections) {
      for (const it of sec.items) {
        const c = it.computed;
        let netUnit = c.unitPrice * discFactor;
        if (priceRounding > 0) netUnit = Math.floor(netUnit / priceRounding + 0.5) * priceRounding;
        const lineNet = netUnit * it.quantity;
        netLineSum += lineNet;
        c.netUnitPrice = roundMoney(netUnit);
        c.lineNetSubtotal = roundMoney(lineNet);
      }
    }
  }

  let discountAmount = 0;
  if (budget.discountType === 'percent' && priceRounding > 0) {
    discountAmount = Math.max(0, subtotalBeforeDiscount - netLineSum);
  } else if (budget.discountType === 'percent') {
    discountAmount = subtotalBeforeDiscount * (Math.min(Math.max(discVal, 0), 100) / 100);
  } else if (budget.discountType === 'fixed') {
    discountAmount = Math.min(Math.max(discVal, 0), subtotalBeforeDiscount);
  }

  const netSubtotal = Math.max(0, subtotalBeforeDiscount - discountAmount);
  const taxRate = Number(budget.taxRate || 0);
  let taxableBase = netSubtotal;
  let taxAmount = 0;
  let grandTotal = netSubtotal;

  if (budget.taxIncluded && taxRate > 0) {
    taxableBase = netSubtotal / (1 + taxRate / 100);
    taxAmount = netSubtotal - taxableBase;
    grandTotal = netSubtotal;
  } else {
    taxableBase = netSubtotal;
    taxAmount = taxableBase * (taxRate / 100);
    grandTotal = taxableBase + taxAmount;
  }

  // Con impuestos incluidos, esa parte del precio se entera al fisco: no es utilidad.
  const netProfit = taxableBase - breakEvenCostTotal;
  const grossMarginPct = taxableBase > 0 ? (netProfit / taxableBase) * 100 : 0;
  const markupPct = breakEvenCostTotal > 0 ? (netProfit / breakEvenCostTotal) * 100 : 0;

  return {
    ...budget,
    sections: computedSections,
    summary: {
      directMaterials: roundMoney(directMaterials, 2),
      directLabor: roundMoney(directLabor, 2),
      directEquipment: roundMoney(directEquipment, 2),
      directSubcontract: roundMoney(directSubcontract, 2),
      directCostTotal: roundMoney(directCostTotal, 2),
      overheadTotal: roundMoney(overheadTotal, 2),
      contingencyTotal: roundMoney(contingencyTotal, 2),
      breakEvenCostTotal: roundMoney(breakEvenCostTotal, 2),
      profitTotal: roundMoney(profitTotal, 2),
      subtotalBeforeDiscount: roundMoney(subtotalBeforeDiscount, 2),
      discountAmount: roundMoney(discountAmount, 2),
      netSubtotal: roundMoney(netSubtotal, 2),
      taxableBase: roundMoney(taxableBase, 2),
      taxAmount: roundMoney(taxAmount, 2),
      grandTotal: roundMoney(grandTotal, 2),
      netProfit: roundMoney(netProfit, 2),
      grossMarginPct: roundMoney(grossMarginPct, 2),
      markupPct: roundMoney(markupPct, 2),
      itemCount,
    },
  };
}

export function uid(prefix = 'id'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}
