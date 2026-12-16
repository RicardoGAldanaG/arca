/** Catálogo de unidades y conversiones. Cada unidad lineal se expresa como factor a la unidad base. */

export type UnitCategoryId = 'length' | 'area' | 'volume' | 'mass' | 'pressure' | 'time' | 'temperature';

export interface UnitDef {
  id: string;
  symbol: string;
  name: string;
  /** Factor para llevar 1 unidad a la unidad base de la categoría (no aplica a temperatura). */
  factor: number;
}

export interface UnitCategory {
  id: UnitCategoryId;
  label: string;
  base: string;
  /** Permite convertir precios por unidad ($/m² → $/ft²). Temperatura no. */
  priceable: boolean;
  units: UnitDef[];
  defaults: [string, string];
}

export const UNIT_CATEGORIES: UnitCategory[] = [
  {
    id: 'length',
    label: 'Longitud',
    base: 'm',
    priceable: true,
    defaults: ['m', 'ft'],
    units: [
      { id: 'mm', symbol: 'mm', name: 'Milímetro', factor: 0.001 },
      { id: 'cm', symbol: 'cm', name: 'Centímetro', factor: 0.01 },
      { id: 'm', symbol: 'm', name: 'Metro', factor: 1 },
      { id: 'km', symbol: 'km', name: 'Kilómetro', factor: 1000 },
      { id: 'in', symbol: 'in', name: 'Pulgada', factor: 0.0254 },
      { id: 'ft', symbol: 'ft', name: 'Pie', factor: 0.3048 },
      { id: 'yd', symbol: 'yd', name: 'Yarda', factor: 0.9144 },
      { id: 'mi', symbol: 'mi', name: 'Milla', factor: 1609.344 },
    ],
  },
  {
    id: 'area',
    label: 'Área',
    base: 'm²',
    priceable: true,
    defaults: ['m2', 'ft2'],
    units: [
      { id: 'cm2', symbol: 'cm²', name: 'Centímetro cuadrado', factor: 1e-4 },
      { id: 'm2', symbol: 'm²', name: 'Metro cuadrado', factor: 1 },
      { id: 'ha', symbol: 'ha', name: 'Hectárea', factor: 1e4 },
      { id: 'km2', symbol: 'km²', name: 'Kilómetro cuadrado', factor: 1e6 },
      { id: 'in2', symbol: 'in²', name: 'Pulgada cuadrada', factor: 0.00064516 },
      { id: 'ft2', symbol: 'ft²', name: 'Pie cuadrado', factor: 0.09290304 },
      { id: 'yd2', symbol: 'yd²', name: 'Yarda cuadrada', factor: 0.83612736 },
      { id: 'acre', symbol: 'acre', name: 'Acre', factor: 4046.8564224 },
    ],
  },
  {
    id: 'volume',
    label: 'Volumen',
    base: 'm³',
    priceable: true,
    defaults: ['m3', 'yd3'],
    units: [
      { id: 'ml', symbol: 'ml', name: 'Mililitro (cm³)', factor: 1e-6 },
      { id: 'l', symbol: 'L', name: 'Litro', factor: 1e-3 },
      { id: 'm3', symbol: 'm³', name: 'Metro cúbico', factor: 1 },
      { id: 'in3', symbol: 'in³', name: 'Pulgada cúbica', factor: 1.6387064e-5 },
      { id: 'ft3', symbol: 'ft³', name: 'Pie cúbico', factor: 0.028316846592 },
      { id: 'yd3', symbol: 'yd³', name: 'Yarda cúbica', factor: 0.764554857984 },
      { id: 'galus', symbol: 'gal (EUA)', name: 'Galón estadounidense', factor: 0.003785411784 },
      { id: 'galuk', symbol: 'gal (RU)', name: 'Galón imperial', factor: 0.00454609 },
    ],
  },
  {
    id: 'mass',
    label: 'Masa',
    base: 'kg',
    priceable: true,
    defaults: ['kg', 'lb'],
    units: [
      { id: 'g', symbol: 'g', name: 'Gramo', factor: 0.001 },
      { id: 'kg', symbol: 'kg', name: 'Kilogramo', factor: 1 },
      { id: 't', symbol: 't', name: 'Tonelada métrica', factor: 1000 },
      { id: 'oz', symbol: 'oz', name: 'Onza', factor: 0.028349523125 },
      { id: 'lb', symbol: 'lb', name: 'Libra', factor: 0.45359237 },
      { id: 'tshort', symbol: 'ton (EUA)', name: 'Tonelada corta', factor: 907.18474 },
    ],
  },
  {
    id: 'pressure',
    label: 'Presión y resistencia',
    base: 'Pa',
    priceable: false,
    defaults: ['kgcm2', 'mpa'],
    units: [
      { id: 'pa', symbol: 'Pa', name: 'Pascal', factor: 1 },
      { id: 'kpa', symbol: 'kPa', name: 'Kilopascal', factor: 1e3 },
      { id: 'mpa', symbol: 'MPa', name: 'Megapascal', factor: 1e6 },
      { id: 'bar', symbol: 'bar', name: 'Bar', factor: 1e5 },
      { id: 'kgcm2', symbol: 'kg/cm²', name: 'Kilogramo-fuerza por cm²', factor: 98066.5 },
      { id: 'psi', symbol: 'psi', name: 'Libra por pulgada cuadrada', factor: 6894.757293168 },
      { id: 'tm2', symbol: 't/m²', name: 'Tonelada-fuerza por m²', factor: 9806.65 },
    ],
  },
  {
    id: 'time',
    label: 'Tiempo',
    base: 'h',
    priceable: true,
    defaults: ['h', 'jornada'],
    units: [
      { id: 'min', symbol: 'min', name: 'Minuto', factor: 1 / 60 },
      { id: 'h', symbol: 'h', name: 'Hora', factor: 1 },
      { id: 'jornada', symbol: 'jornada', name: 'Jornada laboral (8 h)', factor: 8 },
      { id: 'dia', symbol: 'día', name: 'Día natural (24 h)', factor: 24 },
      { id: 'semana', symbol: 'semana', name: 'Semana (168 h)', factor: 168 },
    ],
  },
  {
    id: 'temperature',
    label: 'Temperatura',
    base: '°C',
    priceable: false,
    defaults: ['c', 'f'],
    units: [
      { id: 'c', symbol: '°C', name: 'Grado Celsius', factor: 1 },
      { id: 'f', symbol: '°F', name: 'Grado Fahrenheit', factor: 1 },
      { id: 'k', symbol: 'K', name: 'Kelvin', factor: 1 },
    ],
  },
];

const toCelsius = (v: number, from: string) => (from === 'f' ? ((v - 32) * 5) / 9 : from === 'k' ? v - 273.15 : v);
const fromCelsius = (c: number, to: string) => (to === 'f' ? (c * 9) / 5 + 32 : to === 'k' ? c + 273.15 : c);

export function getCategory(id: UnitCategoryId): UnitCategory {
  return UNIT_CATEGORIES.find((c) => c.id === id)!;
}

/**
 * Convierte `value` de una unidad a otra.
 * Con `asPrice` convierte un precio por unidad: $/m² → $/ft² multiplica por (ft² en m²), es decir, el inverso.
 */
export function convert(value: number, categoryId: UnitCategoryId, fromId: string, toId: string, asPrice = false): number {
  const cat = getCategory(categoryId);
  if (cat.id === 'temperature') return fromCelsius(toCelsius(value, fromId), toId);
  const from = cat.units.find((u) => u.id === fromId);
  const to = cat.units.find((u) => u.id === toId);
  if (!from || !to) return NaN;
  return asPrice ? (value * to.factor) / from.factor : (value * from.factor) / to.factor;
}

/** Formato legible: hasta 6 decimales, notación científica para valores extremos. */
export function formatUnitValue(v: number): string {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs !== 0 && (abs < 1e-4 || abs >= 1e12)) return v.toExponential(4).replace('e', ' × 10^');
  return new Intl.NumberFormat('es-MX', { maximumFractionDigits: abs >= 1000 ? 2 : 6 }).format(v);
}
