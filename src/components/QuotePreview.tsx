import React, { useMemo, useState } from 'react';
import { ArrowLeft, Building2, Eye, EyeOff, FileText, Layers, Printer } from 'lucide-react';
import { CATEGORY_META, formatMoney, formatQty } from '../lib/pricing';
import type { CompanyProfile, ComputedBudget } from '../types/budget';

interface QuotePreviewProps {
  budget: ComputedBudget;
  company: CompanyProfile;
  onUpdateCompany: (next: CompanyProfile) => void;
  initialTab?: 'quote' | 'upa' | 'explosion';
  onClose: () => void;
}

export const QuotePreview: React.FC<QuotePreviewProps> = ({
  budget,
  company,
  onUpdateCompany,
  initialTab = 'quote',
  onClose,
}) => {
  const [tab, setTab] = useState<'quote' | 'upa' | 'explosion'>(initialTab);
  const [showInternalMargin, setShowInternalMargin] = useState(false);
  const [editingCompany, setEditingCompany] = useState(false);

  const cur = budget.currency;
  const s = budget.summary;
  const hasNet = budget.discountType === 'percent' && Number(budget.discountValue) > 0;
  const area = Number(budget.surfaceM2 || 0);
  const advancePct = budget.advancePct ?? 0;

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
    <div className="min-h-screen bg-slate-100 pb-12">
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
                Cotización<span className="hidden sm:inline"> para Cliente</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('upa')}
                aria-pressed={tab === 'upa'}
              >
                <Layers className="h-3.5 w-3.5" />
                Hojas<span className="hidden sm:inline"> Técnicas</span> APU
              </button>
              <button
                type="button"
                onClick={() => setTab('explosion')}
                aria-pressed={tab === 'explosion'}
              >
                Explosión de Insumos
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
          <div className="well mx-auto mt-3 grid max-w-5xl grid-cols-2 gap-3 p-5 sm:grid-cols-3">
            <div>
              <label className="label">Nombre de Empresa / Estudio</label>
              <input
                type="text"
                value={company.name}
                onChange={(e) => onUpdateCompany({ ...company, name: e.target.value })}
                className="field field-sm w-full"
              />
            </div>
            <div>
              <label className="label">Eslogan / Giro</label>
              <input
                type="text"
                value={company.tagline}
                onChange={(e) => onUpdateCompany({ ...company, tagline: e.target.value })}
                className="field field-sm w-full"
              />
            </div>
            <div>
              <label className="label">RFC / ID Fiscal</label>
              <input
                type="text"
                value={company.taxId}
                onChange={(e) => onUpdateCompany({ ...company, taxId: e.target.value })}
                className="field field-sm w-full"
              />
            </div>
            <div>
              <label className="label">Dirección</label>
              <input
                type="text"
                value={company.address}
                onChange={(e) => onUpdateCompany({ ...company, address: e.target.value })}
                className="field field-sm w-full"
              />
            </div>
            <div>
              <label className="label">Correo electrónico</label>
              <input
                type="text"
                value={company.email}
                onChange={(e) => onUpdateCompany({ ...company, email: e.target.value })}
                className="field field-sm w-full"
              />
            </div>
            <div>
              <label className="label">Teléfono</label>
              <input
                type="text"
                value={company.phone}
                onChange={(e) => onUpdateCompany({ ...company, phone: e.target.value })}
                className="field field-sm w-full"
              />
            </div>
          </div>
        )}
      </div>

      {/* Documento imprimible */}
      <div className="print-only-container card mx-auto mt-8 max-w-5xl p-6 sm:p-12">
        {/* Encabezado */}
        <div className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-slate-900 pb-6 dark:border-slate-700">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{company.name}</h1>
            <p className="text-sm font-medium text-slate-600">{company.tagline}</p>
            <div className="mt-2 space-y-0.5 text-xs text-slate-500">
              <div>{company.address}</div>
              <div>
                {company.email} · {company.phone}
                {company.taxId ? ` · ID Fiscal: ${company.taxId}` : ''}
              </div>
            </div>
          </div>

          <div className="text-right">
            <div className="text-xs font-bold uppercase tracking-widest text-sky-700">
              {tab === 'quote'
                ? 'Cotización Oficial / Presupuesto'
                : tab === 'upa'
                ? 'Análisis de Precios Unitarios (APU)'
                : 'Explosión Consolidada de Insumos'}
            </div>
            <div className="mt-1 num text-xl font-bold text-slate-900">{budget.code}</div>
            <div className="mt-2 space-y-0.5 text-xs text-slate-600">
              <div>
                Fecha de emisión: <span className="font-medium text-slate-900">{budget.issueDate}</span>
              </div>
              <div>
                Válida hasta: <span className="font-medium text-slate-900">{budget.validUntil}</span>
              </div>
              <div>
                Moneda: <span className="font-medium text-slate-900">{budget.currency}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Cliente y Proyecto */}
        <div className="mt-6 grid grid-cols-1 gap-6 rounded-xl bg-slate-50 p-4 sm:grid-cols-2">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Preparado Para</div>
            <div className="mt-1 text-sm font-bold text-slate-900">
              {budget.clientCompany || budget.clientName || 'Cliente'}
            </div>
            {budget.clientName && budget.clientCompany && (
              <div className="text-xs text-slate-700">Atención: {budget.clientName}</div>
            )}
            {budget.clientAddress && <div className="text-xs text-slate-600">{budget.clientAddress}</div>}
            {budget.clientEmail && <div className="text-xs text-slate-600">{budget.clientEmail}</div>}
          </div>
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Título del Proyecto
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900">{budget.title}</div>
            {budget.notes && <p className="mt-1 text-xs text-slate-600">{budget.notes}</p>}
          </div>
        </div>

        {/* PESTAÑA 1: COTIZACIÓN */}
        {tab === 'quote' && (
          <div className="mt-6 space-y-6">
            {budget.sections.map((sec) => {
              const sectionTotal = hasNet
                ? sec.items.reduce(
                    (acc, it) => acc + (it.computed.lineNetSubtotal ?? it.computed.lineSubtotal),
                    0
                  )
                : sec.computed.subtotal;
              return (
              <div key={sec.id} className="print-break-avoid">
                <div className="flex items-center justify-between border-b border-slate-300 bg-slate-100 px-3 py-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">{sec.title}</h3>
                  <span className="num text-xs font-bold text-slate-900">
                    {formatMoney(sectionTotal, cur)}
                  </span>
                </div>
                <div className="relative overflow-x-auto print:overflow-visible">
<table className="w-full min-w-[32rem] text-left text-xs print:min-w-0">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                      <th className="py-2 pr-2">Código</th>
                      <th className="py-2 pr-2">Descripción</th>
                      <th className="py-2 px-2 text-center">Unidad</th>
                      <th className="py-2 px-2 text-right">Cant.</th>
                      {showInternalMargin && <th className="py-2 px-2 text-right">Costo Unit.</th>}
                      <th className="py-2 px-2 text-right">{hasNet ? 'Precio lista' : 'Precio Unit.'}</th>
                      {hasNet && <th className="py-2 px-2 text-right">Precio neto</th>}
                      {showInternalMargin && <th className="py-2 px-2 text-right">Margen %</th>}
                      <th className="py-2 pl-2 text-right">Importe</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sec.items.map((item) => (
                      <tr key={item.id}>
                        <td className="py-2.5 pr-2 num text-slate-600">{item.code}</td>
                        <td className="py-2.5 pr-2">
                          <div className="font-semibold text-slate-900">{item.name}</div>
                          {item.description && (
                            <div className="text-[11px] text-slate-500">{item.description}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-center text-slate-600">{item.uom}</td>
                        <td className="py-2.5 px-2 text-right num tabular-nums">
                          {formatQty(item.quantity)}
                        </td>
                        {showInternalMargin && (
                          <td className="py-2.5 px-2 text-right num text-amber-700 tabular-nums">
                            {formatMoney(item.computed.totalUnitCost, cur)}
                          </td>
                        )}
                        <td className="py-2.5 px-2 text-right num tabular-nums">
                          {formatMoney(item.computed.unitPrice, cur)}
                        </td>
                        {hasNet && (
                          <td className="py-2.5 px-2 text-right num font-semibold text-slate-900 tabular-nums">
                            {formatMoney(item.computed.netUnitPrice ?? item.computed.unitPrice, cur)}
                          </td>
                        )}
                        {showInternalMargin && (
                          <td className="py-2.5 px-2 text-right num text-emerald-700 tabular-nums">
                            {item.computed.effectiveMarginPct}%
                          </td>
                        )}
                        <td className="py-2.5 pl-2 text-right num font-semibold text-slate-900 tabular-nums">
                          {formatMoney(
                            hasNet ? item.computed.lineNetSubtotal ?? item.computed.lineSubtotal : item.computed.lineSubtotal,
                            cur
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
</div>
              </div>
              );
            })}

            {/* Totales y Términos */}
            <div className="print-break-avoid mt-6 grid grid-cols-1 gap-8 border-t-2 border-slate-200 pt-6 sm:grid-cols-12">
              <div className="sm:col-span-7">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Términos y Condiciones
                </div>
                <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-slate-600">
                  {budget.terms || 'Aplican condiciones comerciales estándar.'}
                </p>

                <div className="mt-10 grid grid-cols-2 gap-8 pt-6">
                  <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                    Firma Autorizada ({company.name})
                  </div>
                  <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                    Aceptación del Cliente y Fecha
                  </div>
                </div>
              </div>

              <div className="sm:col-span-5">
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
                  {showInternalMargin && (
                    <>
                      <div className="flex justify-between text-xs text-slate-600">
                        <span>Costo Total (Punto de Equilibrio)</span>
                        <span className="num tabular-nums">
                          {formatMoney(s.breakEvenCostTotal, cur)}
                        </span>
                      </div>
                      <div className="flex justify-between text-xs text-emerald-700">
                        <span>Utilidad Neta ({s.grossMarginPct}% margen)</span>
                        <span className="num font-semibold tabular-nums">
                          {formatMoney(s.netProfit, cur)}
                        </span>
                      </div>
                      <div className="border-b border-slate-200 pb-2" />
                    </>
                  )}
                  <div className="flex justify-between text-slate-700">
                    <span>{s.discountAmount > 0 ? 'Subtotal de lista' : 'Subtotal'}</span>
                    <span className="num tabular-nums">
                      {formatMoney(s.subtotalBeforeDiscount, cur)}
                    </span>
                  </div>
                  {s.discountAmount > 0 && (
                    <>
                      <div className="flex justify-between text-rose-700">
                        <span>
                          Descuento (
                          {budget.discountType === 'percent' ? `${budget.discountValue}%` : 'Fijo'})
                        </span>
                        <span className="num tabular-nums">
                          -{formatMoney(s.discountAmount, cur)}
                        </span>
                      </div>
                      <div className="flex justify-between font-medium text-slate-800">
                        <span>Subtotal neto</span>
                        <span className="num tabular-nums">{formatMoney(s.netSubtotal, cur)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-slate-700">
                    <span>
                      {budget.taxName} ({budget.taxRate}%{budget.taxIncluded ? ' incl.' : ''})
                    </span>
                    <span className="num tabular-nums">{formatMoney(s.taxAmount, cur)}</span>
                  </div>
                  <div className="flex justify-between border-t-2 border-slate-900 pt-2.5 text-lg font-bold text-slate-900">
                    <span>Total General</span>
                    <span className="num tabular-nums">{formatMoney(s.grandTotal, cur)}</span>
                  </div>
                  {area > 0 && (
                    <div className="flex justify-between text-xs text-slate-500">
                      <span>Precio neto por m² (sin {budget.taxName}) · {formatQty(area)} m²</span>
                      <span className="num">{formatMoney(s.netSubtotal / area, cur)}</span>
                    </div>
                  )}
                  {advancePct > 0 && advancePct < 100 && (
                    <div className="mt-2 space-y-1 border-t border-slate-200 pt-2 text-xs text-slate-700">
                      <div className="flex justify-between">
                        <span>Anticipo ({advancePct}%)</span>
                        <span className="num font-semibold">{formatMoney((s.grandTotal * advancePct) / 100, cur)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>Pago final ({100 - advancePct}%)</span>
                        <span className="num font-semibold">{formatMoney(s.grandTotal - (s.grandTotal * advancePct) / 100, cur)}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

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
                              <td className="px-3 py-1.5 num text-slate-500">{comp.code}</td>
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
                    <td className="px-3 py-2 num text-slate-500">{res.code}</td>
                    <td className="px-3 py-2 font-semibold text-slate-900">{res.name}</td>
                    <td className="px-3 py-2 text-slate-600">{res.uom}</td>
                    <td className="px-3 py-2 text-right num tabular-nums">{formatQty(res.qty, 2)}</td>
                    <td className="px-3 py-2 text-right num tabular-nums">
                      {formatMoney(res.unitCost, cur)}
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
      </div>
    </div>
  );
};
