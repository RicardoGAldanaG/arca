import React, { useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Layers,
  PackagePlus,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { Equivalent } from './RatePrompt';
import { currencyOf } from '../lib/currency';
import {
  CATEGORY_META,
  UOM_OPTIONS,
  computeLineItem,
  formatMoney,
  formatQty,
  uid,
} from '../lib/pricing';
import { componentFromCatalog } from '../lib/references';
import type { Rates } from '../lib/useRates';
import type {
  Budget,
  CatalogResource,
  ComponentCategory,
  LineItem,
  PricingMode,
  UpaComponent,
} from '../types/budget';

interface UpaDrawerProps {
  budget: Budget;
  item: LineItem;
  catalog: CatalogResource[];
  rates: Rates;
  /** Recibe cómo cambiar la partida a partir de como esté en ese momento. */
  onChange: (change: (now: LineItem) => LineItem) => void;
  onSaveAsTemplate: (item: LineItem) => void;
  onClose: () => void;
}

const CATEGORIES: ComponentCategory[] = ['material', 'labor', 'equipment', 'subcontract'];

export const UpaDrawer: React.FC<UpaDrawerProps> = ({
  budget,
  item,
  catalog,
  rates,
  onChange,
  onSaveAsTemplate,
  onClose,
}) => {
  const [activeCat, setActiveCat] = useState<'all' | ComponentCategory>('all');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [showCatalogPicker, setShowCatalogPicker] = useState(false);

  const computed = useMemo(
    () =>
      computeLineItem(item, {
        overheadPct: budget.overheadPct,
        contingencyPct: budget.contingencyPct,
        profitPct: budget.profitPct,
        pricingMode: budget.pricingMode,
      }),
    [item, budget.overheadPct, budget.contingencyPct, budget.profitPct, budget.pricingMode]
  );

  const c = computed.computed;

  const filteredComponents = useMemo(() => {
    if (activeCat === 'all') return computed.components;
    return computed.components.filter((comp) => comp.category === activeCat);
  }, [computed.components, activeCat]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return catalog.filter((res) => {
      if (activeCat !== 'all' && res.category !== activeCat) return false;
      if (!q) return true;
      return (
        res.name.toLowerCase().includes(q) ||
        res.code.toLowerCase().includes(q) ||
        res.supplier.toLowerCase().includes(q)
      );
    });
  }, [catalog, catalogSearch, activeCat]);

  const updateField = <K extends keyof LineItem>(field: K, value: LineItem[K]) => {
    onChange((now) => ({ ...now, [field]: value }));
  };

  const updateComponent = (compId: string, patch: Partial<UpaComponent>) => {
    onChange((now) => ({
      ...now,
      components: (now.components || []).map((comp) =>
        comp.id === compId ? { ...comp, ...patch } : comp
      ),
    }));
  };

  const addComponent = (next: UpaComponent) =>
    onChange((now) => ({ ...now, itemType: 'upa', components: [...(now.components || []), next] }));

  const addBlankComponent = (
    category: ComponentCategory = activeCat === 'all' ? 'material' : activeCat
  ) => {
    addComponent({
      id: uid('comp'),
      category,
      code: '',
      name: '',
      uom: category === 'labor' || category === 'equipment' ? 'hr' : 'unidad',
      quantity: 1,
      wastePct: category === 'material' ? 5 : 0,
      unitCost: 0,
    });
  };

  const cur = currencyOf(budget);

  const addFromCatalog = async (res: CatalogResource) => {
    const fx = await rates.ready(currencyOf(res), cur);
    if (fx) addComponent(componentFromCatalog(res, cur, fx));
  };

  const removeComponent = (compId: string) => {
    onChange((now) => ({
      ...now,
      components: (now.components || []).filter((comp) => comp.id !== compId),
    }));
  };

  const directTotal = c.directUnitCost || 1;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" className="flex h-full w-full max-w-6xl flex-col overflow-hidden bg-slate-100 shadow-2xl sm:rounded-l-3xl">
        {/* Encabezado */}
        <div className="flex items-center justify-between gap-3 bg-white px-4 py-4 sm:gap-4 sm:px-8 sm:py-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-sky-600">
              <Layers className="h-3.5 w-3.5 shrink-0" />
              <span className="sm:hidden">Análisis de precio unitario</span>
              <span className="hidden sm:inline">Análisis de Precio Unitario (APU) y Desglose de Costos</span>
            </div>
            <h2 className="mt-1 line-clamp-2 text-lg leading-snug font-bold tracking-tight text-slate-900 sm:truncate sm:text-xl">
              {item.code ? `${item.code} — ` : ''}
              {item.name || 'Partida sin título'}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => onSaveAsTemplate(item)}
              className="btn btn-soft btn-sm px-3 sm:px-4"
              title="Guardar como plantilla"
              aria-label="Guardar como plantilla"
            >
              <BookmarkPlus className="h-3.5 w-3.5 text-sky-600" />
              <span className="hidden sm:inline">Guardar como Plantilla</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="icon-btn h-10 w-10"
              aria-label="Cerrar Inspector APU"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Contenido */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          {/* Metadatos de la partida */}
          <div className="card grid grid-cols-1 gap-4 p-5 sm:p-6 md:grid-cols-12">
            <div className="md:col-span-2">
              <label className="label">Código</label>
              <input
                type="text"
                value={item.code}
                onChange={(e) => updateField('code', e.target.value)}
                className="field w-full num"
                placeholder="APU-01"
              />
            </div>
            <div className="md:col-span-5">
              <label className="label">Concepto / Partida</label>
              <input
                type="text"
                value={item.name}
                onChange={(e) => updateField('name', e.target.value)}
                className="field w-full font-medium"
                placeholder="Ej. Losa de concreto armado"
              />
            </div>
            <div className="md:col-span-2">
              <label className="label">Unidad (UM)</label>
              <input
                list="upa-uom-list"
                value={item.uom}
                onChange={(e) => updateField('uom', e.target.value)}
                className="field w-full"
              />
              <datalist id="upa-uom-list">
                {UOM_OPTIONS.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </div>
            <div className="md:col-span-3">
              <label className="label">Cantidad Presupuestada</label>
              <input
                type="number"
                step="any"
                min="0"
                value={item.quantity}
                onChange={(e) => updateField('quantity', parseFloat(e.target.value) || 0)}
                className="field w-full font-semibold num"
              />
            </div>
            <div className="md:col-span-12">
              <label className="label">Especificación / Alcance</label>
              <input
                type="text"
                value={item.description || ''}
                onChange={(e) => updateField('description', e.target.value)}
                className="field w-full"
                placeholder="Notas técnicas, normas o alcances incluidos en este precio unitario..."
              />
            </div>
            <div className="md:col-span-12">
              <label htmlFor="upa-internal-note" className="label">
                Nota interna (el cliente no la ve)
              </label>
              <input
                id="upa-internal-note"
                type="text"
                value={item.internalNote || ''}
                onChange={(e) => updateField('internalNote', e.target.value)}
                className="field w-full"
                placeholder="De dónde salió el precio, qué falta confirmar..."
              />
            </div>
          </div>

          {/* Resumen de composición y cascada */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="card p-4 lg:col-span-7">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h3 className="text-sm font-semibold text-slate-800">
                  Composición del Costo Directo (por 1 {item.uom || 'unidad'})
                </h3>
                <div className="segmented self-start">
                  <button
                    type="button"
                    onClick={() => updateField('itemType', 'upa')}
                    aria-pressed={(item.itemType || 'upa') === 'upa'}
                  >
                    Desglose APU
                  </button>
                  <button
                    type="button"
                    onClick={() => updateField('itemType', 'simple')}
                    aria-pressed={item.itemType === 'simple'}
                  >
                    Costo Directo Fijo
                  </button>
                </div>
              </div>

              {item.itemType === 'simple' ? (
                <div className="well mt-4 bg-amber-50 p-4 sm:p-5">
                  <label className="block text-xs font-medium text-amber-900">
                    Costo Directo Unitario (antes de Indirectos, Imprevistos y Utilidad)
                  </label>
                  <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={item.simpleUnitCost ?? 0}
                      onChange={(e) => updateField('simpleUnitCost', parseFloat(e.target.value) || 0)}
                      className="w-full rounded-lg sm:w-48 border border-amber-300 bg-white px-3 py-2 text-base font-semibold tabular-nums focus:border-amber-500 focus:outline-none"
                    />
                    <span className="text-xs text-amber-900">
                      por {item.uom || 'unidad'}. Puedes cambiar a Desglose APU en cualquier momento.
                    </span>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
                    {CATEGORIES.map((cat) => {
                      const val =
                        cat === 'material'
                          ? c.directMaterials
                          : cat === 'labor'
                          ? c.directLabor
                          : cat === 'equipment'
                          ? c.directEquipment
                          : c.directSubcontract;
                      const pct = c.directUnitCost > 0 ? (val / directTotal) * 100 : 0;
                      if (pct <= 0) return null;
                      return (
                        <div
                          key={cat}
                          style={{ width: `${pct}%` }}
                          className={CATEGORY_META[cat].bar}
                          title={`${CATEGORY_META[cat].label}: ${formatMoney(val, cur)} (${pct.toFixed(1)}%)`}
                        />
                      );
                    })}
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {(
                      [
                        ['material', c.directMaterials],
                        ['labor', c.directLabor],
                        ['equipment', c.directEquipment],
                        ['subcontract', c.directSubcontract],
                      ] as [ComponentCategory, number][]
                    ).map(([cat, val]) => {
                      const share = c.directUnitCost > 0 ? (val / c.directUnitCost) * 100 : 0;
                      return (
                        <div
                          key={cat}
                          className={`tile p-3.5 ${CATEGORY_META[cat].bg}`}
                        >
                          <div className={`text-[11px] font-semibold ${CATEGORY_META[cat].color}`}>
                            {CATEGORY_META[cat].short}
                          </div>
                          <div className="mt-0.5 text-sm font-bold text-slate-900 tabular-nums">
                            {formatMoney(val, cur)}
                          </div>
                          <div className="text-[11px] text-slate-500">{share.toFixed(1)}% del directo</div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {/* Tasas personalizadas */}
              <div className="mt-5 border-t border-slate-100 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                    <input
                      type="checkbox"
                      checked={Boolean(item.overrideRates)}
                      onChange={(e) => {
                        const overrideRates = e.target.checked;
                        onChange((now) => ({
                          ...now,
                          overrideRates,
                          overheadPct: now.overheadPct ?? budget.overheadPct,
                          contingencyPct: now.contingencyPct ?? budget.contingencyPct,
                          profitPct: now.profitPct ?? budget.profitPct,
                          pricingMode: now.pricingMode ?? budget.pricingMode,
                        }));
                      }}
                      className="field h-4 w-4 text-sky-600"
                    />
                    <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
                    Sobrescribir Indirectos / Imprevistos / Utilidad para esta partida
                  </label>
                  {!item.overrideRates && (
                    <span className="text-xs text-slate-500">
                      Hereda del proyecto ({budget.overheadPct}% Ind. · {budget.contingencyPct}% Imp. ·{' '}
                      {budget.profitPct}% {budget.pricingMode === 'margin' ? 'margen' : 'markup'})
                    </span>
                  )}
                </div>

                {item.overrideRates && (
                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <label className="label">Indirectos %</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={item.overheadPct ?? budget.overheadPct}
                        onChange={(e) => updateField('overheadPct', parseFloat(e.target.value) || 0)}
                        className="field field-sm w-full num"
                      />
                    </div>
                    <div>
                      <label className="label">Imprevistos %</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={item.contingencyPct ?? budget.contingencyPct}
                        onChange={(e) => updateField('contingencyPct', parseFloat(e.target.value) || 0)}
                        className="field field-sm w-full num"
                      />
                    </div>
                    <div>
                      <label className="label">Modo Utilidad</label>
                      <select
                        value={item.pricingMode ?? budget.pricingMode}
                        onChange={(e) => updateField('pricingMode', e.target.value as PricingMode)}
                        className="field field-sm w-full"
                      >
                        <option value="markup">Markup % (sobre costo)</option>
                        <option value="margin">Margen % (sobre precio)</option>
                      </select>
                    </div>
                    <div>
                      <label className="label">
                        {(item.pricingMode ?? budget.pricingMode) === 'margin' ? 'Margen %' : 'Markup %'}
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max={(item.pricingMode ?? budget.pricingMode) === 'margin' ? 99 : 500}
                        value={item.profitPct ?? budget.profitPct}
                        onChange={(e) => updateField('profitPct', parseFloat(e.target.value) || 0)}
                        className="field field-sm w-full num"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Cascada de Precio Unitario */}
            <div className="panel-dark p-6 lg:col-span-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-200">
                  Cascada de Precio Unitario (1 {item.uom || 'unidad'})
                </h3>
                <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-sky-300">
                  {c.pricingMode === 'margin' ? 'Modo Margen' : 'Modo Markup'}
                </span>
              </div>

              <div className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between text-slate-300">
                  <span>Costo Directo Unitario</span>
                  <span className="num tabular-nums">{formatMoney(c.directUnitCost, cur)}</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>+ Indirectos ({c.overheadPct}%)</span>
                  <span className="num tabular-nums">{formatMoney(c.overheadAmount, cur)}</span>
                </div>
                <div className="flex justify-between text-slate-300">
                  <span>+ Imprevistos ({c.contingencyPct}%)</span>
                  <span className="num tabular-nums">{formatMoney(c.contingencyAmount, cur)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-700 pt-2 font-semibold text-amber-300">
                  <span>= Costo Total Unitario</span>
                  <span className="num tabular-nums">{formatMoney(c.totalUnitCost, cur)}</span>
                </div>
                <div className="flex justify-between text-emerald-300">
                  <span>
                    + Utilidad ({c.profitPct}% {c.pricingMode === 'margin' ? 'margen' : 'markup'})
                  </span>
                  <span className="num tabular-nums">{formatMoney(c.profitAmount, cur)}</span>
                </div>
                <div className="flex items-baseline justify-between border-t border-slate-700 pt-2.5">
                  <div>
                    <div className="text-xs text-slate-400">Precio unitario</div>
                    <div className="text-[11px] text-slate-400">
                      Margen: {c.effectiveMarginPct}% · Markup: {c.effectiveMarkupPct}%
                    </div>
                  </div>
                  <div className="num text-2xl font-bold text-white tabular-nums">
                    {formatMoney(c.unitPrice, cur)}
                  </div>
                </div>
              </div>

              <div className="relative mt-4 grid grid-cols-3 gap-2 rounded-2xl bg-white/5 p-3.5 text-xs shadow-[inset_0_1px_0_rgb(255_255_255/0.08),inset_0_0_0_1px_rgb(255_255_255/0.06)]">
                <div>
                  <div className="text-slate-400">Costo ({formatQty(item.quantity)})</div>
                  <div className="font-semibold text-slate-200 tabular-nums">
                    {formatMoney(c.lineCostTotal, cur)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Utilidad</div>
                  <div className="font-semibold text-emerald-400 tabular-nums">
                    {formatMoney(c.lineProfitTotal, cur)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Importe</div>
                  <div className="font-semibold text-sky-300 tabular-nums">
                    {formatMoney(c.lineSubtotal, cur)}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Tabla de Insumos del APU */}
          {item.itemType !== 'simple' && (
            <div className="card">
              <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveCat('all')}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      activeCat === 'all'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    Todos ({computed.components.length})
                  </button>
                  {CATEGORIES.map((cat) => {
                    const count = computed.components.filter((comp) => comp.category === cat).length;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setActiveCat(cat)}
                        className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                          activeCat === cat
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {CATEGORY_META[cat].short} ({count})
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowCatalogPicker((v) => !v)}
                    className="btn btn-sm bg-sky-50 text-sky-700 hover:bg-sky-100"
                  >
                    <PackagePlus className="h-3.5 w-3.5" />
                    Elegir del Catálogo
                  </button>
                  <button
                    type="button"
                    onClick={() => addBlankComponent()}
                    className="btn btn-primary btn-sm"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Agregar Insumo
                  </button>
                </div>
              </div>

              {showCatalogPicker && (
                <div className="well mx-6 mb-5 px-5 py-5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={catalogSearch}
                        onChange={(e) => setCatalogSearch(e.target.value)}
                        placeholder="Buscar materiales, mano de obra, equipos o subcontratos..."
                        className="field w-full rounded-full bg-white pl-10"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowCatalogPicker(false)}
                      className="btn btn-ghost btn-sm"
                    >
                      Cerrar selector
                    </button>
                  </div>
                  <div className="mt-3 grid max-h-52 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                    {filteredCatalog.map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        onClick={() => addFromCatalog(res)}
                        className="tile card-hover flex items-center justify-between px-4 py-3 text-left"
                      >
                        <div className="min-w-0 pr-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`chip ${CATEGORY_META[res.category].bg} ${CATEGORY_META[res.category].color}`}
                            >
                              {CATEGORY_META[res.category].short}
                            </span>
                            <span className="num text-[11px] text-slate-500">{res.code}</span>
                          </div>
                          <div className="mt-0.5 truncate text-xs font-semibold text-slate-800">{res.name}</div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="text-xs font-bold text-slate-900 tabular-nums">
                            {formatMoney(res.unitCost, currencyOf(res))}
                          </div>
                          <Equivalent value={res.unitCost} from={currencyOf(res)} to={cur} fx={rates.fx} />
                          <div className="text-[11px] text-slate-500">por {res.uom}</div>
                        </div>
                      </button>
                    ))}
                    {filteredCatalog.length === 0 && (
                      <div className="col-span-2 py-4 text-center text-xs text-slate-500">
                        Ningún insumo del catálogo coincide con tu búsqueda.
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="relative overflow-x-auto">
                <table className="table-clean w-full text-left text-xs">
                  <thead className="border-t border-slate-100">
                    <tr>
                      <th className="px-2 py-3">Categoría</th>
                      <th className="px-2 py-3">Código</th>
                      <th className="px-2 py-3">Insumo / Descripción</th>
                      <th className="px-2 py-3">Unidad</th>
                      <th className="px-2 py-3 text-right">Rend. / Cant.</th>
                      <th className="px-2 py-3 text-right">Desperdicio %</th>
                      <th className="px-2 py-3 text-right">Cant. Efectiva</th>
                      <th className="px-2 py-3 text-right">Costo Unit.</th>
                      <th className="px-2 py-3 text-right">Costo / {item.uom || 'Unidad'}</th>
                      <th className="px-2 py-2.5"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredComponents.map((comp) => (
                      <tr key={comp.id} className="">
                        <td className="px-2 py-2">
                          <select
                            value={comp.category}
                            onChange={(e) =>
                              updateComponent(comp.id, { category: e.target.value as ComponentCategory })
                            }
                            className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold ${CATEGORY_META[comp.category].bg} ${CATEGORY_META[comp.category].color}`}
                          >
                            {CATEGORIES.map((cat) => (
                              <option key={cat} value={cat}>
                                {CATEGORY_META[cat].short}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={comp.code}
                            onChange={(e) => updateComponent(comp.id, { code: e.target.value })}
                            className="field field-sm w-20 num"
                            placeholder="MAT-01"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={comp.name}
                            onChange={(e) => updateComponent(comp.id, { name: e.target.value })}
                            className="field field-sm w-full min-w-44 font-medium"
                            placeholder="Nombre del insumo..."
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={comp.uom}
                            onChange={(e) => updateComponent(comp.id, { uom: e.target.value })}
                            className="field field-sm w-16"
                          />
                        </td>
                        <td className="px-2 py-2 text-right">
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={comp.quantity}
                            onChange={(e) =>
                              updateComponent(comp.id, { quantity: parseFloat(e.target.value) || 0 })
                            }
                            className="field field-sm w-20 text-right num"
                          />
                        </td>
                        <td className="px-2 py-2 text-right">
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            value={comp.wastePct}
                            onChange={(e) =>
                              updateComponent(comp.id, { wastePct: parseFloat(e.target.value) || 0 })
                            }
                            className="field field-sm w-16 text-right num"
                          />
                        </td>
                        <td className="px-2 py-2 text-right num text-slate-600 tabular-nums">
                          {formatQty(comp.effectiveQty, 4)}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={comp.unitCost}
                            onChange={(e) =>
                              updateComponent(comp.id, { unitCost: parseFloat(e.target.value) || 0 })
                            }
                            className="field field-sm w-24 text-right num"
                          />
                        </td>
                        <td className="px-2 py-2 text-right num font-semibold text-slate-900 tabular-nums">
                          {formatMoney(comp.totalCost, cur)}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeComponent(comp.id)}
                            className="icon-btn icon-btn-danger"
                            title="Eliminar insumo"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {filteredComponents.length === 0 && (
                      <tr>
                        <td colSpan={10} className="px-4 py-8 text-center text-slate-500">
                          No hay insumos en esta categoría todavía. Elige del Catálogo o haz clic en "Agregar Insumo".
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Pie */}
        <div className="flex items-center justify-between gap-4 bg-white px-6 py-4 sm:px-8">
          <div className="text-xs text-slate-500">
            Los cambios actualizan el presupuesto en tiempo real. Recuerda guardar el proyecto al finalizar.
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-primary"
          >
            Listo
          </button>
        </div>
      </div>
    </div>
  );
};
