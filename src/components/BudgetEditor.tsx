import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  BookmarkCheck,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Copy,
  Download,
  DraftingCompass,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  History,
  Layers,
  Link2,
  Plus,
  Printer,
  Save,
  Settings2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { PREVIEW_MODE, api } from '../lib/api';
import { convertBudget, currencyOf, describeConversion, hasPrices } from '../lib/currency';
import { formatDay } from '../lib/dates';
import {
  CURRENCY_OPTIONS,
  STATUS_META,
  UOM_OPTIONS,
  computeBudget,
  formatMoney,
  uid,
} from '../lib/pricing';
import { costsFrom } from '../lib/references';
import type { Rates } from '../lib/useRates';
import type {
  Budget,
  BudgetSection,
  BudgetStatus,
  CatalogResource,
  ComputedBudget,
  DiscountType,
  DomainType,
  LineItem,
  MemoryMatch,
  PricingMode,
  UpaTemplate,
} from '../types/budget';
import type { ItemRef } from './AuditModal';
import { CurrencyDialog } from './CurrencyDialog';
import { QuoteIndicators } from './QuoteIndicators';
import { RagAssistModal } from './RagAssistModal';
import { UpaDrawer } from './UpaDrawer';

// Se descarga solo al abrir «Desde plano»: así el paquete principal no carga sus lectores ni textos.
const PlanTakeoffModal = lazy(() => import('./PlanTakeoffModal').then((m) => ({ default: m.PlanTakeoffModal })));

/** Ventana que se abre sobre el presupuesto. */
export type BudgetDialog = 'revisions' | 'share' | 'audit';

interface BudgetEditorProps {
  budget: Budget;
  catalog: CatalogResource[];
  templates: UpaTemplate[];
  saving: boolean;
  dirty: boolean;
  /** Otro presupuesto tiene el mismo folio. */
  repeatedCode: boolean;
  rates: Rates;
  /** Mensaje breve en pantalla. */
  notify: (message: string) => void;
  /** Recibe cómo cambiar el presupuesto a partir de como esté en ese momento. */
  onChange: (change: (now: Budget) => Budget) => void;
  onInsertTemplate: (tpl: UpaTemplate, sectionId: string) => void;
  onInsertMatch: (match: MemoryMatch, sectionId: string) => void;
  onSave: () => Promise<void>;
  onOpenPreview: (tab: 'quote' | 'upa' | 'explosion') => void;
  onOpenDialog: (kind: BudgetDialog) => void;
  /** Partida que hay que abrir, elegida en la auditoría. */
  openItem: ItemRef | null;
  onItemOpened: () => void;
  onSaveAsTemplate: (item: LineItem) => Promise<void>;
  onDuplicateBudget: () => void;
  onDownload: (url: string) => void;
}

interface EditorAction {
  label: string;
  /** Texto que cabe en el celular. */
  short: string;
  icon: LucideIcon;
  tint?: string;
  expanded?: boolean;
  onClick: () => void;
}

const ACTION_LAYOUT =
  'h-auto flex-col gap-1.5 rounded-2xl px-1 py-3 text-[11px] sm:h-8 sm:flex-row sm:gap-2 sm:rounded-full sm:px-3.5 sm:py-0 sm:text-xs';

const DOMAIN_LABELS: Record<DomainType, string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

export const BudgetEditor: React.FC<BudgetEditorProps> = ({
  budget,
  catalog,
  templates,
  saving,
  dirty,
  repeatedCode,
  rates,
  notify,
  onChange,
  onInsertTemplate,
  onInsertMatch,
  onSave,
  onOpenPreview,
  onOpenDialog,
  openItem,
  onItemOpened,
  onSaveAsTemplate,
  onDuplicateBudget,
  onDownload,
}) => {
  const [showSettings, setShowSettings] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showTakeoff, setShowTakeoff] = useState(false);
  const [templateTargetSection, setTemplateTargetSection] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [activeUpaRef, setActiveUpaRef] = useState<ItemRef | null>(null);
  /** Moneda elegida que espera a que se diga qué hacer con los precios. */
  const [newCurrency, setNewCurrency] = useState<string | null>(null);
  const [ragTarget, setRagTarget] = useState<{
    sectionId: string;
    itemId?: string;
    initialQuery: string;
    uom?: string;
  } | null>(null);

  useEffect(() => {
    if (!openItem) return;
    setActiveUpaRef(openItem);
    onItemOpened();
  }, [openItem, onItemOpened]);

  const computed: ComputedBudget = useMemo(() => computeBudget(budget), [budget]);
  const s = computed.summary;
  const cur = computed.currency;

  const activeItem = useMemo(() => {
    if (!activeUpaRef) return null;
    const sec = budget.sections.find((x) => x.id === activeUpaRef.sectionId);
    return sec?.items.find((x) => x.id === activeUpaRef.itemId) || null;
  }, [budget.sections, activeUpaRef]);

  const updateBudgetField = <K extends keyof Budget>(field: K, value: Budget[K]) => {
    onChange((now) => ({ ...now, [field]: value }));
  };

  const updateSection = (secId: string, updater: (sec: BudgetSection) => BudgetSection) => {
    onChange((now) => ({
      ...now,
      sections: now.sections.map((sec) => (sec.id === secId ? updater(sec) : sec)),
    }));
  };

  const changeCurrency = (currency: string) => {
    if (hasPrices(budget)) setNewCurrency(currency);
    else updateBudgetField('currency', currency);
  };

  const convertPrices = async (currency: string) => {
    setNewCurrency(null);
    const from = currencyOf(budget);
    const fx = await rates.ready(from, currency);
    if (!fx) return;
    onChange((now) => convertBudget(now, currency, fx));
    notify(describeConversion(from, currency, fx));
  };

  const addSection = () => {
    const idx = budget.sections.length + 1;
    const next: BudgetSection = {
      id: uid('sec'),
      title: `${String(idx).padStart(2, '0')}. Nueva Sección / Capítulo`,
      items: [],
    };
    onChange((now) => ({ ...now, sections: [...now.sections, next] }));
  };

  const deleteSection = (secId: string) => {
    onChange((now) => ({ ...now, sections: now.sections.filter((sec) => sec.id !== secId) }));
  };

  const addLineItem = (secId: string, itemType: 'upa' | 'simple') => {
    const newItem: LineItem = {
      id: uid('item'),
      code:
        itemType === 'upa'
          ? `APU-${Math.floor(100 + Math.random() * 899)}`
          : `PAR-${Math.floor(100 + Math.random() * 899)}`,
      name: itemType === 'upa' ? 'Nueva Partida APU' : 'Partida de Costo Directo',
      description: '',
      uom: 'unidad',
      quantity: 1,
      itemType,
      simpleUnitCost: 0,
      overrideRates: false,
      components: [],
    };
    updateSection(secId, (sec) => ({ ...sec, items: [...sec.items, newItem] }));
    if (itemType === 'upa') {
      setActiveUpaRef({ sectionId: secId, itemId: newItem.id });
    }
  };

  const changeLineItem = ({ sectionId, itemId }: ItemRef, change: (item: LineItem) => LineItem) => {
    updateSection(sectionId, (sec) => ({
      ...sec,
      items: sec.items.map((it) => (it.id === itemId ? change(it) : it)),
    }));
  };

  const updateLineItem = (sectionId: string, itemId: string, nextItem: LineItem) =>
    changeLineItem({ sectionId, itemId }, () => nextItem);

  const duplicateLineItem = (secId: string, item: LineItem) => {
    const copy: LineItem = {
      ...item,
      id: uid('item'),
      code: `${item.code}-COPIA`,
      components: (item.components || []).map((c) => ({ ...c, id: uid('comp') })),
    };
    updateSection(secId, (sec) => ({ ...sec, items: [...sec.items, copy] }));
  };

  const deleteLineItem = (secId: string, itemId: string) => {
    updateSection(secId, (sec) => ({
      ...sec,
      items: sec.items.filter((it) => it.id !== itemId),
    }));
  };

  const totalDenominator = s.subtotalBeforeDiscount > 0 ? s.subtotalBeforeDiscount : 1;
  const uncategorizedDirect = Math.max(
    0,
    s.directCostTotal - (s.directMaterials + s.directLabor + s.directEquipment + s.directSubcontract)
  );
  const indirectsTotal = s.overheadTotal + s.contingencyTotal;
  const barSegments = [
    { label: 'Materiales', value: s.directMaterials, color: 'bg-sky-500' },
    { label: 'Mano de Obra', value: s.directLabor, color: 'bg-amber-500' },
    { label: 'Equipos', value: s.directEquipment, color: 'bg-violet-500' },
    { label: 'Subcontratos', value: s.directSubcontract, color: 'bg-teal-500' },
    { label: 'Directo Fijo', value: uncategorizedDirect, color: 'bg-slate-400' },
    { label: 'Indirectos e Imprev.', value: indirectsTotal, color: 'bg-indigo-500' },
    { label: 'Utilidad', value: Math.max(0, s.profitTotal), color: 'bg-emerald-500' },
  ];

  const kpis = [
    {
      label: 'Costo directo',
      value: s.directCostTotal,
      tone: 'text-slate-900',
      hint: 'Materiales, mano de obra, equipos y subcontratos',
    },
    {
      label: 'Indirectos e imprevistos',
      value: s.overheadTotal + s.contingencyTotal,
      tone: 'text-indigo-700',
      hint: `Indirectos ${budget.overheadPct}% · Imprevistos ${budget.contingencyPct}%`,
    },
    {
      label: 'Costo total (equilibrio)',
      value: s.breakEvenCostTotal,
      tone: 'text-amber-700',
      hint: s.itemCount === 1 ? '1 partida' : `${s.itemCount} partidas`,
    },
    {
      label: 'Utilidad neta',
      value: s.netProfit,
      tone: s.netProfit < 0 ? 'text-rose-700' : 'text-emerald-600',
      hint: `${s.grossMarginPct}% margen · ${s.markupPct}% markup`,
    },
    {
      label: 'Subtotal neto',
      value: s.netSubtotal,
      tone: 'text-slate-900',
      hint:
        s.discountAmount > 0
          ? `Tras descuento de ${formatMoney(s.discountAmount, cur)}`
          : budget.taxIncluded
          ? 'Con impuestos incluidos'
          : 'Antes de impuestos',
    },
  ];

  const actions: EditorAction[] = [
    {
      label: 'Reglas y cliente',
      short: 'Reglas',
      icon: Settings2,
      expanded: showSettings,
      onClick: () => setShowSettings((v) => !v),
    },
    { label: 'Cotización / PDF', short: 'Cotización', icon: Printer, onClick: () => onOpenPreview('quote') },
    { label: 'Compartir', short: 'Compartir', icon: Link2, tint: 'text-sky-600', onClick: () => onOpenDialog('share') },
    { label: 'Revisiones', short: 'Revisiones', icon: History, tint: 'text-sky-600', onClick: () => onOpenDialog('revisions') },
    { label: 'Auditar', short: 'Auditar', icon: ClipboardCheck, tint: 'text-sky-600', onClick: () => onOpenDialog('audit') },
  ];
  if (budget.sections[0]) {
    actions.push({
      label: 'Histórico',
      short: 'Histórico',
      icon: Brain,
      tint: 'text-violet-600',
      onClick: () => setRagTarget({ sectionId: budget.sections[0].id, initialQuery: '' }),
    });
  }
  if (!PREVIEW_MODE) {
    actions.push({
      label: 'Desde plano',
      short: 'Plano',
      icon: DraftingCompass,
      tint: 'text-sky-600',
      onClick: () => setShowTakeoff(true),
    });
  }

  const confirmDeleteSection = (sec: BudgetSection) => {
    if (sec.items.length === 0 || window.confirm(`¿Eliminar "${sec.title}" y sus ${sec.items.length} partidas?`)) {
      deleteSection(sec.id);
    }
  };

  const simpleCostInput = (secId: string, rawItem: LineItem) => (
    <input
      type="number"
      step="any"
      min="0"
      value={rawItem.simpleUnitCost ?? 0}
      onChange={(e) =>
        updateLineItem(secId, rawItem.id, { ...rawItem, simpleUnitCost: parseFloat(e.target.value) || 0 })
      }
      aria-label="Costo directo unitario"
      title="Costo directo unitario"
      className="field field-sm num w-28 bg-amber-50 text-right font-semibold"
    />
  );

  /** Pone en una partida que ya existe el costo o el análisis de una referencia. */
  const applyMatch = async (target: ItemRef, match: MemoryMatch) => {
    setRagTarget(null);
    const [from, to] = [currencyOf(match), currencyOf(budget)];
    const fx = await rates.ready(from, to);
    if (!fx) return;
    const costs = costsFrom(match, to, fx);
    changeLineItem(target, (it) => ({ ...it, uom: match.uom || it.uom, ...costs }));
    if (from !== to) notify(describeConversion(from, to, fx));
  };

  const itemActions = (secId: string, rawItem: LineItem) => (
    <>
      <button
        type="button"
        onClick={() =>
          setRagTarget({
            sectionId: secId,
            itemId: rawItem.id,
            initialQuery: rawItem.name,
            uom: rawItem.uom,
          })
        }
        className="icon-btn hover:bg-violet-50 hover:text-violet-700"
        title="Buscar referencia en memoria histórica (RAG)"
        aria-label="Buscar referencia en memoria histórica"
      >
        <Brain className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => setActiveUpaRef({ sectionId: secId, itemId: rawItem.id })}
        className="icon-btn hover:bg-sky-50 hover:text-sky-700"
        title="Analizar APU"
        aria-label="Analizar APU"
      >
        <Layers className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => duplicateLineItem(secId, rawItem)}
        className="icon-btn"
        title="Duplicar partida"
        aria-label="Duplicar partida"
      >
        <Copy className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => deleteLineItem(secId, rawItem.id)}
        className="icon-btn icon-btn-danger"
        title="Eliminar partida"
        aria-label="Eliminar partida"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </>
  );

  return (
    <div className="space-y-6">
      {/* Encabezado del presupuesto */}
      <div className="card p-6 sm:p-8">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={budget.code}
                onChange={(e) => updateBudgetField('code', e.target.value)}
                aria-label="Código del presupuesto"
                className="w-36 rounded-full border border-transparent bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-200 focus:border-sky-500 focus:bg-white focus:outline-none dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 dark:focus:bg-slate-900"
              />
              {repeatedCode && (
                <span className="chip bg-amber-50 text-amber-700" title="Otro presupuesto tiene este mismo folio">
                  Folio repetido
                </span>
              )}
              <select
                value={budget.domain}
                onChange={(e) => updateBudgetField('domain', e.target.value as DomainType)}
                aria-label="Giro"
                className="cursor-pointer rounded-full border border-transparent bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-200 focus:border-sky-500 focus:outline-none dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <option value="construction">Construcción / Ingeniería</option>
                <option value="manufacturing">Manufactura / BOM</option>
                <option value="services">Servicios / Consultoría</option>
                <option value="general">General / Multipropósito</option>
              </select>
              <select
                value={budget.status}
                onChange={(e) => updateBudgetField('status', e.target.value as BudgetStatus)}
                aria-label="Estado"
                className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold focus:outline-none ${STATUS_META[budget.status].badge}`}
              >
                {Object.entries(STATUS_META).map(([status, { label }]) => (
                  <option key={status} value={status}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <textarea
              rows={1}
              value={budget.title}
              onChange={(e) => updateBudgetField('title', e.target.value.replace(/\n/g, ' '))}
              aria-label="Título"
              className="field-inline -ml-2 mt-4 resize-none text-2xl leading-tight font-bold tracking-tight [field-sizing:content] sm:text-3xl"
              placeholder="Título del presupuesto o cotización…"
            />
            <p className="mt-1 text-sm text-slate-500">
              Cliente:{' '}
              <span className="font-medium text-slate-800">
                {budget.clientCompany || budget.clientName || 'Sin asignar'}
              </span>
              {budget.validUntil && <> · Válida hasta {formatDay(budget.validUntil)}</>}
            </p>
          </div>

          {/* Total destacado y guardar */}
          <div className="shrink-0 space-y-3 lg:min-w-72">
            <div className="panel-dark px-7 py-6 lg:text-right">
              <div className="text-xs font-medium text-sky-300">Total general</div>
              <div className="num mt-1 text-3xl font-bold sm:text-4xl">{formatMoney(s.grandTotal, cur)}</div>
              <div className="mt-1 text-xs text-slate-400">
                Incluye {budget.taxName} {formatMoney(s.taxAmount, cur)}
              </div>
            </div>
            <button
              type="button"
              onClick={onSave}
              disabled={saving || !dirty}
              className={`btn w-full ${dirty ? 'btn-accent' : 'btn-soft'}`}
            >
              {dirty || saving ? <Save className="h-4 w-4" /> : <Check className="h-4 w-4" />}
              {saving ? 'Guardando…' : dirty ? 'Guardar cambios' : 'Guardado'}
            </button>
          </div>
        </div>

        {/* Acciones: en el celular, icono arriba y cuatro por renglón */}
        <div className="mt-6 grid grid-cols-4 gap-2 border-t border-slate-100 pt-6 sm:flex sm:flex-wrap sm:items-center">
          {actions.map(({ label, short, icon: Icon, tint, onClick, expanded }) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              aria-expanded={expanded}
              className={`btn ${expanded ? 'btn-primary' : 'btn-soft'} ${ACTION_LAYOUT}`}
            >
              <Icon className={`h-4 w-4 sm:h-3.5 sm:w-3.5 ${expanded ? '' : tint ?? ''}`} />
              <span className="sm:hidden">{short}</span>
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowExportMenu((v) => !v)}
              aria-expanded={showExportMenu}
              className={`btn btn-soft w-full ${ACTION_LAYOUT}`}
            >
              <Download className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
              Exportar
              <ChevronDown className="hidden h-3 w-3 sm:block" />
            </button>
            {showExportMenu && (
              <div
                onMouseLeave={() => setShowExportMenu(false)}
                className="card absolute right-0 z-20 mt-2 w-64 p-2 shadow-e3 sm:right-auto sm:left-0"
              >
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    onOpenPreview('upa');
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Printer className="h-4 w-4 text-slate-500" />
                  Hojas APU para imprimir
                </button>
                {[
                  { href: api.exportXlsxUrl(budget.id), icon: FileSpreadsheet, color: 'text-emerald-600', label: 'Libro de Excel (.xlsx)' },
                  { href: api.exportCsvUrl(budget.id, 'summary'), icon: FileText, color: 'text-sky-600', label: 'Resumen de presupuesto (.csv)' },
                  { href: api.exportCsvUrl(budget.id, 'upa'), icon: Layers, color: 'text-violet-600', label: 'Desglose APU completo (.csv)' },
                ].map(({ href, icon: Icon, color, label }) => (
                  <a
                    key={label}
                    href={href}
                    onClick={(event) => {
                      event.preventDefault();
                      setShowExportMenu(false);
                      onDownload(href);
                    }}
                    className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Icon className={`h-4 w-4 ${color}`} />
                    {label}
                  </a>
                ))}
                <div className="my-1 h-px bg-slate-100 dark:bg-slate-800" />
                <button
                  type="button"
                  onClick={() => {
                    setShowExportMenu(false);
                    onDuplicateBudget();
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Copy className="h-4 w-4 text-slate-500" />
                  Duplicar presupuesto
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Panel de configuración */}
        {showSettings && (
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="well p-5">
              <div className="text-sm font-semibold text-slate-900">Precio, indirectos, descuento e impuestos</div>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="label">Moneda</label>
                  <select
                    value={budget.currency}
                    onChange={(e) => changeCurrency(e.target.value)}
                    className="field field-sm bg-white"
                  >
                    {CURRENCY_OPTIONS.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Indirectos %</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={budget.overheadPct}
                    onChange={(e) => updateBudgetField('overheadPct', parseFloat(e.target.value) || 0)}
                    className="field field-sm num bg-white"
                  />
                </div>
                <div>
                  <label className="label">Imprevistos %</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={budget.contingencyPct}
                    onChange={(e) => updateBudgetField('contingencyPct', parseFloat(e.target.value) || 0)}
                    className="field field-sm num bg-white"
                  />
                </div>
                <div>
                  <label className="label">Cálculo de utilidad</label>
                  <select
                    value={budget.pricingMode}
                    onChange={(e) => updateBudgetField('pricingMode', e.target.value as PricingMode)}
                    className="field field-sm bg-white"
                  >
                    <option value="markup">Markup % (sobre costo)</option>
                    <option value="margin">Margen bruto % (sobre precio)</option>
                  </select>
                </div>
                <div>
                  <label className="label">
                    {budget.pricingMode === 'margin' ? 'Margen objetivo %' : 'Markup / utilidad %'}
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max={budget.pricingMode === 'margin' ? 99 : 500}
                    value={budget.profitPct}
                    onChange={(e) => updateBudgetField('profitPct', parseFloat(e.target.value) || 0)}
                    className="field field-sm num bg-white"
                  />
                </div>
                <div>
                  <label className="label">Tipo de descuento</label>
                  <select
                    value={budget.discountType}
                    onChange={(e) => updateBudgetField('discountType', e.target.value as DiscountType)}
                    className="field field-sm bg-white"
                  >
                    <option value="none">Sin descuento</option>
                    <option value="percent">Porcentaje (%)</option>
                    <option value="fixed">Monto fijo</option>
                  </select>
                </div>
                <div>
                  <label className="label">Valor del descuento</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={budget.discountType === 'none'}
                    value={budget.discountValue}
                    onChange={(e) => updateBudgetField('discountValue', parseFloat(e.target.value) || 0)}
                    className="field field-sm num bg-white"
                  />
                </div>
                <div>
                  <label className="label">Impuesto y %</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={budget.taxName}
                      onChange={(e) => updateBudgetField('taxName', e.target.value)}
                      aria-label="Nombre del impuesto"
                      className="field field-sm w-16 bg-white"
                    />
                    <input
                      type="number"
                      step="0.25"
                      min="0"
                      value={budget.taxRate}
                      onChange={(e) => updateBudgetField('taxRate', parseFloat(e.target.value) || 0)}
                      aria-label="Tasa del impuesto"
                      className="field field-sm num bg-white"
                    />
                  </div>
                </div>
              </div>
              <label className="mt-4 inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={budget.taxIncluded}
                  onChange={(e) => updateBudgetField('taxIncluded', e.target.checked)}
                  className="h-4 w-4 rounded accent-sky-500"
                />
                Los precios unitarios ya incluyen impuesto (desglosar {budget.taxName} del subtotal neto)
              </label>
            </div>

            <div className="well p-5">
              <div className="text-sm font-semibold text-slate-900">Cliente, fechas y condiciones comerciales</div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                {(
                  [
                    ['clientCompany', 'Empresa del cliente', 'text'],
                    ['clientName', 'Nombre de contacto', 'text'],
                    ['clientEmail', 'Correo del cliente', 'email'],
                    ['clientAddress', 'Dirección del cliente', 'text'],
                    ['issueDate', 'Fecha de emisión', 'date'],
                    ['validUntil', 'Válida hasta', 'date'],
                    ['notes', 'Notas del alcance', 'text'],
                    ['terms', 'Condiciones de pago', 'text'],
                  ] as const
                ).map(([field, label, type]) => (
                  <div key={field}>
                    <label className="label">{label}</label>
                    <input
                      type={type}
                      value={budget[field]}
                      onChange={(e) => updateBudgetField(field, e.target.value)}
                      className="field field-sm bg-white"
                    />
                  </div>
                ))}
                <div className="col-span-2">
                  <label htmlFor="internal-notes" className="label">
                    Notas internas (el cliente no las ve)
                  </label>
                  <textarea
                    id="internal-notes"
                    rows={2}
                    value={budget.internalNotes ?? ''}
                    onChange={(e) => updateBudgetField('internalNotes', e.target.value)}
                    className="field field-sm bg-white"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Métricas + barra de desglose */}
      <div className="card p-6 sm:p-8">
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-5">
          {kpis.map((k) => (
            <div key={k.label} className="tile min-w-0 p-4">
              <div className="eyebrow">{k.label}</div>
              <div className={`num mt-1.5 truncate text-lg font-bold sm:text-xl ${k.tone}`}>{formatMoney(k.value, cur)}</div>
              <div className="mt-0.5 truncate text-xs text-slate-400" title={k.hint}>
                {k.hint}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-8">
          <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-slate-100 shadow-[inset_0_1px_2px_rgb(15_23_42/0.12)]">
            {barSegments.map((seg) => {
              const pct = (seg.value / totalDenominator) * 100;
              if (pct <= 0.2) return null;
              return (
                <div
                  key={seg.label}
                  style={{ width: `${pct}%` }}
                  className={seg.color}
                  title={`${seg.label}: ${formatMoney(seg.value, cur)} (${pct.toFixed(1)}%)`}
                />
              );
            })}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-500">
            {barSegments
              .filter((seg) => seg.value >= 0.005)
              .map((seg) => (
                <span key={seg.label} className="inline-flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-full ${seg.color}`} />
                  {seg.label}
                  <strong className="num font-semibold text-slate-800">{formatMoney(seg.value, cur)}</strong>
                </span>
              ))}
          </div>
        </div>
      </div>

      <QuoteIndicators budget={budget} computed={computed} onChange={(patch) => onChange((now) => ({ ...now, ...patch }))} />

      {/* Secciones y partidas */}
      <div className="space-y-6">
        {computed.sections.map((sec) => {
          const isCollapsed = Boolean(collapsedSections[sec.id]);
          const rawSection = budget.sections.find((x) => x.id === sec.id)!;

          return (
            <section key={sec.id} className="card overflow-hidden">
              {/* Encabezado de sección */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 sm:px-6">
                <div className="flex min-w-56 flex-1 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCollapsedSections((prev) => ({ ...prev, [sec.id]: !prev[sec.id] }))}
                    aria-label={isCollapsed ? 'Expandir sección' : 'Contraer sección'}
                    className="icon-btn"
                  >
                    {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <input
                      type="text"
                      value={rawSection.title}
                      onChange={(e) => updateSection(sec.id, (prev) => ({ ...prev, title: e.target.value }))}
                      aria-label="Título de la sección"
                      className="field-inline max-w-xl text-lg font-bold tracking-tight"
                    />
                    <div className="px-2 text-xs text-slate-400">
                      {sec.items.length} {sec.items.length === 1 ? 'partida' : 'partidas'} · Subtotal{' '}
                      <span className="num font-semibold text-slate-900">{formatMoney(sec.computed.subtotal, cur)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTemplateTargetSection((prev) => (prev === sec.id ? null : sec.id))}
                    aria-expanded={templateTargetSection === sec.id}
                    className={`btn btn-sm ${templateTargetSection === sec.id ? 'bg-sky-50 text-sky-700' : 'btn-soft'}`}
                  >
                    <BookmarkCheck className="h-3.5 w-3.5" />
                    Desde plantilla
                  </button>
                  <button type="button" onClick={() => addLineItem(sec.id, 'simple')} className="btn btn-soft btn-sm">
                    <Plus className="h-3.5 w-3.5" />
                    Partida directa
                  </button>
                  <button type="button" onClick={() => addLineItem(sec.id, 'upa')} className="btn btn-primary btn-sm">
                    <Plus className="h-3.5 w-3.5" />
                    Partida APU
                  </button>
                  <button
                    type="button"
                    onClick={() => confirmDeleteSection(rawSection)}
                    className="icon-btn icon-btn-danger"
                    title="Eliminar sección"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Selector rápido de plantilla */}
              {templateTargetSection === sec.id && (
                <div className="mx-4 mb-5 well px-4 py-5 sm:mx-6 sm:px-5">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-sm font-semibold text-slate-900">Elige una plantilla APU para esta sección</span>
                    <button type="button" onClick={() => setTemplateTargetSection(null)} className="btn btn-ghost btn-sm">
                      Cerrar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {templates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          setTemplateTargetSection(null);
                          onInsertTemplate(tpl, sec.id);
                        }}
                        className="tile card-hover p-4 text-left"
                      >
                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span className="font-medium">{tpl.code}</span>
                          <span>
                            {DOMAIN_LABELS[tpl.domain] || tpl.domain} · {tpl.uom}
                          </span>
                        </div>
                        <div className="mt-1 text-sm font-semibold text-slate-900">{tpl.name}</div>
                        <div className="mt-2 text-xs font-medium text-sky-700">{tpl.components.length} insumos</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Tabla de partidas */}
              {/* Celular: cada partida como tarjeta, sin desplazamiento horizontal */}
              {!isCollapsed && (
                <ul className="divide-y divide-slate-100 border-t border-slate-100 md:hidden">
                  {sec.items.map((item) => {
                    const rawItem = rawSection.items.find((x) => x.id === item.id)!;
                    const c = item.computed;
                    return (
                      <li key={item.id} className="px-4 py-4">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <input
                              type="text"
                              value={rawItem.code}
                              onChange={(e) => updateLineItem(sec.id, item.id, { ...rawItem, code: e.target.value })}
                              aria-label="Código de la partida"
                              className="field-inline w-full py-0 text-[11px] font-medium text-slate-400"
                            />
                            <textarea
                              rows={1}
                              value={rawItem.name}
                              onChange={(e) =>
                                updateLineItem(sec.id, item.id, { ...rawItem, name: e.target.value.replace(/\n/g, ' ') })
                              }
                              aria-label="Concepto"
                              className="field-inline w-full resize-none leading-snug font-semibold [field-sizing:content]"
                            />
                          </div>
                          <div className="-mr-1 flex shrink-0 items-center">{itemActions(sec.id, rawItem)}</div>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 px-2">
                          {rawItem.itemType === 'simple' ? (
                            <span className="chip bg-amber-50 text-amber-700">Costo directo fijo</span>
                          ) : (
                            <span className="chip bg-sky-50 text-sky-700">
                              <Layers className="h-3 w-3" />
                              {rawItem.components.length} insumos APU
                            </span>
                          )}
                          <span className="chip num bg-emerald-50 text-emerald-700">Margen {c.effectiveMarginPct}%</span>
                        </div>
                        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2">
                          <label className="min-w-0">
                            <span className="label">Cantidad</span>
                            <input
                              type="number"
                              inputMode="decimal"
                              step="any"
                              min="0"
                              value={rawItem.quantity}
                              onChange={(e) =>
                                updateLineItem(sec.id, item.id, { ...rawItem, quantity: parseFloat(e.target.value) || 0 })
                              }
                              className="field field-sm num font-semibold"
                            />
                          </label>
                          <label className="min-w-0">
                            <span className="label">Unidad</span>
                            <input
                              list="editor-uom-list"
                              value={rawItem.uom}
                              onChange={(e) => updateLineItem(sec.id, item.id, { ...rawItem, uom: e.target.value })}
                              className="field field-sm"
                            />
                          </label>
                          {rawItem.itemType === 'simple' && (
                            <label className="col-span-2">
                              <span className="label">Costo directo unitario</span>
                              <input
                                type="number"
                                inputMode="decimal"
                                step="any"
                                min="0"
                                value={rawItem.simpleUnitCost ?? 0}
                                onChange={(e) =>
                                  updateLineItem(sec.id, item.id, { ...rawItem, simpleUnitCost: parseFloat(e.target.value) || 0 })
                                }
                                className="field field-sm num bg-amber-50 font-semibold"
                              />
                            </label>
                          )}
                        </div>
                        <div className="well mt-3 flex items-end justify-between gap-3 px-3.5 py-2.5">
                          <div className="min-w-0 text-xs text-slate-500">
                            <div>
                              P. unitario <span className="num font-semibold text-slate-900">{formatMoney(c.unitPrice, cur)}</span>
                            </div>
                            {c.netUnitPrice !== undefined && (
                              <div className="font-medium text-emerald-700">
                                Neto <span className="num">{formatMoney(c.netUnitPrice, cur)}</span>
                              </div>
                            )}
                          </div>
                          <div className="text-right">
                            <div className="text-[11px] text-slate-500">Importe</div>
                            <div className="num text-base font-bold text-slate-900">{formatMoney(c.lineSubtotal, cur)}</div>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                  {sec.items.length === 0 && (
                    <li className="px-4 py-8 text-center text-sm text-slate-400">
                      Aún no hay partidas. Agrega una partida APU, una partida directa o inserta una plantilla.
                    </li>
                  )}
                </ul>
              )}

              {!isCollapsed && (
                <div className="relative hidden overflow-x-auto border-t border-slate-100 md:block">
                  <table className="table-clean w-full text-left text-[13px]">
                    <thead>
                      <tr>
                        <th className="pl-4 sm:pl-6">Concepto / partida</th>
                        <th>Unidad</th>
                        <th className="text-right">Cantidad</th>
                        <th className="text-right">Costo directo</th>
                        <th className="hidden text-right 2xl:table-cell">Costo total unit.</th>
                        <th className="text-right">Precio unitario</th>
                        <th className="text-right">Margen</th>
                        <th className="text-right">Importe</th>
                        <th className="pr-4 sm:pr-6">
                          <span className="sr-only">Acciones</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {sec.items.map((item) => {
                        const rawItem = rawSection.items.find((x) => x.id === item.id)!;
                        const c = item.computed;
                        return (
                          <tr key={item.id} className="group">
                            <td className="py-3 pr-3 pl-4 align-middle sm:pl-6">
                              <input
                                type="text"
                                value={rawItem.code}
                                onChange={(e) => updateLineItem(sec.id, item.id, { ...rawItem, code: e.target.value })}
                                aria-label="Código de la partida"
                                className="field-inline w-32 py-0 text-[11px] font-medium text-slate-400"
                              />
                              <textarea
                                rows={1}
                                value={rawItem.name}
                                onChange={(e) =>
                                  updateLineItem(sec.id, item.id, { ...rawItem, name: e.target.value.replace(/\n/g, ' ') })
                                }
                                aria-label="Concepto"
                                className="field-inline min-w-56 resize-none leading-snug font-semibold [field-sizing:content]"
                              />
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 px-2">
                                {rawItem.itemType === 'simple' ? (
                                  <span className="chip bg-amber-50 text-amber-700">Costo directo fijo</span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setActiveUpaRef({ sectionId: sec.id, itemId: item.id })}
                                    className="chip bg-sky-50 text-sky-700 transition hover:bg-sky-100"
                                  >
                                    <Layers className="h-3 w-3" />
                                    {rawItem.components.length} insumos APU
                                  </button>
                                )}
                                {rawItem.overrideRates && (
                                  <span className="chip bg-indigo-50 text-indigo-700">
                                    Tasas propias · {c.overheadPct}% ind. · {c.profitPct}%{' '}
                                    {c.pricingMode === 'margin' ? 'margen' : 'markup'}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-3 align-middle">
                              <input
                                list="editor-uom-list"
                                value={rawItem.uom}
                                onChange={(e) => updateLineItem(sec.id, item.id, { ...rawItem, uom: e.target.value })}
                                aria-label="Unidad"
                                className="field field-sm w-20"
                              />
                            </td>
                            <td className="px-3 py-3 text-right align-middle">
                              <input
                                type="number"
                                step="any"
                                min="0"
                                value={rawItem.quantity}
                                onChange={(e) =>
                                  updateLineItem(sec.id, item.id, { ...rawItem, quantity: parseFloat(e.target.value) || 0 })
                                }
                                aria-label="Cantidad"
                                className="field field-sm num w-24 text-right font-semibold"
                              />
                            </td>
                            <td className="num px-3 py-3 text-right align-middle whitespace-nowrap text-slate-500">
                              {rawItem.itemType === 'simple'
                                ? simpleCostInput(sec.id, rawItem)
                                : formatMoney(c.directUnitCost, cur)}
                            </td>
                            <td className="num hidden px-3 py-3 text-right align-middle whitespace-nowrap text-amber-700 2xl:table-cell">
                              {formatMoney(c.totalUnitCost, cur)}
                            </td>
                            <td className="num px-3 py-3 text-right align-middle font-semibold whitespace-nowrap text-slate-900">
                              {formatMoney(c.unitPrice, cur)}
                              {c.netUnitPrice !== undefined && (
                                <div className="text-[11px] font-medium text-emerald-700" title="Precio unitario neto (con descuento)">
                                  Neto {formatMoney(c.netUnitPrice, cur)}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right align-middle">
                              <span className="chip num bg-emerald-50 text-emerald-700">{c.effectiveMarginPct}%</span>
                            </td>
                            <td className="num px-3 py-3 text-right align-middle font-bold whitespace-nowrap text-slate-900">
                              {formatMoney(c.lineSubtotal, cur)}
                            </td>
                            <td className="py-3 pr-4 pl-1 text-right align-middle whitespace-nowrap sm:pr-6">
                              <div className="inline-flex items-center opacity-50 transition group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                                {itemActions(sec.id, rawItem)}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {sec.items.length === 0 && (
                        <tr>
                          <td colSpan={9} className="px-6 py-10 text-center text-sm text-slate-400">
                            Aún no hay partidas. Agrega una partida APU, una partida directa o inserta una plantilla.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}

        <datalist id="editor-uom-list">
          {UOM_OPTIONS.map((u) => (
            <option key={u} value={u} />
          ))}
        </datalist>

        <button
          type="button"
          onClick={addSection}
          className="well flex w-full items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-slate-300 py-6 text-sm font-semibold text-slate-500 transition hover:border-sky-500 hover:bg-white hover:text-slate-900 dark:hover:text-white"
        >
          <FolderPlus className="h-4 w-4" />
          Agregar sección / capítulo
        </button>
      </div>

      {/* Inspector de APU */}
      {activeUpaRef && activeItem && (
        <UpaDrawer
          budget={budget}
          item={activeItem}
          catalog={catalog}
          rates={rates}
          onChange={(change) => changeLineItem(activeUpaRef, change)}
          onSaveAsTemplate={(it) => onSaveAsTemplate(it)}
          onClose={() => setActiveUpaRef(null)}
        />
      )}

      {/* Cuantificación desde plano, modelo 3D o imagen */}
      {showTakeoff && (
        <Suspense fallback={null}>
          <PlanTakeoffModal
            budget={budget}
            rates={rates}
            onApply={(change) => {
              onChange(change);
              setShowTakeoff(false);
            }}
            onClose={() => setShowTakeoff(false)}
          />
        </Suspense>
      )}

      {/* Asistente RAG sobre Memoria Histórica */}
      {ragTarget && (
        <RagAssistModal
          initialQuery={ragTarget.initialQuery}
          targetUom={ragTarget.uom}
          currency={currencyOf(budget)}
          rates={rates}
          title={
            ragTarget.itemId
              ? 'Sugerencias del histórico para esta partida'
              : 'Insertar desde memoria histórica (RAG)'
          }
          onApplyPrice={
            ragTarget.itemId
              ? (match) => applyMatch({ sectionId: ragTarget.sectionId, itemId: ragTarget.itemId! }, match)
              : undefined
          }
          onInsertItem={(match) => {
            setRagTarget(null);
            onInsertMatch(match, ragTarget.sectionId);
          }}
          onClose={() => setRagTarget(null)}
        />
      )}

      {newCurrency && (
        <CurrencyDialog
          budget={budget}
          currency={newCurrency}
          fx={rates.fx}
          onConvert={() => convertPrices(newCurrency)}
          onRelabel={() => {
            updateBudgetField('currency', newCurrency);
            setNewCurrency(null);
          }}
          onClose={() => setNewCurrency(null)}
        />
      )}
    </div>
  );
};
