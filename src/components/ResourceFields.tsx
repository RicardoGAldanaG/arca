import { currencyOf } from '../lib/currency';
import { CATEGORY_META, CURRENCY_OPTIONS } from '../lib/pricing';
import type { CatalogResource, ComponentCategory, DomainType } from '../types/budget';

export const CATEGORIES: ComponentCategory[] = ['material', 'labor', 'equipment', 'subcontract'];
export const DOMAINS: DomainType[] = ['construction', 'manufacturing', 'services', 'general'];

export const DOMAIN_LABELS: Record<DomainType, string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

interface ResourceFieldsProps {
  value: Partial<CatalogResource>;
  onChange: (change: Partial<CatalogResource>) => void;
}

/** Los datos de un insumo del catálogo, para crearlo, editarlo o corregirlo antes de que entre. */
export function ResourceFields({ value, onChange }: ResourceFieldsProps) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
      <label className="col-span-2 sm:col-span-4">
        <span className="label">Nombre del insumo</span>
        <input required value={value.name || ''} onChange={(e) => onChange({ name: e.target.value })} className="field w-full" />
      </label>
      <label className="sm:col-span-2">
        <span className="label">Código</span>
        <input
          value={value.code || ''}
          onChange={(e) => onChange({ code: e.target.value })}
          className="field num w-full"
          placeholder="MAT-101"
        />
      </label>
      <label className="sm:col-span-2">
        <span className="label">Unidad</span>
        <input value={value.uom ?? 'unidad'} onChange={(e) => onChange({ uom: e.target.value })} className="field w-full" />
      </label>
      <label className="sm:col-span-2">
        <span className="label">Costo unitario</span>
        <input
          type="number"
          step="any"
          min="0"
          inputMode="decimal"
          value={value.unitCost ?? 0}
          onChange={(e) => onChange({ unitCost: parseFloat(e.target.value) || 0 })}
          className="field num w-full"
        />
      </label>
      <label className="sm:col-span-2">
        <span className="label">Moneda</span>
        <select value={currencyOf(value)} onChange={(e) => onChange({ currency: e.target.value })} className="field w-full">
          {CURRENCY_OPTIONS.map((c) => (
            <option key={c.code} value={c.code}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="sm:col-span-3">
        <span className="label">Categoría</span>
        <select
          value={value.category || 'material'}
          onChange={(e) => onChange({ category: e.target.value as ComponentCategory })}
          className="field w-full"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_META[c].label}
            </option>
          ))}
        </select>
      </label>
      <label className="sm:col-span-3">
        <span className="label">Sector</span>
        <select
          value={value.domain || 'general'}
          onChange={(e) => onChange({ domain: e.target.value as DomainType })}
          className="field w-full"
        >
          {DOMAINS.map((d) => (
            <option key={d} value={d}>
              {DOMAIN_LABELS[d]}
            </option>
          ))}
        </select>
      </label>
      <label className="col-span-2 sm:col-span-3">
        <span className="label">Proveedor</span>
        <input value={value.supplier || ''} onChange={(e) => onChange({ supplier: e.target.value })} className="field w-full" />
      </label>
      <label className="col-span-2 sm:col-span-3">
        <span className="label">Notas</span>
        <input value={value.notes || ''} onChange={(e) => onChange({ notes: e.target.value })} className="field w-full" />
      </label>
    </div>
  );
}
