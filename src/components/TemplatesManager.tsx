import React, { useMemo, useState } from 'react';
import { ArrowRight, Layers, Search, Trash2 } from 'lucide-react';
import { Equivalent } from './RatePrompt';
import { currencyOf } from '../lib/currency';
import { CATEGORY_META, computeLineItem, formatMoney } from '../lib/pricing';
import type { Budget, DomainType, UpaTemplate } from '../types/budget';
import type { FxRates } from '../types/revisions';

interface TemplatesManagerProps {
  templates: UpaTemplate[];
  activeBudget: Budget | null;
  fx: FxRates;
  onInsertTemplate: (tpl: UpaTemplate) => void;
  onDeleteTemplate: (id: string) => Promise<void>;
}

const DOMAIN_LABELS: Record<DomainType, string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

export const TemplatesManager: React.FC<TemplatesManagerProps> = ({
  templates,
  activeBudget,
  fx,
  onInsertTemplate,
  onDeleteTemplate,
}) => {
  const [search, setSearch] = useState('');
  const [domain, setDomain] = useState('all');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (domain !== 'all' && t.domain !== domain) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.code.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [templates, search, domain]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="page-title">Plantillas Reutilizables de APU</h1>
        <p className="text-sm text-slate-500">
          Recetas preconfiguradas de Análisis de Precios Unitarios para Construcción, Manufactura y Servicios. Inserta cualquier plantilla en tu presupuesto activo con un clic.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar plantillas APU..."
            className="field w-full rounded-full bg-white pl-10"
          />
        </div>
        <select
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          className="field w-auto rounded-full bg-white"
        >
          <option value="all">Todos los Sectores</option>
          <option value="construction">Construcción</option>
          <option value="manufacturing">Manufactura</option>
          <option value="services">Servicios</option>
          <option value="general">General</option>
        </select>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {filtered.map((tpl) => {
          const preview = computeLineItem(
            {
              id: tpl.id,
              code: tpl.code,
              name: tpl.name,
              description: tpl.description,
              uom: tpl.uom,
              quantity: 1,
              itemType: 'upa',
              components: tpl.components,
            },
            {
              overheadPct: activeBudget?.overheadPct ?? 14,
              contingencyPct: activeBudget?.contingencyPct ?? 3,
              profitPct: activeBudget?.profitPct ?? 18,
              pricingMode: activeBudget?.pricingMode ?? 'markup',
            }
          );

          const cur = currencyOf(tpl);
          const c = preview.computed;

          return (
            <div
              key={tpl.id}
              className="card card-hover flex flex-col justify-between p-6"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="chip bg-slate-100 text-slate-600">
                        {tpl.code}
                      </span>
                      <span className="chip bg-sky-50 text-sky-700">
                        {DOMAIN_LABELS[tpl.domain] || tpl.domain}
                      </span>
                      <span className="text-xs text-slate-500">UM: {tpl.uom}</span>
                    </div>
                    <h3 className="mt-3 text-lg leading-snug font-bold tracking-tight text-slate-900">{tpl.name}</h3>
                    {tpl.description && (
                      <p className="mt-1 text-xs text-slate-500">{tpl.description}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => window.confirm(`¿Eliminar la plantilla "${tpl.name}"?`) && onDeleteTemplate(tpl.id)}
                    className="icon-btn icon-btn-danger"
                    title="Eliminar plantilla"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <div className="mt-5">
                  <div className="eyebrow">Precio unitario estimado</div>
                  <div className="num mt-0.5 text-2xl font-bold text-slate-900">
                    {formatMoney(c.unitPrice, cur)}
                    <span className="ml-1 text-sm font-medium text-slate-400">/ {tpl.uom}</span>
                  </div>
                  {activeBudget && <Equivalent value={c.unitPrice} from={cur} to={currencyOf(activeBudget)} fx={fx} />}
                </div>

                <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
                  <div className="well p-3">
                    <div className="text-[11px] text-slate-500">Materiales</div>
                    <div className="num font-semibold text-slate-800">
                      {formatMoney(c.directMaterials, cur)}
                    </div>
                  </div>
                  <div className="well p-3">
                    <div className="text-[11px] text-slate-500">Mano de obra</div>
                    <div className="num font-semibold text-slate-800">
                      {formatMoney(c.directLabor, cur)}
                    </div>
                  </div>
                  <div className="well p-3">
                    <div className="text-[11px] text-slate-500">Costo directo</div>
                    <div className="num font-semibold text-amber-700">
                      {formatMoney(c.directUnitCost, cur)}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {tpl.components.slice(0, 5).map((comp, i) => (
                    <span
                      key={`${comp.id}-${i}`}
                      className={`chip border font-medium ${CATEGORY_META[comp.category].bg} ${CATEGORY_META[comp.category].color}`}
                    >
                      {comp.name} ({comp.quantity} {comp.uom})
                    </span>
                  ))}
                  {tpl.components.length > 5 && (
                    <span className="chip bg-slate-100 font-medium text-slate-600">
                      +{tpl.components.length - 5} más
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between gap-3 border-t border-slate-100 pt-5">
                <div className="flex items-center gap-1.5 text-xs text-slate-500">
                  <Layers className="h-3.5 w-3.5" />
                  {tpl.components.length} insumos APU
                </div>
                <button
                  type="button"
                  disabled={!activeBudget}
                  onClick={() => onInsertTemplate(tpl)}
                  className="btn btn-primary btn-sm disabled:opacity-40"
                >
                  Insertar en presupuesto
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
