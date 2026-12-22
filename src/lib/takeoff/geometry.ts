import type { TakeoffItem } from '../../types/takeoff';

/**
 * Medición de mallas de triángulos para cuantificar modelos 3D e IFC: área total, área por orientación
 * (pisos, plafones, muros), volumen, altura y medidas en planta aunque la pieza esté girada.
 * Todo se mide en las unidades del archivo; la conversión a metros se aplica al resumir.
 */

/** Direcciones en planta para buscar el rectángulo mínimo (pasos de 7.5° entre 0° y 90°). */
const PLAN_DIRS = 12;
const COS = Array.from({ length: PLAN_DIRS }, (_, j) => Math.cos((j * Math.PI) / 2 / PLAN_DIRS));
const SIN = Array.from({ length: PLAN_DIRS }, (_, j) => Math.sin((j * Math.PI) / 2 / PLAN_DIRS));

/** Eje vertical del archivo: 1 = Y (glTF, OBJ, IFC vía web-ifc), 2 = Z (STL, muchos CAD). */
export type UpAxis = 1 | 2;

export interface Stats {
  triangles: number;
  /** Área de todas las caras. */
  area: number;
  /** Caras que miran hacia arriba (pisos, cubiertas, tapas). */
  upArea: number;
  /** Caras que miran hacia abajo (plafones, bases). */
  downArea: number;
  /** Caras verticales (muros, frentes, laterales). */
  sideArea: number;
  /** Suma de volúmenes de cada malla (válido si las mallas son cerradas). */
  volume: number;
  vmin: number;
  vmax: number;
  /** Proyecciones mínimas y máximas en planta (2 × PLAN_DIRS). */
  pmin: Float64Array;
  pmax: Float64Array;
}

export function newStats(): Stats {
  return {
    triangles: 0,
    area: 0,
    upArea: 0,
    downArea: 0,
    sideArea: 0,
    volume: 0,
    vmin: Infinity,
    vmax: -Infinity,
    pmin: new Float64Array(2 * PLAN_DIRS).fill(Infinity),
    pmax: new Float64Array(2 * PLAN_DIRS).fill(-Infinity),
  };
}

export function mergeStats(into: Stats, src: Stats): void {
  into.triangles += src.triangles;
  into.area += src.area;
  into.upArea += src.upArea;
  into.downArea += src.downArea;
  into.sideArea += src.sideArea;
  into.volume += src.volume;
  into.vmin = Math.min(into.vmin, src.vmin);
  into.vmax = Math.max(into.vmax, src.vmax);
  for (let k = 0; k < 2 * PLAN_DIRS; k++) {
    into.pmin[k] = Math.min(into.pmin[k], src.pmin[k]);
    into.pmax[k] = Math.max(into.pmax[k], src.pmax[k]);
  }
}

export interface TriangleSource {
  /** Posiciones; el vértice i empieza en i * stride + offset. */
  positions: ArrayLike<number>;
  stride: number;
  offset?: number;
  vertexCount: number;
  /** Índices de triángulos, o null si los vértices van de tres en tres. */
  index: ArrayLike<number> | null;
  /** Rango de índices (grupos de material); por omisión todos. */
  start?: number;
  count?: number;
  /** Matriz 4×4 por columnas que lleva la malla a coordenadas del mundo. */
  matrix?: ArrayLike<number> | null;
}

/** Mide una malla completa (o un grupo de material) y la suma a `stats`. */
export function addMesh(stats: Stats, src: TriangleSource, up: UpAxis, withExtents = true): void {
  const { positions, stride, index } = src;
  const offset = src.offset ?? 0;
  const m = src.matrix ?? null;
  const total = index ? index.length : src.vertexCount;
  const start = Math.max(0, src.start ?? 0);
  const end = Math.min(total, src.count != null && Number.isFinite(src.count) ? start + src.count : total);

  const tx = (i: number): [number, number, number] => {
    const b = i * stride + offset;
    const x = positions[b], y = positions[b + 1], z = positions[b + 2];
    if (!m) return [x, y, z];
    return [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14],
    ];
  };

  let volume = 0;
  for (let t = start; t + 2 < end; t += 3) {
    const a = tx(index ? index[t] : t);
    const b = tx(index ? index[t + 1] : t + 1);
    const c = tx(index ? index[t + 2] : t + 2);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len)) continue;
    const area = len / 2;
    stats.triangles += 1;
    stats.area += area;
    if (len > 0) {
      const vertical = (up === 1 ? ny : nz) / len;
      if (vertical > 0.7) stats.upArea += area;
      else if (vertical < -0.7) stats.downArea += area;
      else if (Math.abs(vertical) < 0.3) stats.sideArea += area;
    }
    volume +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  stats.volume += Math.abs(volume);

  if (!withExtents) return;
  // Medidas: cada vértice una vez (con índices y un rango parcial, solo los que usa el rango).
  const visit = (i: number) => {
    const p = tx(i);
    const vert = up === 1 ? p[1] : p[2];
    const u = p[0];
    const v = up === 1 ? p[2] : p[1];
    if (!Number.isFinite(vert) || !Number.isFinite(u) || !Number.isFinite(v)) return;
    if (vert < stats.vmin) stats.vmin = vert;
    if (vert > stats.vmax) stats.vmax = vert;
    for (let j = 0; j < PLAN_DIRS; j++) {
      const pa = u * COS[j] + v * SIN[j];
      const pb = -u * SIN[j] + v * COS[j];
      if (pa < stats.pmin[j]) stats.pmin[j] = pa;
      if (pa > stats.pmax[j]) stats.pmax[j] = pa;
      if (pb < stats.pmin[PLAN_DIRS + j]) stats.pmin[PLAN_DIRS + j] = pb;
      if (pb > stats.pmax[PLAN_DIRS + j]) stats.pmax[PLAN_DIRS + j] = pb;
    }
  };
  if (index && (start > 0 || end < total)) {
    const seen = new Set<number>();
    for (let t = start; t < end; t++) {
      const i = index[t];
      if (!seen.has(i)) {
        seen.add(i);
        visit(i);
      }
    }
  } else {
    const n = index ? src.vertexCount : end;
    for (let i = 0; i < n; i++) visit(i);
  }
}

export function hasExtents(stats: Stats): boolean {
  return Number.isFinite(stats.vmin) && Number.isFinite(stats.pmin[0]);
}

/** Altura (extensión vertical). */
export function heightOf(stats: Stats): number {
  return hasExtents(stats) ? stats.vmax - stats.vmin : 0;
}

/** Medidas en planta [larga, corta] del rectángulo mínimo que contiene la pieza. */
export function planDims(stats: Stats): [number, number] {
  if (!hasExtents(stats)) return [0, 0];
  let best: [number, number] = [0, 0];
  let bestArea = Infinity;
  for (let j = 0; j < PLAN_DIRS; j++) {
    const a = stats.pmax[j] - stats.pmin[j];
    const b = stats.pmax[PLAN_DIRS + j] - stats.pmin[PLAN_DIRS + j];
    if (a * b < bestArea * (1 - 1e-9)) {
      bestArea = a * b;
      best = a >= b ? [a, b] : [b, a];
    }
  }
  return best;
}

/** Medidas [largo, ancho, alto] (largo y ancho en planta). */
export function dimsOf(stats: Stats): [number, number, number] {
  const [a, b] = planDims(stats);
  return [a, b, heightOf(stats)];
}

/** Medidas de mayor a menor, sin importar la orientación (para tableros y piezas planas). */
export function sortedDims(stats: Stats): [number, number, number] {
  const d = dimsOf(stats).slice().sort((p, q) => q - p);
  return [d[0], d[1], d[2]];
}

export const round = (value: number, digits = 3): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

export function median(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Unidades de longitud que puede traer un archivo y su factor a metros. */
export type LengthUnit = 'm' | 'cm' | 'mm' | 'in' | 'ft';
export const UNIT_TO_M: Record<LengthUnit, number> = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048 };
export const UNIT_LABELS: Record<LengthUnit, string> = {
  m: 'metros',
  cm: 'centímetros',
  mm: 'milímetros',
  in: 'pulgadas',
  ft: 'pies',
};

/**
 * Adivina la unidad por el tamaño total. En carpintería y manufactura (muebles de 0.3 a 3 m) lo común es mm;
 * en obra e interiorismo (locales de 3 a 30 m), metros o centímetros.
 */
export function guessUnit(maxExtent: number, domain = 'general'): LengthUnit {
  if (domain === 'manufacturing') {
    if (maxExtent > 250) return 'mm';
    if (maxExtent > 25) return 'cm';
    return 'm';
  }
  if (maxExtent > 2500) return 'mm';
  if (maxExtent > 250) return 'cm';
  return 'm';
}

/** Formatea un número con separador local. */
export function fmt(value: number, digits = 2): string {
  return value.toLocaleString('es-MX', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** "0.60 × 0.58 × 0.72 m" */
export function fmtDims(d: number[]): string {
  return `${d.map((x) => fmt(x)).join(' × ')} m`;
}

const strip = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

/** Sección sugerida del presupuesto según el nombre de capa, bloque o componente. */
export function guessSection(text: string, fallback: string): string {
  const t = strip(text);
  const rules: Array<[RegExp, string]> = [
    [/puerta|door|\bpta\b|porton/, 'Puertas'],
    [/ventana|window|\bvent\b|cancel|vidrio|glass/, 'Ventanas y cancelería'],
    [/\bwc\b|inodoro|sanitari|lavabo|lavamanos|regadera|ducha|\btina\b|mingitorio|tarja|fregadero|toilet|sink|shower|plumb|hidraul/, 'Muebles de baño e hidráulica'],
    [/lampara|luminari|light|\bspot|contacto|apagador|socket|electr|ilumin/, 'Instalación eléctrica e iluminación'],
    [/gabinete|alacena|cajon|cocina|kitchen|cabinet|countertop|\bisla\b|entrepano|costado|zoclo|repisa|jaladera|bisagra|corredera/, 'Cocina y carpintería'],
    [/silla|mesa|sofa|sillon|cama|escritorio|banco|mueble|furn|chair|table|desk|\bbed\b|estante|librero|closet|vestidor|tocador|recepcion/, 'Mobiliario'],
    [/muro|wall|tabique|mamposter|\bblock|tabla ?roca|drywall|durock/, 'Muros'],
    [/piso|floor|loseta|azulejo|porcelanato|duela|laminado|alfombra|\btile/, 'Pisos'],
    [/plafon|ceiling|cielo|falso/, 'Plafones'],
    [/losa|slab|firme|entrepiso|concreto|columna|column|viga|beam|trabe|zapata|footing|castillo|cadena/, 'Losas y estructura'],
    [/escalera|stair|barandal|railing|rampa|ramp/, 'Escaleras y barandales'],
    [/\broof|techo|azotea|impermeab/, 'Cubiertas'],
    [/pintura|paint|acabado|finish|recubrimiento|cladding/, 'Acabados'],
    [/tablero|board|\bmdf\b|melamina|aglomerado|triplay|canto|chapa/, 'Tableros y cantos'],
  ];
  for (const [re, section] of rules) if (re.test(t)) return section;
  return fallback;
}

/** Nombre limpio para agrupar instancias: quita sufijos como #3, .001, (2), [123456] o :123456. */
export function cleanName(name: string): string {
  return name
    .replace(/\s*\[\d+\]$/, '')
    .replace(/:\d{3,}$/, '')
    .replace(/#\d+$/, '')
    .replace(/\.\d{3}$/, '')
    .replace(/\s*\(\d+\)$/, '')
    .replace(/[_\s]+/g, ' ')
    .trim();
}

/** Nombres que ponen los programas por omisión y no dicen qué es la pieza. */
/** «1 pieza», «3 piezas»: el número con la palabra en singular o en plural. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function isGenericName(name: string): boolean {
  const n = name.trim();
  if (!n) return true;
  if (/^[\d\s._#-]+$/.test(n)) return true;
  if (/^[0-9a-f]{8,}$/i.test(n.replace(/-/g, ''))) return true;
  return /^(id|mesh|node|instance|group|grupo|object|objeto|geometry|geom|component|componente|default|defaultobject|polysurface|untitled|sin t[ií]tulo|scene|escena|root|sketchup|model|modelo|shape|primitive|solid|body|cube|box|plane|cylinder|sphere|layer|capa|material)[\s_.#:-]*\d*([\s_.#:-]*\d+)*$/i.test(
    n,
  );
}

/** Área de una cara de muro: la mitad del área vertical menos las dos cabeceras (si el espesor es creíble). */
export function wallFaceArea(stats: Stats, toM = 1): number {
  const [, short] = planDims(stats);
  const ends = short * toM <= 0.6 ? short * heightOf(stats) : 0;
  return Math.max(stats.sideArea / 2 - ends, 0);
}

/** Si otra unidad da un tamaño creíble (0.3 a 100 m), la sugiere para el aviso de unidades estimadas. */
export function otherUnit(rawSize: number[], current: LengthUnit): { unit: LengthUnit; size: number[] } | null {
  for (const unit of ['mm', 'cm', 'm'] as LengthUnit[]) {
    if (unit === current) continue;
    const size = rawSize.map((x) => x * UNIT_TO_M[unit]);
    const max = Math.max(...size);
    if (max >= 0.3 && max <= 100) return { unit, size };
  }
  return null;
}

/**
 * Deja sin marcar las medidas repetidas (misma sección y unidad, cantidad casi igual), como un piso
 * dibujado con polilíneas y además sombreado, para no sumarlo dos veces al presupuesto.
 */
export function markDuplicates(items: TakeoffItem[]): TakeoffItem[] {
  const kept: TakeoffItem[] = [];
  for (const it of items) {
    if (it.selected !== false && ['m2', 'm3', 'ml', 'm'].includes(it.uom)) {
      const twin = kept.find(
        (k) => k.section === it.section && k.uom === it.uom && Math.abs(k.quantity - it.quantity) <= Math.max(0.015 * Math.max(k.quantity, it.quantity), 0.01),
      );
      if (twin) {
        it.selected = false;
        it.basis = `${it.basis} Parece la misma medida que «${twin.concept}»; se dejó sin marcar para no contarla dos veces.`;
        continue;
      }
      kept.push(it);
    }
  }
  return items;
}
