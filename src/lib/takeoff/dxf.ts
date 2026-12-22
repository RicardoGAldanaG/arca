/**
 * Lectura de planos DXF (texto) en el navegador: longitudes y áreas por capa, conteo de bloques
 * (puertas, muebles, salidas), áreas de sombreados, textos, cotas y espacios cerrados con nombre.
 * Los DWG no se pueden leer aquí: AutoCAD los exporta a DXF con «Guardar como».
 */
import type { LocalReading, TakeoffItem, TakeoffSpace, TakeoffTable } from '../../types/takeoff';
import { fmt, guessSection, markDuplicates, otherUnit, plural, round, UNIT_LABELS, UNIT_TO_M, type LengthUnit } from './geometry';

type Pair = [number, string];
interface Pt {
  x: number;
  y: number;
}

interface LayerAcc {
  /** Líneas, arcos, splines y polilíneas abiertas. */
  length: number;
  closedCount: number;
  closedArea: number;
  closedPerimeter: number;
  circles: number;
  hatchArea: number;
  hatchCount: number;
  entities: number;
}

interface InsertRef {
  name: string;
  layer: string;
  sx: number;
  sy: number;
  mult: number;
}

interface Container {
  layers: Map<string, LayerAcc>;
  inserts: InsertRef[];
  hatches: Map<string, { layer: string; pattern: string; area: number; count: number }>;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface DxfRaw {
  version: string;
  insUnits: number | null;
  model: Container;
  blocks: Map<string, Container & { flags: number }>;
  /** Bloques dinámicos anónimos (*U12) → nombre original. */
  blockAlias: Map<string, string>;
  hiddenLayers: string[];
  texts: Array<{ text: string; x: number; y: number; h: number }>;
  dims: number[];
  closedShapes: Array<{ layer: string; area: number; perimeter: number; poly: Pt[]; minX: number; minY: number; maxX: number; maxY: number }>;
  entityCount: number;
  images: number;
  paperSpaceSkipped: number;
}

const MAX_TEXTS = 20000;
const MAX_SHAPES = 4000;

const newAcc = (): LayerAcc => ({
  length: 0,
  closedCount: 0,
  closedArea: 0,
  closedPerimeter: 0,
  circles: 0,
  hatchArea: 0,
  hatchCount: 0,
  entities: 0,
});

const newContainer = (): Container => ({
  layers: new Map(),
  inserts: [],
  hatches: new Map(),
  minX: Infinity,
  minY: Infinity,
  maxX: -Infinity,
  maxY: -Infinity,
});

function accOf(c: Container, layer: string): LayerAcc {
  let a = c.layers.get(layer);
  if (!a) {
    a = newAcc();
    c.layers.set(layer, a);
  }
  return a;
}

function grow(c: { minX: number; minY: number; maxX: number; maxY: number }, x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  if (x < c.minX) c.minX = x;
  if (y < c.minY) c.minY = y;
  if (x > c.maxX) c.maxX = x;
  if (y > c.maxY) c.maxY = y;
}

/** Tramo recto o curvo (bulge) entre dos vértices: longitud y área extra del segmento circular. */
function segment(p: Pt, q: Pt, bulge: number): { length: number; extra: number } {
  const c = Math.hypot(q.x - p.x, q.y - p.y);
  if (!bulge || c === 0) return { length: c, extra: 0 };
  const theta = 4 * Math.atan(Math.abs(bulge));
  const r = c / (2 * Math.sin(theta / 2));
  return { length: r * theta, extra: Math.sign(bulge) * ((r * r) / 2) * (theta - Math.sin(theta)) };
}

export function polyMetrics(pts: Pt[], bulges: number[], closed: boolean): { length: number; area: number } {
  const n = pts.length;
  if (n < 2) return { length: 0, area: 0 };
  let length = 0;
  let twiceArea = 0;
  let extra = 0;
  const segs = closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const p = pts[k];
    const q = pts[(k + 1) % n];
    const s = segment(p, q, bulges[k] || 0);
    length += s.length;
    extra += s.extra;
    twiceArea += p.x * q.y - q.x * p.y;
  }
  return { length, area: closed && n >= 3 ? Math.abs(twiceArea / 2 + extra) : 0 };
}

function arcPoints(cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Pt[] {
  let start = (a0 * Math.PI) / 180;
  let end = (a1 * Math.PI) / 180;
  if (!ccw) {
    start = -start;
    end = -end;
  }
  let sweep = ccw ? end - start : start - end;
  while (sweep <= 0) sweep += 2 * Math.PI;
  const steps = Math.max(4, Math.ceil(sweep / (Math.PI / 16)));
  const out: Pt[] = [];
  for (let s = 0; s <= steps; s++) {
    const a = ccw ? start + (sweep * s) / steps : start - (sweep * s) / steps;
    out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return out;
}

function shoelace(pts: Pt[]): number {
  let twice = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    const q = pts[(k + 1) % pts.length];
    twice += p.x * q.y - q.x * p.y;
  }
  return twice / 2;
}

/** Área de un sombreado (HATCH) a partir de sus contornos: polilíneas o bordes de líneas y arcos. */
function hatchArea(body: Pair[]): number {
  let k = body.findIndex(([c]) => c === 91);
  if (k < 0) return 0;
  const paths = parseInt(body[k][1], 10) || 0;
  k += 1;
  const at = (code: number) => (k < body.length && body[k][0] === code ? parseFloat(body[k++][1]) : NaN);
  const outer: number[] = [];
  const inner: number[] = [];
  for (let p = 0; p < paths; p++) {
    while (k < body.length && body[k][0] !== 92) k++;
    if (k >= body.length) break;
    const flags = parseInt(body[k][1], 10) || 0;
    k += 1;
    let area = 0;
    if (flags & 2) {
      const hasBulge = at(72) === 1;
      at(73);
      const count = at(93);
      const pts: Pt[] = [];
      const bulges: number[] = [];
      for (let v = 0; v < count; v++) {
        const x = at(10);
        const y = at(20);
        const b = hasBulge ? at(42) : 0;
        if (!Number.isFinite(x) || !Number.isFinite(y)) break;
        pts.push({ x, y });
        bulges.push(Number.isFinite(b) ? b : 0);
      }
      area = polyMetrics(pts, bulges, true).area;
    } else {
      const edges = at(93);
      const pts: Pt[] = [];
      for (let e = 0; e < edges && k < body.length; e++) {
        const type = at(72);
        if (type === 1) {
          const x1 = at(10), y1 = at(20), x2 = at(11), y2 = at(21);
          pts.push({ x: x1, y: y1 }, { x: x2, y: y2 });
        } else if (type === 2) {
          const cx = at(10), cy = at(20), r = at(40), a0 = at(50), a1 = at(51), ccw = at(73);
          pts.push(...arcPoints(cx, cy, r, a0, a1, ccw !== 0));
        } else if (type === 3) {
          const cx = at(10), cy = at(20), mx = at(11), my = at(21), ratio = at(40), a0 = at(50), a1 = at(51), ccw = at(73);
          const a = Math.hypot(mx, my);
          const rot = Math.atan2(my, mx);
          for (const q of arcPoints(0, 0, 1, a0, a1, ccw !== 0)) {
            const ex = q.x * a;
            const ey = q.y * a * ratio;
            pts.push({ x: cx + ex * Math.cos(rot) - ey * Math.sin(rot), y: cy + ex * Math.sin(rot) + ey * Math.cos(rot) });
          }
        } else {
          // Spline: se aproxima con sus puntos de control.
          while (k < body.length && ![72, 92, 97].includes(body[k][0])) {
            if (body[k][0] === 10 && k + 1 < body.length && body[k + 1][0] === 20) {
              pts.push({ x: parseFloat(body[k][1]), y: parseFloat(body[k + 1][1]) });
              k += 2;
            } else k += 1;
          }
        }
      }
      const clean = pts.filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
      area = clean.length >= 3 ? Math.abs(shoelace(clean)) : 0;
    }
    if (flags & 17 || (p === 0 && !outer.length)) outer.push(area);
    else inner.push(area);
  }
  const total = outer.reduce((a, b) => a + b, 0) - inner.reduce((a, b) => a + b, 0);
  return total > 0 ? total : Math.max(0, ...outer, ...inner);
}

/** Quita los códigos de formato de MTEXT y los símbolos especiales (%%c, %%d, \U+00F3). */
export function cleanDxfText(raw: string): string {
  return raw
    .replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[uUoOkK]/g, '')
    .replace(/%%%/g, '%')
    .replace(/\\[Pp]/g, ' ')
    .replace(/\\S([^;]*);/g, (_, s: string) => s.replace(/[\^#]/g, '/'))
    .replace(/\\[ACcFfHhQqTtWw][^;\\]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDxf(text: string): DxfRaw {
  const lines = text.split(/\r\n|\n|\r/);
  let li = 0;
  let pending: Pair | null = null;
  const next = (): Pair | null => {
    if (pending) {
      const p = pending;
      pending = null;
      return p;
    }
    while (li + 1 < lines.length) {
      const code = parseInt(lines[li], 10);
      if (Number.isNaN(code)) {
        li += 1;
        continue;
      }
      const value = lines[li + 1].trim();
      li += 2;
      return [code, value];
    }
    return null;
  };
  /** Lee los pares de la entidad actual; deja pendiente el siguiente código 0. */
  const collect = (): Pair[] => {
    const out: Pair[] = [];
    for (;;) {
      const p = next();
      if (!p) break;
      if (p[0] === 0) {
        pending = p;
        break;
      }
      out.push(p);
    }
    return out;
  };

  const raw: DxfRaw = {
    version: '',
    insUnits: null,
    model: newContainer(),
    blocks: new Map(),
    blockAlias: new Map(),
    hiddenLayers: [],
    texts: [],
    dims: [],
    closedShapes: [],
    entityCount: 0,
    images: 0,
    paperSpaceSkipped: 0,
  };
  const hidden = new Set<string>();
  const handleToName = new Map<string, string>();
  const reprHandle = new Map<string, string>();

  const handleEntity = (type: string, target: Container, isModel: boolean) => {
    const body = collect();
    const get = (code: number): string | undefined => {
      for (const [c, v] of body) if (c === code) return v;
      return undefined;
    };
    const num = (code: number, def = 0): number => {
      const v = get(code);
      const x = v == null ? NaN : parseFloat(v);
      return Number.isFinite(x) ? x : def;
    };
    const layer = get(8) ?? '0';
    const paper = isModel && get(67) === '1';
    const skip = paper || hidden.has(layer);

    // Hijos que van después de la entidad: vértices de POLYLINE y atributos de INSERT.
    const vertices: Array<{ x: number; y: number; b: number; flags: number }> = [];
    if (type === 'POLYLINE') {
      for (;;) {
        const p = next();
        if (!p) break;
        if (p[0] === 0 && p[1] === 'VERTEX') {
          const vb = collect();
          const val = (code: number) => {
            for (const [c, v] of vb) if (c === code) return parseFloat(v);
            return NaN;
          };
          vertices.push({ x: val(10), y: val(20), b: val(42) || 0, flags: val(70) || 0 });
        } else if (p[0] === 0 && p[1] === 'SEQEND') {
          collect();
          break;
        } else {
          pending = p;
          break;
        }
      }
    }
    if (type === 'INSERT' && get(66) === '1') {
      for (;;) {
        const p = next();
        if (!p) break;
        if (p[0] === 0 && p[1] === 'ATTRIB') {
          const ab = collect();
          if (!skip && isModel && raw.texts.length < MAX_TEXTS) {
            let t = '', x = NaN, y = NaN, h = NaN;
            for (const [c, v] of ab) {
              if (c === 1) t = v;
              else if (c === 10) x = parseFloat(v);
              else if (c === 20) y = parseFloat(v);
              else if (c === 40) h = parseFloat(v);
            }
            const clean = cleanDxfText(t);
            if (clean) raw.texts.push({ text: clean, x, y, h });
          }
        } else if (p[0] === 0 && p[1] === 'SEQEND') {
          collect();
          break;
        } else {
          pending = p;
          break;
        }
      }
    }
    if (paper) raw.paperSpaceSkipped += 1;
    if (skip) return;

    const acc = accOf(target, layer);
    const addClosed = (pts: Pt[], length: number, area: number) => {
      acc.closedCount += 1;
      acc.closedArea += area;
      acc.closedPerimeter += length;
      if (isModel && raw.closedShapes.length < MAX_SHAPES && pts.length >= 3 && area > 0) {
        const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (const q of pts) grow(box, q.x, q.y);
        raw.closedShapes.push({ layer, area, perimeter: length, poly: pts, ...box });
      }
    };

    switch (type) {
      case 'LINE': {
        const x1 = num(10), y1 = num(20), x2 = num(11), y2 = num(21);
        acc.length += Math.hypot(x2 - x1, y2 - y1);
        grow(target, x1, y1);
        grow(target, x2, y2);
        break;
      }
      case 'LWPOLYLINE': {
        const pts: Pt[] = [];
        const bulges: number[] = [];
        for (const [c, v] of body) {
          if (c === 10) {
            pts.push({ x: parseFloat(v), y: NaN });
            bulges.push(0);
          } else if (c === 20 && pts.length) pts[pts.length - 1].y = parseFloat(v);
          else if (c === 42 && bulges.length) bulges[bulges.length - 1] = parseFloat(v) || 0;
        }
        const good = pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
        if (!good || pts.length < 2) break;
        const closed = (num(70) & 1) === 1;
        const m = polyMetrics(pts, bulges, closed);
        if (closed && pts.length >= 3) addClosed(pts, m.length, m.area);
        else acc.length += m.length;
        for (const q of pts) grow(target, q.x, q.y);
        break;
      }
      case 'POLYLINE': {
        const flags = num(70);
        if (flags & (16 | 64)) break; // mallas 3D y policaras: no son líneas de plano
        const vs = vertices.filter((v) => Number.isFinite(v.x) && Number.isFinite(v.y) && !(v.flags & 128 && !(v.flags & 64)));
        if (vs.length < 2) break;
        const pts = vs.map((v) => ({ x: v.x, y: v.y }));
        const closed = (flags & 1) === 1;
        const m = polyMetrics(
          pts,
          vs.map((v) => v.b),
          closed,
        );
        if (closed && pts.length >= 3) addClosed(pts, m.length, m.area);
        else acc.length += m.length;
        for (const q of pts) grow(target, q.x, q.y);
        break;
      }
      case 'ARC': {
        const r = num(40), cx = num(10), cy = num(20), a0 = num(50);
        let sweep = num(51) - a0;
        while (sweep <= 0) sweep += 360;
        acc.length += (r * sweep * Math.PI) / 180;
        // Extremos del arco y los cuadrantes que cruza (no el círculo completo)
        const at = (deg: number) => grow(target, cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180));
        at(a0);
        at(a0 + sweep);
        for (let q = Math.ceil(a0 / 90) * 90; q < a0 + sweep; q += 90) at(q);
        break;
      }
      case 'CIRCLE': {
        const r = num(40);
        acc.circles += 1;
        grow(target, num(10) - r, num(20) - r);
        grow(target, num(10) + r, num(20) + r);
        break;
      }
      case 'ELLIPSE': {
        const a = Math.hypot(num(11), num(21));
        const b = a * num(40, 1);
        let sweep = num(42, 2 * Math.PI) - num(41, 0);
        while (sweep <= 0) sweep += 2 * Math.PI;
        const full = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
        if (Math.abs(sweep - 2 * Math.PI) < 1e-3) {
          addClosed([], full, Math.PI * a * b);
        } else acc.length += (full * sweep) / (2 * Math.PI);
        grow(target, num(10) - a, num(20) - a);
        grow(target, num(10) + a, num(20) + a);
        break;
      }
      case 'SPLINE': {
        const fit: Pt[] = [];
        const ctrl: Pt[] = [];
        for (let k = 0; k < body.length; k++) {
          const [c, v] = body[k];
          if (c === 11) fit.push({ x: parseFloat(v), y: NaN });
          else if (c === 21 && fit.length) fit[fit.length - 1].y = parseFloat(v);
          else if (c === 10) ctrl.push({ x: parseFloat(v), y: NaN });
          else if (c === 20 && ctrl.length) ctrl[ctrl.length - 1].y = parseFloat(v);
        }
        const pts = (fit.length >= 2 ? fit : ctrl).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
        const closed = (num(70) & 1) === 1;
        const m = polyMetrics(pts, [], closed);
        if (closed && pts.length >= 3) addClosed(pts, m.length, m.area);
        else acc.length += m.length;
        for (const q of pts) grow(target, q.x, q.y);
        break;
      }
      case 'INSERT': {
        const name = get(2) || '';
        if (!name) break;
        const cols = Math.max(1, Math.round(num(70, 1)));
        const rows = Math.max(1, Math.round(num(71, 1)));
        target.inserts.push({ name, layer, sx: num(41, 1) || 1, sy: num(42, 1) || 1, mult: cols * rows });
        grow(target, num(10), num(20));
        break;
      }
      case 'TEXT':
      case 'MTEXT': {
        if (!isModel || raw.texts.length >= MAX_TEXTS) break;
        let t = '';
        for (const [c, v] of body) if (c === 3 || c === 1) t += v;
        const clean = cleanDxfText(t);
        if (clean) raw.texts.push({ text: clean, x: num(10, NaN), y: num(20, NaN), h: num(40, NaN) });
        break;
      }
      case 'DIMENSION': {
        const value = num(42, NaN);
        if (isModel && Number.isFinite(value) && value > 0 && raw.dims.length < 2000) raw.dims.push(value);
        break;
      }
      case 'HATCH': {
        const area = hatchArea(body);
        if (area > 0) {
          const pattern = get(2) || 'SOLID';
          const key = `${layer}|${pattern}`;
          const h = target.hatches.get(key) || { layer, pattern, area: 0, count: 0 };
          h.area += area;
          h.count += 1;
          target.hatches.set(key, h);
          acc.hatchArea += area;
          acc.hatchCount += 1;
        }
        break;
      }
      case 'IMAGE':
        raw.images += 1;
        return;
      default:
        return;
    }
    acc.entities += 1;
    if (isModel) raw.entityCount += 1;
  };

  let section = '';
  let headerVar = '';
  let block: (Container & { flags: number }) | null = null;
  for (;;) {
    const p = next();
    if (!p) break;
    const [code, value] = p;
    if (code !== 0) {
      if (section === 'HEADER') {
        if (code === 9) headerVar = value;
        else if (headerVar === '$INSUNITS' && code === 70) raw.insUnits = parseInt(value, 10);
        else if (headerVar === '$ACADVER' && code === 1) raw.version = value;
      }
      continue;
    }
    if (value === 'SECTION') {
      const q = next();
      section = q && q[0] === 2 ? q[1].toUpperCase() : '';
      continue;
    }
    if (value === 'ENDSEC') {
      section = '';
      block = null;
      continue;
    }
    if (value === 'EOF') break;
    if (section === 'TABLES') {
      const body = collect();
      if (value === 'LAYER') {
        let name = '';
        let color = 0;
        let flags = 0;
        for (const [c, v] of body) {
          if (c === 2) name = v;
          else if (c === 62) color = parseInt(v, 10) || 0;
          else if (c === 70) flags = parseInt(v, 10) || 0;
        }
        if (name && (color < 0 || flags & 1)) hidden.add(name);
      } else if (value === 'BLOCK_RECORD') {
        let handle = '';
        let name = '';
        let inRepr = false;
        for (const [c, v] of body) {
          if (c === 5) handle = v;
          else if (c === 2) name = v;
          else if (c === 1001) inRepr = v === 'AcDbBlockRepr';
          else if (c === 1005 && inRepr && name) reprHandle.set(name, v);
        }
        if (handle && name) handleToName.set(handle.toUpperCase(), name);
      }
      continue;
    }
    if (section === 'BLOCKS') {
      if (value === 'BLOCK') {
        const body = collect();
        let name = '';
        let flags = 0;
        for (const [c, v] of body) {
          if (c === 2) name = v;
          else if (c === 70) flags = parseInt(v, 10) || 0;
        }
        block = { ...newContainer(), flags };
        if (name) raw.blocks.set(name, block);
        continue;
      }
      if (value === 'ENDBLK') {
        collect();
        block = null;
        continue;
      }
      if (block) handleEntity(value, block, false);
      else collect();
      continue;
    }
    if (section === 'ENTITIES') {
      handleEntity(value, raw.model, true);
      continue;
    }
    collect();
  }

  for (const [anon, h] of reprHandle) {
    const original = handleToName.get(h.toUpperCase());
    if (original && original !== anon) raw.blockAlias.set(anon, original);
  }
  raw.hiddenLayers = [...hidden];
  return raw;
}

// ---------------------------------------------------------------------------------------------
// Expansión de bloques y resumen

interface Expanded {
  layers: Map<string, LayerAcc>;
  hatches: Map<string, { layer: string; pattern: string; area: number; count: number }>;
  /** Conteo de bloques anidados (nombre original → piezas). */
  counts: Map<string, { count: number; layers: Set<string>; sizes: Array<[number, number]> }>;
}

function addScaled(into: LayerAcc, src: LayerAcc, ls: number, as: number, mult: number) {
  into.length += src.length * ls * mult;
  into.closedCount += src.closedCount * mult;
  into.closedArea += src.closedArea * as * mult;
  into.closedPerimeter += src.closedPerimeter * ls * mult;
  into.circles += src.circles * mult;
  into.hatchArea += src.hatchArea * as * mult;
  into.hatchCount += src.hatchCount * mult;
  into.entities += src.entities * mult;
}

function expand(raw: DxfRaw): Expanded {
  const memo = new Map<string, Expanded>();
  const visiting = new Set<string>();
  const resolve = (name: string) => raw.blockAlias.get(name) ?? name;

  const merge = (out: Expanded, c: Container, depth: number) => {
    for (const ins of c.inserts) {
      const def = raw.blocks.get(ins.name);
      const shown = resolve(ins.name);
      const entry = out.counts.get(shown) || { count: 0, layers: new Set<string>(), sizes: [] };
      entry.count += ins.mult;
      entry.layers.add(ins.layer);
      if (def && Number.isFinite(def.minX) && entry.sizes.length < 400) {
        entry.sizes.push([Math.abs((def.maxX - def.minX) * ins.sx), Math.abs((def.maxY - def.minY) * ins.sy)]);
      }
      out.counts.set(shown, entry);
      if (!def || def.flags & 4 || depth > 8 || visiting.has(ins.name)) continue;
      const sub = blockTotals(ins.name, depth + 1);
      const ls = Math.sqrt(Math.abs(ins.sx * ins.sy));
      const as = Math.abs(ins.sx * ins.sy);
      for (const [layer, acc] of sub.layers) {
        const target = layer === '0' ? ins.layer : layer;
        const into = out.layers.get(target) || newAcc();
        addScaled(into, acc, ls, as, ins.mult);
        out.layers.set(target, into);
      }
      for (const h of sub.hatches.values()) {
        const layer = h.layer === '0' ? ins.layer : h.layer;
        const key = `${layer}|${h.pattern}`;
        const into = out.hatches.get(key) || { layer, pattern: h.pattern, area: 0, count: 0 };
        into.area += h.area * as * ins.mult;
        into.count += h.count * ins.mult;
        out.hatches.set(key, into);
      }
      for (const [name, e] of sub.counts) {
        const into = out.counts.get(name) || { count: 0, layers: new Set<string>(), sizes: [] };
        into.count += e.count * ins.mult;
        for (const l of e.layers) into.layers.add(l === '0' ? ins.layer : l);
        for (const s of e.sizes.slice(0, 50)) {
          if (into.sizes.length < 400) into.sizes.push([s[0] * Math.abs(ins.sx), s[1] * Math.abs(ins.sy)]);
        }
        out.counts.set(name, into);
      }
    }
  };

  const blockTotals = (name: string, depth: number): Expanded => {
    const cached = memo.get(name);
    if (cached) return cached;
    const def = raw.blocks.get(name);
    const out: Expanded = { layers: new Map(), hatches: new Map(), counts: new Map() };
    if (!def) return out;
    visiting.add(name);
    for (const [layer, acc] of def.layers) {
      const into = newAcc();
      addScaled(into, acc, 1, 1, 1);
      out.layers.set(layer, into);
    }
    for (const [key, h] of def.hatches) out.hatches.set(key, { ...h });
    merge(out, def, depth);
    visiting.delete(name);
    memo.set(name, out);
    return out;
  };

  const out: Expanded = { layers: new Map(), hatches: new Map(), counts: new Map() };
  for (const [layer, acc] of raw.model.layers) {
    const into = newAcc();
    addScaled(into, acc, 1, 1, 1);
    out.layers.set(layer, into);
  }
  for (const [key, h] of raw.model.hatches) out.hatches.set(key, { ...h });
  merge(out, raw.model, 0);
  return out;
}

const INSUNITS: Record<number, LengthUnit> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };

function medianOf(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}

/** Unidades del dibujo: las del archivo si son creíbles; si no, las que mejor explican tamaño y textos. */
export function dxfUnit(raw: DxfRaw): { unit: LengthUnit; source: 'archivo' | 'estimada'; note?: string } {
  const m = raw.model;
  const extent = Number.isFinite(m.minX) ? Math.max(m.maxX - m.minX, m.maxY - m.minY) : 0;
  const textH = medianOf(raw.texts.map((t) => t.h));
  const score = (u: LengthUnit) => {
    const f = UNIT_TO_M[u];
    let s = extent > 0 ? -Math.abs(Math.log10((extent * f) / 12)) : 0;
    if (textH) s -= 1.5 * Math.abs(Math.log10((textH * f) / 0.15));
    return s;
  };
  const guess = (['m', 'cm', 'mm'] as LengthUnit[]).reduce((best, u) => (score(u) > score(best) ? u : best), 'm' as LengthUnit);
  const declared = raw.insUnits != null ? INSUNITS[raw.insUnits] : undefined;
  if (declared) {
    const size = extent * UNIT_TO_M[declared];
    const plausible = extent === 0 || (size >= 0.5 && size <= 3000);
    if (plausible && score(declared) >= score(guess) - 1.2) return { unit: declared, source: 'archivo' };
    return {
      unit: guess,
      source: 'estimada',
      note: `El archivo dice que está en ${UNIT_LABELS[declared]}, pero sus medidas parecen estar en ${UNIT_LABELS[guess]}.`,
    };
  }
  return { unit: guess, source: 'estimada' };
}

const NAME_STOP = /^(n\.?\s?p\.?\s?t|n\.?\s?p\.?\s?l|nivel|niv\.?|esc(ala)?\.?|cota|eje|corte|fachada|detalle|planta|norte|n\b|s\.?p\.?|b\.?a\.?p|v\.?\s?\d|p\.?\s?\d|area|área|sup\.?|superficie)\b/i;

function isRoomName(text: string): boolean {
  const t = text.trim();
  if (t.length < 3 || t.length > 40) return false;
  const letters = (t.match(/\p{L}/gu) || []).length;
  if (letters < 3 || letters < t.replace(/\s/g, '').length * 0.5) return false;
  if (NAME_STOP.test(t)) return false;
  return !/\d+([.,]\d+)?\s*(m2|m²|m\b|cm\b|mm\b)/i.test(t);
}

function inside(poly: Pt[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** Espacios: polilíneas cerradas que contienen un texto con nombre de local (el más pequeño que lo contiene). */
function detectSpaces(raw: DxfRaw, f: number): TakeoffSpace[] {
  const f2 = f * f;
  const shapes = raw.closedShapes
    .filter((s) => s.area * f2 >= 1 && s.area * f2 <= 5000)
    .sort((a, b) => a.area - b.area)
    .slice(0, 1500);
  const names = new Map<number, string[]>();
  const texts = raw.texts.filter((t) => Number.isFinite(t.x) && Number.isFinite(t.y) && isRoomName(t.text)).slice(0, 4000);
  for (const t of texts) {
    for (let i = 0; i < shapes.length; i++) {
      const s = shapes[i];
      if (t.x < s.minX || t.x > s.maxX || t.y < s.minY || t.y > s.maxY) continue;
      if (inside(s.poly, t.x, t.y)) {
        const list = names.get(i) || [];
        if (!list.includes(t.text) && list.length < 2) list.push(t.text);
        names.set(i, list);
        break; // el más pequeño que lo contiene
      }
    }
  }
  const spaces: TakeoffSpace[] = [];
  for (const [i, list] of names) {
    const s = shapes[i];
    spaces.push({ name: list.join(' / '), areaM2: round(s.area * f2, 2), perimeterM: round(s.perimeter * f, 2), heightM: null });
  }
  return spaces.sort((a, b) => (b.areaM2 || 0) - (a.areaM2 || 0)).slice(0, 100);
}

const WALL_LAYER = /muro|wall|tabique|mamp|\bmur\b|a-wall|m-muro|block/i;
const AREA_LAYER = /area|área|piso|floor|losa|zona|room|local|espacio|superficie|\bsup\b/i;
const ANNOTATION_BLOCK = /norte|north|nivel|level|corte|section|\beje|axis|cota|simbolo|símbolo|symbol|logo|marco|title|cuadro|membrete|escala|flecha|arrow|\btag\b|etiqueta|rotulo|rótulo|referencia|ref\b|npt/i;

export function summarizeDxf(
  raw: DxfRaw,
  opts: { filename: string; unit: LengthUnit; unitSource: 'archivo' | 'estimada' | 'elegida'; unitNote?: string },
): LocalReading {
  const f = UNIT_TO_M[opts.unit];
  const f2 = f * f;
  const ex = expand(raw);
  const m = raw.model;
  const width = Number.isFinite(m.minX) ? (m.maxX - m.minX) * f : 0;
  const height = Number.isFinite(m.minY) ? (m.maxY - m.minY) * f : 0;
  const warnings: string[] = [];
  if (opts.unitNote) warnings.push(opts.unitNote);
  if (opts.unitSource === 'estimada') {
    const alt = otherUnit([width / f, height / f], opts.unit);
    warnings.push(
      `Unidades estimadas (${UNIT_LABELS[opts.unit]}): el dibujo mide ${fmt(width)} × ${fmt(height)} m.${
        alt ? ` Si está en ${UNIT_LABELS[alt.unit]}, mediría ${fmt(alt.size[0])} × ${fmt(alt.size[1])} m.` : ''
      } Cámbialas arriba si no coincide.`,
    );
  }
  if (raw.hiddenLayers.length) warnings.push(`No se ${raw.hiddenLayers.length === 1 ? 'midió' : 'midieron'} ${plural(raw.hiddenLayers.length, 'capa apagada o congelada', 'capas apagadas o congeladas')}.`);
  if (raw.images) warnings.push(`El DXF trae ${plural(raw.images, 'imagen insertada', 'imágenes insertadas')}: lo que esté dentro no se mide.`);
  if (raw.paperSpaceSkipped) warnings.push('Se ignoraron los elementos del espacio papel (marcos y textos de impresión).');

  const layers = [...ex.layers.entries()]
    .map(([name, a]) => ({ name, ...a }))
    .filter((l) => l.entities > 0 || l.hatchArea > 0)
    .sort((a, b) => b.length + b.closedPerimeter - (a.length + a.closedPerimeter));

  const blocks = [...ex.counts.entries()]
    .map(([name, e]) => {
      const sizes = e.sizes.map(([a, b]) => (a >= b ? [a, b] : [b, a]));
      const typical = sizes.length ? [medianOf(sizes.map((s) => s[0])) || 0, medianOf(sizes.map((s) => s[1])) || 0] : [0, 0];
      return { name, count: e.count, layers: [...e.layers], size: [typical[0] * f, typical[1] * f] };
    })
    .sort((a, b) => b.count - a.count);
  const anonymous = blocks.filter((b) => b.name.startsWith('*'));
  const named = blocks.filter((b) => !b.name.startsWith('*'));

  const hatches = [...ex.hatches.values()].map((h) => ({ ...h, area: h.area * f2 })).sort((a, b) => b.area - a.area);
  const spaces = detectSpaces(raw, f);
  const totalArea = spaces.reduce((acc, s) => acc + (s.areaM2 || 0), 0);

  const items: TakeoffItem[] = [];
  for (const l of layers) {
    if (!WALL_LAYER.test(l.name)) continue;
    const len = ((l.length + l.closedPerimeter) * f) / 2;
    if (len < 0.5) continue;
    items.push({
      concept: `Muros (capa ${l.name})`,
      section: 'Muros',
      uom: 'ml',
      quantity: round(len, 2),
      basis: `Suma de líneas de la capa ${l.name} (${fmt((l.length + l.closedPerimeter) * f)} m) ÷ 2, porque los muros se dibujan con doble línea. Multiplica por la altura para m².`,
      confidence: 'baja',
      selected: true,
    });
  }
  for (const l of layers) {
    if (!AREA_LAYER.test(l.name) || l.closedArea * f2 < 0.5) continue;
    items.push({
      concept: `Áreas cerradas (capa ${l.name})`,
      section: guessSection(l.name, 'Pisos'),
      uom: 'm2',
      quantity: round(l.closedArea * f2, 2),
      basis: `${plural(l.closedCount, 'polilínea cerrada', 'polilíneas cerradas')} en la capa ${l.name}; perímetro total ${fmt(l.closedPerimeter * f)} m.`,
      confidence: 'media',
      selected: true,
    });
  }
  for (const h of hatches) {
    if (h.area < 0.05) continue;
    const section = guessSection(`${h.layer} ${h.pattern}`, 'Superficies');
    items.push({
      concept: `Área sombreada: ${h.layer}${h.pattern && h.pattern !== 'SOLID' ? ` (${h.pattern})` : ''}`,
      section,
      uom: 'm2',
      quantity: round(h.area, 2),
      basis: `${plural(h.count, 'sombreado')} en la capa ${h.layer}; suma de ${h.count === 1 ? 'el área de su contorno' : 'las áreas de sus contornos'}.`,
      confidence: 'media',
      selected: section !== 'Superficies',
    });
  }
  for (const b of named) {
    if (ANNOTATION_BLOCK.test(b.name) || b.count < 1) continue;
    const section = guessSection(`${b.name} ${b.layers.join(' ')}`, 'Elementos del plano');
    const size = b.size[0] > 0 ? `; medida típica ${fmt(b.size[0])} × ${fmt(b.size[1])} m` : '';
    items.push({
      concept: b.name.replace(/[_]+/g, ' ').trim(),
      section,
      uom: 'pza',
      quantity: b.count,
      basis: `${plural(b.count, 'inserción', 'inserciones')} del bloque «${b.name}» (capa ${b.layers.slice(0, 3).join(', ')})${size}.`,
      confidence: 'alta',
      selected: section !== 'Elementos del plano',
    });
  }

  const textCounts = new Map<string, number>();
  for (const t of raw.texts) textCounts.set(t.text, (textCounts.get(t.text) || 0) + 1);
  const topTexts = [...textCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 150);

  const tables: TakeoffTable[] = [
    {
      title: `Capas medidas (${layers.length})`,
      columns: ['Capa', 'Líneas (m)', 'Áreas cerradas (m²)', 'Sombreados (m²)', 'Elementos'],
      rows: layers.slice(0, 80).map((l) => [
        l.name,
        fmt(l.length * f),
        l.closedCount ? `${fmt(l.closedArea * f2)} (${l.closedCount})` : '—',
        l.hatchCount ? fmt(l.hatchArea * f2) : '—',
        String(Math.round(l.entities)),
      ]),
    },
  ];
  if (named.length) {
    tables.push({
      title: `Bloques (${named.length})`,
      columns: ['Bloque', 'Piezas', 'Medida típica (m)', 'Capas'],
      rows: named.slice(0, 80).map((b) => [
        b.name,
        String(b.count),
        b.size[0] > 0 ? `${fmt(b.size[0])} × ${fmt(b.size[1])}` : '—',
        b.layers.slice(0, 3).join(', '),
      ]),
    });
  }

  const facts = [
    { label: 'Unidades', value: `${UNIT_LABELS[opts.unit]} (${opts.unitSource === 'archivo' ? 'del archivo' : opts.unitSource === 'elegida' ? 'elegidas' : 'estimadas'})` },
    { label: 'Tamaño del dibujo', value: `${fmt(width)} × ${fmt(height)} m` },
    { label: 'Capas con elementos', value: String(layers.length) },
    { label: 'Bloques insertados', value: String(named.reduce((a, b) => a + b.count, 0) + anonymous.reduce((a, b) => a + b.count, 0)) },
    { label: 'Textos y cotas', value: `${plural(raw.texts.length, 'texto')} · ${plural(raw.dims.length, 'cota')}` },
  ];
  if (spaces.length) facts.push({ label: 'Espacios con nombre', value: `${spaces.length} (${fmt(totalArea)} m²)` });

  const modelSummary = {
    format: 'DXF',
    version: raw.version,
    units: `metros (convertido desde ${UNIT_LABELS[opts.unit]}, ${opts.unitSource})`,
    drawingSizeM: [round(width, 2), round(height, 2)],
    layers: layers.slice(0, 60).map((l) => ({
      layer: l.name,
      openLinesM: round(l.length * f, 2),
      closedShapes: l.closedCount,
      closedAreaM2: round(l.closedArea * f2, 2),
      closedPerimeterM: round(l.closedPerimeter * f, 2),
      circles: l.circles,
      hatchAreaM2: round(l.hatchArea * f2, 2),
    })),
    blocks: named.slice(0, 80).map((b) => ({ block: b.name, count: b.count, layers: b.layers.slice(0, 3), typicalSizeM: b.size.map((x) => round(x, 2)) })),
    anonymousBlockInserts: anonymous.reduce((a, b) => a + b.count, 0),
    hatches: hatches.slice(0, 40).map((h) => ({ layer: h.layer, pattern: h.pattern, count: h.count, areaM2: round(h.area, 2) })),
    spaces,
    texts: topTexts.map(([text, count]) => (count > 1 ? `${text} (×${count})` : text)),
    dimensionValuesM: [...new Set(raw.dims.map((d) => round(d * f, 3)))].slice(0, 80),
  };

  const summary = [
    `Dibujo DXF de ${fmt(width)} × ${fmt(height)} m con ${plural(layers.length, 'capa')}`,
    named.length ? `${plural(named.length, 'tipo')} de bloque` : '',
    spaces.length ? `${plural(spaces.length, 'espacio')} con nombre (${fmt(totalArea)} m²)` : '',
  ]
    .filter(Boolean)
    .join(', ');

  return {
    kind: 'dxf',
    format: 'DXF',
    filename: opts.filename,
    documentType: 'dibujo_cad',
    unit: opts.unit,
    unitSource: opts.unitSource,
    summary: `${summary}.`,
    facts,
    tables,
    spaces,
    totalAreaM2: totalArea > 0 ? round(totalArea, 2) : null,
    items: markDuplicates(items.slice(0, 150)),
    warnings,
    modelSummary,
  };
}
