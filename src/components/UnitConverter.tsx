import React, { useMemo, useState } from 'react';
import { ArrowLeftRight, Check, Copy, Tag } from 'lucide-react';
import {
  UNIT_CATEGORIES,
  convert,
  formatUnitValue,
  getCategory,
  type UnitCategoryId,
} from '../lib/units';

interface Preset {
  label: string;
  category: UnitCategoryId;
  value: number;
  from: string;
  to: string;
  asPrice?: boolean;
}

const PRESETS: Preset[] = [
  { label: "f'c 210 kg/cm² a MPa", category: 'pressure', value: 210, from: 'kgcm2', to: 'mpa' },
  { label: "f'c 250 kg/cm² a psi", category: 'pressure', value: 250, from: 'kgcm2', to: 'psi' },
  { label: '110 m² a ft²', category: 'area', value: 110, from: 'm2', to: 'ft2' },
  { label: '$663 por m² a $ por ft²', category: 'area', value: 663, from: 'm2', to: 'ft2', asPrice: true },
  { label: '1 yd³ de concreto a m³', category: 'volume', value: 1, from: 'yd3', to: 'm3' },
  { label: 'Varilla 3/8" (in) a mm', category: 'length', value: 0.375, from: 'in', to: 'mm' },
  { label: '$24 por hora a $ por jornada', category: 'time', value: 24, from: 'h', to: 'jornada', asPrice: true },
  { label: '1 ton (EUA) a kg', category: 'mass', value: 1, from: 'tshort', to: 'kg' },
];

export const UnitConverter: React.FC = () => {
  const [categoryId, setCategoryId] = useState<UnitCategoryId>('area');
  const [value, setValue] = useState('110');
  const [fromId, setFromId] = useState('m2');
  const [toId, setToId] = useState('ft2');
  const [asPrice, setAsPrice] = useState(false);
  const [copied, setCopied] = useState(false);

  const category = getCategory(categoryId);
  const priceMode = asPrice && category.priceable;
  const numeric = parseFloat(value.replace(',', '.'));
  const result = Number.isFinite(numeric) ? convert(numeric, categoryId, fromId, toId, priceMode) : NaN;
  const from = category.units.find((u) => u.id === fromId)!;
  const to = category.units.find((u) => u.id === toId)!;
  const unitLabel = (symbol: string) => (priceMode ? `$ / ${symbol}` : symbol);

  const equivalences = useMemo(
    () =>
      category.units.map((u) => ({
        unit: u,
        value: Number.isFinite(numeric) ? convert(numeric, categoryId, fromId, u.id, priceMode) : NaN,
      })),
    [category, categoryId, fromId, numeric, priceMode]
  );

  const selectCategory = (id: UnitCategoryId) => {
    const cat = getCategory(id);
    setCategoryId(id);
    setFromId(cat.defaults[0]);
    setToId(cat.defaults[1]);
    if (!cat.priceable) setAsPrice(false);
  };

  const applyPreset = (p: Preset) => {
    setCategoryId(p.category);
    setFromId(p.from);
    setToId(p.to);
    setValue(String(p.value));
    setAsPrice(Boolean(p.asPrice));
  };

  const copyResult = async () => {
    try {
      await navigator.clipboard.writeText(String(Number(result.toPrecision(12))));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* el portapapeles puede no estar disponible */
    }
  };

  const unitSelect = (val: string, onChangeUnit: (id: string) => void, dark = false, label = '') => (
    <select
      value={val}
      onChange={(e) => onChangeUnit(e.target.value)}
      aria-label={label}
      className={
        dark
          ? 'w-full cursor-pointer rounded-xl border border-white/10 bg-white/10 px-3 py-2 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.08)] focus:border-sky-400 focus:outline-none [&>option]:text-slate-900'
          : 'field bg-white font-semibold'
      }
    >
      {category.units.map((u) => (
        <option key={u.id} value={u.id}>
          {u.name} ({u.symbol})
        </option>
      ))}
    </select>
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">Conversiones</h1>
        <p className="mt-1 text-sm text-slate-500">
          Convierte cantidades y precios unitarios entre sistemas métrico e inglés antes de capturarlos en tus partidas.
        </p>
      </div>

      <div className="-mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
        <div className="segmented">
          {UNIT_CATEGORIES.map((c) => (
            <button key={c.id} type="button" aria-pressed={c.id === categoryId} onClick={() => selectCategory(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Convertidor principal */}
      <div className="card p-5 sm:p-8">
        <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <div className="tile p-5 sm:p-6">
            <div className="eyebrow">De</div>
            <div className="relative mt-2">
              {priceMode && (
                <span className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-2xl font-bold text-slate-400">$</span>
              )}
              <input
                type="text"
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                aria-label="Valor a convertir"
                className={`field num h-16 text-3xl font-bold sm:text-4xl ${priceMode ? 'pl-10' : ''}`}
              />
            </div>
            <div className="mt-3">{unitSelect(fromId, setFromId, false, 'Unidad de origen')}</div>
          </div>

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => {
                setFromId(toId);
                setToId(fromId);
              }}
              className="btn btn-soft h-12 w-12 px-0 transition-transform hover:rotate-180"
              title="Intercambiar unidades"
              aria-label="Intercambiar unidades"
            >
              <ArrowLeftRight className="h-5 w-5" />
            </button>
          </div>

          <div className="panel-dark p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <div className="text-xs font-medium text-sky-300">A</div>
              <button
                type="button"
                onClick={copyResult}
                disabled={!Number.isFinite(result)}
                className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copiado' : 'Copiar'}
              </button>
            </div>
            <div className="num mt-2 flex h-16 items-center truncate text-3xl font-bold sm:text-4xl" aria-live="polite">
              {priceMode && Number.isFinite(result) ? '$' : ''}
              {formatUnitValue(result)}
            </div>
            <div className="mt-3">{unitSelect(toId, setToId, true, 'Unidad de destino')}</div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <p className="num text-sm text-slate-500">
            {categoryId === 'temperature' ? (
              <>Conversión de escala (no proporcional).</>
            ) : priceMode ? (
              <>
                1 {from.symbol} = {formatUnitValue(convert(1, categoryId, fromId, toId))} {to.symbol} · el precio por {to.symbol} es{' '}
                {formatUnitValue(convert(1, categoryId, fromId, toId, true))} veces el precio por {from.symbol}
              </>
            ) : (
              <>
                1 {from.symbol} = {formatUnitValue(convert(1, categoryId, fromId, toId))} {to.symbol}
              </>
            )}
          </p>
          {category.priceable && (
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm font-medium text-slate-700">
              <span className="relative inline-flex">
                <input
                  type="checkbox"
                  checked={asPrice}
                  onChange={(e) => setAsPrice(e.target.checked)}
                  className="peer sr-only"
                />
                <span className="h-6 w-11 rounded-full bg-slate-200 shadow-[inset_0_1px_3px_rgb(15_23_42/0.18)] transition peer-checked:bg-sky-500" />
                <span className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow-e1 transition peer-checked:translate-x-5" />
              </span>
              <Tag className="h-4 w-4 text-sky-600" />
              Convertir como precio unitario
            </label>
          )}
        </div>
      </div>

      {/* Todas las equivalencias */}
      <div>
        <h2 className="mb-3 text-lg font-bold tracking-tight">
          {formatUnitValue(numeric)} {unitLabel(from.symbol)} equivale a
        </h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {equivalences.map(({ unit, value: v }) => {
            const active = unit.id === toId;
            return (
              <button
                key={unit.id}
                type="button"
                onClick={() => setToId(unit.id)}
                className={`card card-hover min-w-0 p-4 text-left ${active ? 'ring-2 ring-sky-500' : ''}`}
              >
                <div className="truncate text-xs text-slate-500">{unit.name}</div>
                <div className="num mt-1 truncate text-lg font-bold text-slate-900">
                  {priceMode && Number.isFinite(v) ? '$' : ''}
                  {formatUnitValue(v)}
                </div>
                <div className="text-xs font-medium text-sky-700">{unitLabel(unit.symbol)}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Atajos frecuentes */}
      <div className="card p-6">
        <h2 className="text-sm font-semibold text-slate-900">Conversiones frecuentes en obra y cotización</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button key={p.label} type="button" onClick={() => applyPreset(p)} className="btn btn-soft btn-sm">
              {p.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
