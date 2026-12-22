import React, { useMemo, useState } from 'react';
import { ArrowLeft, Building2, Eye, EyeOff, FileText, Layers, Link2, Printer } from 'lucide-react';
import { DocumentSheet, QuoteBody } from './QuoteDocument';
import { CATEGORY_META, formatMoney, formatQty } from '../lib/pricing';
import type { CompanyProfile, ComputedBudget } from '../types/budget';

interface QuotePreviewProps {
  budget: ComputedBudget;
  company: CompanyProfile;
  onUpdateCompany: (next: CompanyProfile) => void;
  initialTab?: QuoteTab;
  /** Abre con los datos de la empresa a la vista. */
  editCompany?: boolean;
  onShare: () => void;
  onClose: () => void;
}

export type QuoteTab = 'quote' | 'upa' | 'explosion';

const HEADINGS: Record<QuoteTab, string> = {
  quote: 'Cotización Oficial / Presupuesto',
  upa: 'Análisis de Precios Unitarios (APU)',
  explosion: 'Explosión Consolidada de Insumos',
};

const COMPANY_FIELDS: [keyof CompanyProfile, string][] = [
  ['name', 'Nombre de la empresa o estudio'],
  ['tagline', 'Eslogan o giro'],
  ['taxId', 'RFC o ID fiscal'],
  ['address', 'Dirección'],
  ['email', 'Correo electrónico'],
  ['phone', 'Teléfono'],
];

export const QuotePreview: React.FC<QuotePreviewProps> = ({
  budget,
  company,
  onUpdateCompany,
  initialTab = 'quote',
  editCompany = false,
  onShare,
  onClose,
}) => {
  const [tab, setTab] = useState<QuoteTab>(initialTab);
  const [showInternalMargin, setShowInternalMargin] = useState(false);
  const [editingCompany, setEditingCompany] = useState(editCompany);

  const cur = budget.currency;

  const resourceExplosion = useMemo(() => {
    const map = new Map<
      string,
      { category: string; code: string; name: string; uom: string; unitCost: number; qty: number; cost: number }
    >();
    for (const sec of budget.sections) {
      for (const item of sec.items) {
        if ((item.itemType || 'upa') !== 'upa') continue;
        for (const comp of item.components) {
          const extQty = comp.effectiveQty * item.quantity;
          const extCost = comp.totalCost * item.quantity;
          const key = `${comp.category}::${comp.code}::${comp.name}::${comp.uom}`;
          const prev = map.get(key);
          if (prev) {
            prev.qty += extQty;
            prev.cost += extCost;
          } else {
            map.set(key, {
              category: comp.category,
              code: comp.code,
              name: comp.name,
              uom: comp.uom,
              unitCost: comp.unitCost,
              qty: extQty,
              cost: extCost,
            });
          }
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.cost - a.cost);
  }, [budget]);

  return (
    <div className="min-h-screen bg-slate-100 pb-12 print:min-h-0 print:bg-white print:pb-0">
      {/* Barra de herramientas */}
      <div className="no-print sticky top-0 z-30 border-b border-slate-200/70 bg-white/90 px-4 py-3 backdrop-blur-xl dark:border-slate-800 dark:bg-slate-900/90 sm:px-8">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="btn btn-soft btn-sm"
            >
              <ArrowLeft className="h-4 w-4" />
              Volver
            </button>

            <div className="max-w-full overflow-x-auto">
            <div className="segmented">
              <button
                type="button"
                onClick={() => setTab('quote')}
                aria-pressed={tab === 'quote'}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>
                  Cotización<span className="hidden sm:inline"> para el cliente</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => setTab('upa')}
                aria-pressed={tab === 'upa'}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>
                  Hojas<span className="hidden sm:inline"> técnicas</span> APU
                </span>
              </button>
              <button
                type="button"
                onClick={() => setTab('explosion')}
                aria-pressed={tab === 'explosion'}
              >
                Explosión de insumos
              </button>
            </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {tab === 'quote' && (
              <button
                type="button"
                onClick={() => setShowInternalMargin((v) => !v)}
                className="btn btn-soft btn-sm"
              >
                {showInternalMargin ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showInternalMargin ? 'Ocultar costos internos' : 'Costos internos'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setEditingCompany((v) => !v)}
              className="btn btn-soft btn-sm"
            >
              <Building2 className="h-3.5 w-3.5" />
              Empresa
            </button>
            <button type="button" onClick={onShare} className="btn btn-soft btn-sm">
              <Link2 className="h-3.5 w-3.5" />
              Compartir
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="btn btn-primary btn-sm sm:h-10 sm:px-5"
            >
              <Printer className="h-4 w-4" />
              Imprimir / PDF
            </button>
          </div>
        </div>

        {editingCompany && (
          <div className="well mx-auto mt-3 grid max-w-5xl grid-cols-1 gap-3 p-5 sm:grid-cols-3">
            {COMPANY_FIELDS.map(([field, label]) => (
              <label key={field}>
                <span className="label">{label}</span>
                <input
                  type="text"
                  value={company[field]}
                  onChange={(e) => onUpdateCompany({ ...company, [field]: e.target.value })}
                  className="field field-sm w-full"
                />
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Documento imprimible */}
      <DocumentSheet company={company} quote={budget} heading={HEADINGS[tab]}>
        {tab === 'quote' && <QuoteBody company={company} quote={budget} internal={showInternalMargin ? budget : undefined} />}

        {/* PESTAÑA 2: HOJAS TÉCNICAS APU */}
        {tab === 'upa' && (
          <div className="mt-6 space-y-6">
            {budget.sections.map((sec) =>
              sec.items.map((item) => {
                const c = item.computed;
                return (
                  <div
                    key={item.id}
                    className="print-break-avoid rounded-xl border border-slate-300 bg-white overflow-hidden"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 px-4 py-2.5 text-white">
                      <div>
                        <span className="num text-xs text-sky-300">{item.code}</span>
                        <span className="mx-2 text-slate-500">|</span>
                        <span className="text-sm font-semibold">{item.name}</span>
                      </div>
                      <div className="flex items-center gap-4 text-xs">
                        <span>
                          Unidad: <strong>{item.uom}</strong>
                        </span>
                        <span>
                          Cantidad: <strong>{formatQty(item.quantity)}</strong>
                        </span>
                        <span className="rounded bg-sky-500/20 px-2 py-0.5 num font-bold text-sky-200">
                          Precio Unitario: {formatMoney(c.unitPrice, cur)}
                        </span>
                      </div>
                    </div>

                    {item.itemType === 'simple' ? (
                      <div className="p-4 text-xs text-slate-600">
                        Costo Directo Fijo: <strong>{formatMoney(c.directUnitCost, cur)}</strong> por{' '}
                        {item.uom}.
                      </div>
                    ) : (
                      <div className="relative overflow-x-auto print:overflow-visible">
<table className="w-full min-w-[32rem] text-left text-xs print:min-w-0">
                        <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                          <tr>
                            <th className="px-3 py-2">Categoría</th>
                            <th className="px-3 py-2">Código</th>
                            <th className="px-3 py-2">Insumo</th>
                            <th className="px-3 py-2">Unidad</th>
                            <th className="px-3 py-2 text-right">Rendimiento</th>
                            <th className="px-3 py-2 text-right">Desp. %</th>
                            <th className="px-3 py-2 text-right">Costo Unit.</th>
                            <th className="px-3 py-2 text-right">Costo / {item.uom}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {item.components.map((comp) => (
                            <tr key={comp.id}>
                              <td className="px-3 py-1.5 font-medium text-slate-600">
                                {CATEGORY_META[comp.category].short}
                              </td>
                              <td className="px-3 py-1.5 num whitespace-nowrap text-slate-500">{comp.code}</td>
                              <td className="px-3 py-1.5 font-medium text-slate-800">{comp.name}</td>
                              <td className="px-3 py-1.5 text-slate-600">{comp.uom}</td>
                              <td className="px-3 py-1.5 text-right num">{formatQty(comp.quantity, 4)}</td>
                              <td className="px-3 py-1.5 text-right num">{comp.wastePct}%</td>
                              <td className="px-3 py-1.5 text-right num">
                                {formatMoney(comp.unitCost, cur)}
                              </td>
                              <td className="px-3 py-1.5 text-right num font-semibold">
                                {formatMoney(comp.totalCost, cur)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
</div>
                    )}

                    <div className="grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs sm:grid-cols-6">
                      <div>
                        <span className="text-slate-500">Directo: </span>
                        <strong className="num">{formatMoney(c.directUnitCost, cur)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Ind. ({c.overheadPct}%): </span>
                        <strong className="num">{formatMoney(c.overheadAmount, cur)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Imp. ({c.contingencyPct}%): </span>
                        <strong className="num">{formatMoney(c.contingencyAmount, cur)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Costo Unit.: </span>
                        <strong className="num text-amber-700">{formatMoney(c.totalUnitCost, cur)}</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Util. ({c.profitPct}%): </span>
                        <strong className="num text-emerald-700">{formatMoney(c.profitAmount, cur)}</strong>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500">Precio Unit.: </span>
                        <strong className="num text-slate-900">{formatMoney(c.unitPrice, cur)}</strong>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* PESTAÑA 3: EXPLOSIÓN DE INSUMOS */}
        {tab === 'explosion' && (
          <div className="mt-6">
            <p className="mb-3 text-xs text-slate-600">
              Cantidades consolidadas de insumos y costos totales del proyecto en todas las partidas APU.
            </p>
            <div className="relative overflow-x-auto print:overflow-visible">
<table className="w-full min-w-[32rem] text-left text-xs print:min-w-0">
              <thead className="border-b-2 border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Categoría</th>
                  <th className="px-3 py-2.5">Código</th>
                  <th className="px-3 py-2.5">Insumo</th>
                  <th className="px-3 py-2.5">Unidad</th>
                  <th className="px-3 py-2.5 text-right">Cantidad Total</th>
                  <th className="px-3 py-2.5 text-right">Costo Unitario</th>
                  <th className="px-3 py-2.5 text-right">Costo Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {resourceExplosion.map((res, idx) => (
                  <tr key={`${res.code}-${idx}`}>
                    <td className="px-3 py-2 font-medium text-slate-700">
                      {CATEGORY_META[res.category as keyof typeof CATEGORY_META]?.short || res.category}
                    </td>
                    <td className="px-3 py-2 num whitespace-nowrap text-slate-500">{res.code}</td>
                    <td className="px-3 py-2 font-semibold text-slate-900">{res.name}</td>
                    <td className="px-3 py-2 text-slate-600">{res.uom}</td>
                    <td className="px-3 py-2 text-right num tabular-nums">{formatQty(res.qty, 2)}</td>
                    <td className="px-3 py-2 text-right num tabular-nums">
                      {/* Si el insumo tiene más de un precio, el promedio: cantidad por costo debe dar el total. */}
                      {formatMoney(res.qty > 0 ? res.cost / res.qty : res.unitCost, cur)}
                    </td>
                    <td className="px-3 py-2 text-right num font-bold text-slate-900 tabular-nums">
                      {formatMoney(res.cost, cur)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
</div>
          </div>
        )}
      </DocumentSheet>
    </div>
  );
};
