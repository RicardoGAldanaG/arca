import type { ReactNode } from 'react';
import { formatDay } from '../lib/dates';
import { formatMoney, formatQty } from '../lib/pricing';
import type { CompanyProfile, ComputedBudget } from '../types/budget';
import type { QuoteData } from '../types/revisions';

interface DocumentSheetProps {
  company: CompanyProfile;
  quote: QuoteData;
  heading: string;
  children: ReactNode;
}

/** Hoja imprimible: datos de la empresa, del cliente y del proyecto. */
export function DocumentSheet({ company, quote, heading, children }: DocumentSheetProps) {
  return (
    <div className="print-only-container card mx-auto mt-8 max-w-5xl p-6 sm:p-12">
      <div className="flex flex-wrap items-start justify-between gap-6 border-b-2 border-slate-900 pb-6 dark:border-slate-700">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight break-words text-slate-900">{company.name}</h1>
          <p className="text-sm font-medium text-slate-600">{company.tagline}</p>
          <div className="mt-2 space-y-0.5 text-xs text-slate-500">
            <div>{company.address}</div>
            <div>
              {[company.email, company.phone, company.taxId && `ID Fiscal: ${company.taxId}`].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>

        <div className="sm:text-right">
          <div className="text-xs font-bold uppercase tracking-widest text-sky-700">{heading}</div>
          <div className="mt-1 num text-xl font-bold text-slate-900">{quote.code}</div>
          <div className="mt-2 space-y-0.5 text-xs text-slate-600">
            <div>
              Fecha de emisión: <span className="font-medium text-slate-900">{formatDay(quote.issueDate) || quote.issueDate}</span>
            </div>
            <div>
              Válida hasta: <span className="font-medium text-slate-900">{formatDay(quote.validUntil) || quote.validUntil}</span>
            </div>
            <div>
              Moneda: <span className="font-medium text-slate-900">{quote.currency}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 rounded-xl bg-slate-50 p-4 sm:grid-cols-2">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Preparado Para</div>
          <div className="mt-1 text-sm font-bold text-slate-900">{quote.clientCompany || quote.clientName || 'Cliente'}</div>
          {quote.clientName && quote.clientCompany && (
            <div className="text-xs text-slate-700">Atención: {quote.clientName}</div>
          )}
          {quote.clientAddress && <div className="text-xs text-slate-600">{quote.clientAddress}</div>}
          {quote.clientEmail && <div className="text-xs text-slate-600">{quote.clientEmail}</div>}
        </div>
        <div>
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Título del Proyecto</div>
          <div className="mt-1 text-sm font-bold text-slate-900">{quote.title}</div>
          {quote.notes && <p className="mt-1 text-xs text-slate-600">{quote.notes}</p>}
        </div>
      </div>

      {children}
    </div>
  );
}

interface QuoteBodyProps {
  company: CompanyProfile;
  quote: QuoteData;
  /** El mismo presupuesto con sus costos, para verlos junto a los precios. El enlace del cliente no los recibe. */
  internal?: ComputedBudget;
}

/** Partidas, totales, condiciones y firmas de la cotización. */
export function QuoteBody({ company, quote, internal }: QuoteBodyProps) {
  const cur = quote.currency;
  const s = quote.summary;
  const hasNet = quote.discountType === 'percent' && Number(quote.discountValue) > 0;
  const area = Number(quote.surfaceM2 || 0);
  const advancePct = quote.advancePct ?? 0;
  const costs = internal && new Map(internal.sections.flatMap((sec) => sec.items.map((it) => [it.id, it.computed])));

  type Item = QuoteData['sections'][number]['items'][number];
  const amount = ({ computed: c }: Item) => (hasNet ? c.lineNetSubtotal ?? c.lineSubtotal : c.lineSubtotal);
  const unitPrice = ({ computed: c }: Item) => (hasNet ? c.netUnitPrice ?? c.unitPrice : c.unitPrice);

  return (
    <div className="mt-6 space-y-6">
      {quote.sections.map((sec) => (
        <div key={sec.id}>
          <div className="print-keep-next flex items-center justify-between gap-4 border-b border-slate-300 bg-slate-100 px-3 py-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">{sec.title}</h3>
            <span className="num text-xs font-bold whitespace-nowrap text-slate-900">
              {formatMoney(hasNet ? sec.items.reduce((acc, it) => acc + amount(it), 0) : sec.computed.subtotal, cur)}
            </span>
          </div>

          {/* En el celular cada partida es un renglón con su importe a la vista; con costos internos hace falta la tabla */}
          {!costs && (
            <ul className="divide-y divide-slate-100 text-xs sm:hidden print:hidden">
              {sec.items.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-4 px-3 py-3">
                  <div className="min-w-0">
                    <div className="text-sm leading-snug font-semibold text-slate-900">{item.name}</div>
                    {item.description && <div className="mt-0.5 text-slate-500">{item.description}</div>}
                    <div className="num mt-1 text-slate-600">
                      {formatQty(item.quantity)} {item.uom} × {formatMoney(unitPrice(item), cur)}
                      {hasNet && unitPrice(item) !== item.computed.unitPrice && (
                        <span className="ml-1.5 text-slate-400 line-through">{formatMoney(item.computed.unitPrice, cur)}</span>
                      )}
                    </div>
                  </div>
                  <div className="num text-sm font-semibold whitespace-nowrap text-slate-900">{formatMoney(amount(item), cur)}</div>
                </li>
              ))}
            </ul>
          )}

          <div className={`relative overflow-x-auto print:overflow-visible ${costs ? '' : 'hidden sm:block print:block'}`}>
            {/* Anchos fijos: las columnas quedan alineadas de una sección a otra */}
            <table className={`w-full table-fixed text-left text-xs print:min-w-0 ${costs ? 'min-w-[48rem]' : 'min-w-[36rem]'}`}>
              <colgroup>
                <col className="w-[11%]" />
                <col />
                <col className="w-[8%]" />
                <col className="w-[9%]" />
                {costs && <col className="w-[12%]" />}
                <col className="w-[13%]" />
                {hasNet && <col className="w-[13%]" />}
                {costs && <col className="w-[9%]" />}
                <col className="w-[15%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-slate-200 text-[11px] uppercase text-slate-500">
                  <th className="py-2 pr-2 pl-3">Código</th>
                  <th className="py-2 pr-2">Descripción</th>
                  <th className="py-2 px-2 text-center">Unidad</th>
                  <th className="py-2 px-2 text-right">Cant.</th>
                  {costs && <th className="py-2 px-2 text-right">Costo Unit.</th>}
                  <th className="py-2 px-2 text-right">{hasNet ? 'Precio lista' : 'Precio Unit.'}</th>
                  {hasNet && <th className="py-2 px-2 text-right">Precio neto</th>}
                  {costs && <th className="py-2 px-2 text-right">Margen %</th>}
                  <th className="py-2 pr-3 pl-2 text-right">Importe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sec.items.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 pr-2 pl-3 num break-words text-slate-600">{item.code}</td>
                    <td className="py-2.5 pr-2 break-words">
                      <div className="font-semibold text-slate-900">{item.name}</div>
                      {item.description && <div className="text-[11px] text-slate-500">{item.description}</div>}
                    </td>
                    <td className="py-2.5 px-2 text-center text-slate-600">{item.uom}</td>
                    <td className="py-2.5 px-2 text-right num">{formatQty(item.quantity)}</td>
                    {costs && (
                      <td className="py-2.5 px-2 text-right num text-amber-700">
                        {formatMoney(costs.get(item.id)?.totalUnitCost ?? 0, cur)}
                      </td>
                    )}
                    <td className="py-2.5 px-2 text-right num">{formatMoney(item.computed.unitPrice, cur)}</td>
                    {hasNet && (
                      <td className="py-2.5 px-2 text-right num font-semibold text-slate-900">
                        {formatMoney(unitPrice(item), cur)}
                      </td>
                    )}
                    {costs && (
                      <td className="py-2.5 px-2 text-right num text-emerald-700">
                        {costs.get(item.id)?.effectiveMarginPct ?? 0}%
                      </td>
                    )}
                    <td className="py-2.5 pr-3 pl-2 text-right num font-semibold text-slate-900">{formatMoney(amount(item), cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      <div className="print-break-avoid mt-6 grid grid-cols-1 gap-8 border-t-2 border-slate-200 pt-6 sm:grid-cols-12">
        <div className="sm:col-span-7">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-700">Términos y Condiciones</div>
          <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed text-slate-600">
            {quote.terms || 'Aplican condiciones comerciales estándar.'}
          </p>

          <div className="mt-10 grid grid-cols-2 gap-8 pt-6">
            <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
              Firma Autorizada ({company.name})
            </div>
            <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">Aceptación del Cliente y Fecha</div>
          </div>
        </div>

        <div className="order-first sm:order-none sm:col-span-5">
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
            {internal && (
              <>
                <div className="flex justify-between gap-4 text-xs text-slate-600">
                  <span>Costo Total (Punto de Equilibrio)</span>
                  <span className="num">{formatMoney(internal.summary.breakEvenCostTotal, cur)}</span>
                </div>
                <div className="flex justify-between gap-4 text-xs text-emerald-700">
                  <span>Utilidad Neta ({internal.summary.grossMarginPct}% margen)</span>
                  <span className="num font-semibold">{formatMoney(internal.summary.netProfit, cur)}</span>
                </div>
                <div className="border-b border-slate-200 pb-2" />
              </>
            )}
            <div className="flex justify-between gap-4 text-slate-700">
              <span>{s.discountAmount > 0 ? 'Subtotal de lista' : 'Subtotal'}</span>
              <span className="num">{formatMoney(s.subtotalBeforeDiscount, cur)}</span>
            </div>
            {s.discountAmount > 0 && (
              <>
                <div className="flex justify-between gap-4 text-rose-700">
                  <span>Descuento ({quote.discountType === 'percent' ? `${quote.discountValue}%` : 'Fijo'})</span>
                  <span className="num">-{formatMoney(s.discountAmount, cur)}</span>
                </div>
                <div className="flex justify-between gap-4 font-medium text-slate-800">
                  <span>Subtotal neto</span>
                  <span className="num">{formatMoney(s.netSubtotal, cur)}</span>
                </div>
              </>
            )}
            <div className="flex justify-between gap-4 text-slate-700">
              <span>
                {quote.taxName} ({quote.taxRate}%{quote.taxIncluded ? ' incl.' : ''})
              </span>
              <span className="num">{formatMoney(s.taxAmount, cur)}</span>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-t-2 border-slate-900 pt-2.5 text-lg font-bold text-slate-900">
              <span className="text-base whitespace-nowrap">Total General</span>
              <span className="num ml-auto whitespace-nowrap">{formatMoney(s.grandTotal, cur)}</span>
            </div>
            {area > 0 && (
              <div className="flex justify-between gap-4 text-xs text-slate-500">
                <span>
                  Precio neto por m² (sin {quote.taxName}) · {formatQty(area)} m²
                </span>
                <span className="num">{formatMoney(s.taxableBase / area, cur)}</span>
              </div>
            )}
            {advancePct > 0 && advancePct < 100 && (
              <div className="mt-2 space-y-1 border-t border-slate-200 pt-2 text-xs text-slate-700">
                <div className="flex justify-between gap-4">
                  <span>Anticipo ({advancePct}%)</span>
                  <span className="num font-semibold">{formatMoney((s.grandTotal * advancePct) / 100, cur)}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span>Pago final ({100 - advancePct}%)</span>
                  <span className="num font-semibold">
                    {formatMoney(s.grandTotal - (s.grandTotal * advancePct) / 100, cur)}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
