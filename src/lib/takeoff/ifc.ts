/**
 * Lectura de modelos BIM en formato IFC (Revit, ArchiCAD, SketchUp, etc.) en el navegador con web-ifc.
 * Usa las cantidades base del archivo cuando vienen (Qto_*) y si no, mide la geometría.
 */
import type { LocalReading, TakeoffItem, TakeoffSpace, TakeoffTable } from '../../types/takeoff';
import { addMesh, dimsOf, fmt, heightOf, markDuplicates, median, newStats, planDims, plural, round, wallFaceArea, type Stats } from './geometry';

type Kind = 'wall' | 'slab' | 'roof' | 'covering' | 'opening' | 'volume' | 'linear' | 'plate' | 'count';

const CLASSES: Record<string, { label: string; section: string; kind: Kind }> = {
  IFCWALL: { label: 'Muro', section: 'Muros', kind: 'wall' },
  IFCWALLSTANDARDCASE: { label: 'Muro', section: 'Muros', kind: 'wall' },
  IFCWALLELEMENTEDCASE: { label: 'Muro', section: 'Muros', kind: 'wall' },
  IFCCURTAINWALL: { label: 'Muro cortina', section: 'Ventanas y cancelería', kind: 'wall' },
  IFCSLAB: { label: 'Losa', section: 'Losas y estructura', kind: 'slab' },
  IFCSLABSTANDARDCASE: { label: 'Losa', section: 'Losas y estructura', kind: 'slab' },
  IFCROOF: { label: 'Cubierta', section: 'Cubiertas', kind: 'roof' },
  IFCCOVERING: { label: 'Recubrimiento', section: 'Acabados', kind: 'covering' },
  IFCDOOR: { label: 'Puerta', section: 'Puertas', kind: 'opening' },
  IFCDOORSTANDARDCASE: { label: 'Puerta', section: 'Puertas', kind: 'opening' },
  IFCWINDOW: { label: 'Ventana', section: 'Ventanas y cancelería', kind: 'opening' },
  IFCWINDOWSTANDARDCASE: { label: 'Ventana', section: 'Ventanas y cancelería', kind: 'opening' },
  IFCCOLUMN: { label: 'Columna', section: 'Losas y estructura', kind: 'volume' },
  IFCBEAM: { label: 'Viga', section: 'Losas y estructura', kind: 'volume' },
  IFCFOOTING: { label: 'Cimentación', section: 'Losas y estructura', kind: 'volume' },
  IFCPILE: { label: 'Pilote', section: 'Losas y estructura', kind: 'volume' },
  IFCMEMBER: { label: 'Elemento estructural', section: 'Losas y estructura', kind: 'linear' },
  IFCPLATE: { label: 'Placa', section: 'Acabados', kind: 'plate' },
  IFCSTAIR: { label: 'Escalera', section: 'Escaleras y barandales', kind: 'count' },
  IFCSTAIRFLIGHT: { label: 'Tramo de escalera', section: 'Escaleras y barandales', kind: 'count' },
  IFCRAMP: { label: 'Rampa', section: 'Escaleras y barandales', kind: 'count' },
  IFCRAMPFLIGHT: { label: 'Tramo de rampa', section: 'Escaleras y barandales', kind: 'count' },
  IFCRAILING: { label: 'Barandal', section: 'Escaleras y barandales', kind: 'linear' },
  IFCFURNISHINGELEMENT: { label: 'Mueble', section: 'Mobiliario', kind: 'count' },
  IFCFURNITURE: { label: 'Mueble', section: 'Mobiliario', kind: 'count' },
  IFCSYSTEMFURNITUREELEMENT: { label: 'Mueble', section: 'Mobiliario', kind: 'count' },
  IFCSANITARYTERMINAL: { label: 'Mueble sanitario', section: 'Muebles de baño e hidráulica', kind: 'count' },
  IFCFLOWTERMINAL: { label: 'Salida o mueble de instalación', section: 'Instalaciones', kind: 'count' },
  IFCWASTETERMINAL: { label: 'Coladera', section: 'Muebles de baño e hidráulica', kind: 'count' },
  IFCLIGHTFIXTURE: { label: 'Luminaria', section: 'Instalación eléctrica e iluminación', kind: 'count' },
  IFCLAMP: { label: 'Lámpara', section: 'Instalación eléctrica e iluminación', kind: 'count' },
  IFCOUTLET: { label: 'Contacto', section: 'Instalación eléctrica e iluminación', kind: 'count' },
  IFCSWITCHINGDEVICE: { label: 'Apagador', section: 'Instalación eléctrica e iluminación', kind: 'count' },
  IFCELECTRICAPPLIANCE: { label: 'Equipo eléctrico', section: 'Instalación eléctrica e iluminación', kind: 'count' },
  IFCPIPESEGMENT: { label: 'Tubería', section: 'Instalaciones', kind: 'linear' },
  IFCDUCTSEGMENT: { label: 'Ducto', section: 'Instalaciones', kind: 'linear' },
  IFCCABLESEGMENT: { label: 'Cable', section: 'Instalación eléctrica e iluminación', kind: 'linear' },
  IFCCABLECARRIERSEGMENT: { label: 'Charola o canalización', section: 'Instalación eléctrica e iluminación', kind: 'linear' },
  IFCFLOWSEGMENT: { label: 'Tubería o ducto', section: 'Instalaciones', kind: 'linear' },
  IFCBUILDINGELEMENTPROXY: { label: 'Elemento', section: 'Elementos del modelo', kind: 'count' },
};

const SKIP = new Set(['IFCSPACE', 'IFCOPENINGELEMENT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCANNOTATION', 'IFCGRID', 'IFCVIRTUALELEMENT']);

interface Element {
  id: number;
  cls: string;
  name: string;
  typeName: string;
  predefined: string;
  stats: Stats;
  qto: Record<string, number>;
  width?: number;
  height?: number;
  longName?: string;
}

export interface IfcMeasure {
  schema: string;
  project: string;
  elements: Element[];
  spaces: Element[];
  hasQuantities: boolean;
  lengthUnit: string;
}

/** Decodifica los textos STEP: \X2\00F3\X0\ → ó, \X\F3 → ó, \S\s → ó. */
export function decodeIfc(text: string): string {
  return text
    .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex: string) => {
      let out = '';
      for (let i = 0; i + 3 < hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      return out;
    })
    .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\S\\(.)/g, (_, ch: string) => String.fromCharCode(ch.charCodeAt(0) + 128))
    .trim();
}

const val = (attr: unknown): unknown => (attr && typeof attr === 'object' && 'value' in (attr as object) ? (attr as { value: unknown }).value : attr);
const str = (attr: unknown): string => {
  const v = val(attr);
  return typeof v === 'string' ? decodeIfc(v) : '';
};
const numv = (attr: unknown): number => {
  const v = Number(val(attr));
  return Number.isFinite(v) ? v : NaN;
};
const refs = (attr: unknown): number[] => (Array.isArray(attr) ? attr.map((r) => Number(val(r))).filter((n) => Number.isFinite(n)) : []);

const PREFIX: Record<string, number> = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 100, DECA: 10, DECI: 0.1, CENTI: 0.01, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9 };
const IMPERIAL: Record<string, number> = { FOOT: 0.3048, INCH: 0.0254, YARD: 0.9144, MILE: 1609.344, 'SQUARE FOOT': 0.09290304, 'SQUARE INCH': 0.00064516, 'CUBIC FOOT': 0.028316846592, 'CUBIC INCH': 0.000016387064 };

export async function readIfc(buffer: ArrayBuffer, onProgress?: (message: string) => void): Promise<IfcMeasure> {
  const WebIFC = await import('web-ifc');
  const wasmUrl = (await import('web-ifc/web-ifc.wasm?url')).default;
  const api = new WebIFC.IfcAPI();
  await api.Init((path: string) => (path.endsWith('.wasm') ? wasmUrl : path), true);
  const modelID = api.OpenModel(new Uint8Array(buffer), { COORDINATE_TO_ORIGIN: true });
  if (modelID < 0) throw new Error('No se pudo abrir el IFC. Revisa que sea un archivo .ifc completo (no .ifczip).');
  try {
    const line = (id: number): Record<string, unknown> | null => {
      try {
        return api.GetLine(modelID, id) as Record<string, unknown>;
      } catch {
        return null;
      }
    };
    const typeName = (id: number) => api.GetNameFromTypeCode(api.GetLineType(modelID, id)).toUpperCase();
    const ids = (type: number): number[] => {
      const v = api.GetLineIDsWithType(modelID, type);
      const out: number[] = [];
      for (let i = 0; i < v.size(); i++) out.push(v.get(i));
      return out;
    };

    // Unidades del proyecto (las cantidades base vienen en ellas; la geometría ya sale en metros).
    const factors = { LENGTHUNIT: 1, AREAUNIT: 1, VOLUMEUNIT: 1 } as Record<string, number>;
    let lengthUnit = 'METRE';
    const unitFactor = (id: number, depth = 0): { type: string; factor: number; name: string } | null => {
      const u = line(id);
      if (!u || depth > 3) return null;
      const t = typeName(id);
      const unitType = String(val(u.UnitType) || '');
      const name = String(val(u.Name) || '').toUpperCase();
      if (t === 'IFCSIUNIT') {
        const p = PREFIX[String(val(u.Prefix) || '')] ?? 1;
        const pow = unitType === 'AREAUNIT' ? 2 : unitType === 'VOLUMEUNIT' ? 3 : 1;
        return { type: unitType, factor: p ** pow, name: `${String(val(u.Prefix) || '')}${name}` };
      }
      if (t === 'IFCCONVERSIONBASEDUNIT') {
        if (IMPERIAL[name]) return { type: unitType, factor: IMPERIAL[name], name };
        const m = line(Number(val(u.ConversionFactor)));
        if (m) {
          const base = unitFactor(Number(val(m.UnitComponent)), depth + 1);
          const value = numv(m.ValueComponent);
          if (base && Number.isFinite(value)) return { type: unitType, factor: value * base.factor, name };
        }
      }
      return null;
    };
    for (const ua of ids(WebIFC.IFCUNITASSIGNMENT).slice(0, 1)) {
      const units = line(ua);
      for (const uid of refs(units?.Units)) {
        const u = unitFactor(uid);
        if (u && u.type in factors) {
          factors[u.type] = u.factor;
          if (u.type === 'LENGTHUNIT') lengthUnit = u.name;
        }
      }
    }

    onProgress?.('Midiendo la geometría del modelo…');
    const stats = new Map<number, Stats>();
    api.StreamAllMeshes(modelID, (mesh) => {
      const s = stats.get(mesh.expressID) || newStats();
      const geoms = mesh.geometries;
      for (let i = 0; i < geoms.size(); i++) {
        const pg = geoms.get(i);
        if (pg.geomType != null && pg.geomType !== 0) continue;
        const g = api.GetGeometry(modelID, pg.geometryExpressID);
        try {
          const verts = api.GetVertexArray(g.GetVertexData(), g.GetVertexDataSize());
          const index = api.GetIndexArray(g.GetIndexData(), g.GetIndexDataSize());
          addMesh(s, { positions: verts, stride: 6, vertexCount: Math.floor(verts.length / 6), index, matrix: pg.flatTransformation }, 1, true);
        } finally {
          g.delete();
        }
      }
      stats.set(mesh.expressID, s);
    });

    onProgress?.('Leyendo tipos y cantidades…');
    const typeOf = new Map<number, string>();
    for (const rid of ids(WebIFC.IFCRELDEFINESBYTYPE)) {
      const rel = line(rid);
      if (!rel) continue;
      const t = line(Number(val(rel.RelatingType)));
      const name = t ? str(t.Name) : '';
      if (!name) continue;
      for (const o of refs(rel.RelatedObjects)) typeOf.set(o, name);
    }

    const qtoOf = new Map<number, Record<string, number>>();
    const qtoCache = new Map<number, Record<string, number> | null>();
    const readQto = (defId: number): Record<string, number> | null => {
      if (qtoCache.has(defId)) return qtoCache.get(defId) ?? null;
      let out: Record<string, number> | null = null;
      if (typeName(defId) === 'IFCELEMENTQUANTITY') {
        const def = line(defId);
        out = {};
        for (const qid of refs(def?.Quantities)) {
          const q = line(qid);
          if (!q) continue;
          const name = str(q.Name);
          const t = typeName(qid);
          let v = NaN;
          if (t === 'IFCQUANTITYLENGTH') v = numv(q.LengthValue) * factors.LENGTHUNIT;
          else if (t === 'IFCQUANTITYAREA') v = numv(q.AreaValue) * factors.AREAUNIT;
          else if (t === 'IFCQUANTITYVOLUME') v = numv(q.VolumeValue) * factors.VOLUMEUNIT;
          else if (t === 'IFCQUANTITYCOUNT') v = numv(q.CountValue);
          if (name && Number.isFinite(v) && !(name in out)) out[name] = v;
        }
      }
      qtoCache.set(defId, out);
      return out;
    };
    for (const rid of ids(WebIFC.IFCRELDEFINESBYPROPERTIES)) {
      const rel = line(rid);
      if (!rel) continue;
      const defIds = Array.isArray(rel.RelatingPropertyDefinition) ? refs(rel.RelatingPropertyDefinition) : [Number(val(rel.RelatingPropertyDefinition))];
      for (const defId of defIds) {
        if (!Number.isFinite(defId)) continue;
        const q = readQto(defId);
        if (!q) continue;
        for (const o of refs(rel.RelatedObjects)) qtoOf.set(o, { ...q, ...(qtoOf.get(o) || {}) });
      }
    }

    const elements: Element[] = [];
    const spaces: Element[] = [];
    const seen = new Set<number>();
    const addElement = (id: number) => {
      if (seen.has(id)) return;
      seen.add(id);
      const cls = typeName(id);
      if (SKIP.has(cls) && cls !== 'IFCSPACE') return;
      const l = line(id);
      if (!l) return;
      const el: Element = {
        id,
        cls,
        name: str(l.Name),
        typeName: typeOf.get(id) || str(l.ObjectType) || '',
        predefined: String(val(l.PredefinedType) || ''),
        stats: stats.get(id) || newStats(),
        qto: qtoOf.get(id) || {},
      };
      const w = numv(l.OverallWidth);
      const h = numv(l.OverallHeight);
      if (Number.isFinite(w)) el.width = w * factors.LENGTHUNIT;
      if (Number.isFinite(h)) el.height = h * factors.LENGTHUNIT;
      if (cls === 'IFCSPACE') {
        el.longName = str(l.LongName);
        spaces.push(el);
      } else elements.push(el);
    };
    for (const id of stats.keys()) addElement(id);
    for (const id of qtoOf.keys()) addElement(id);
    for (const id of ids(WebIFC.IFCSPACE)) addElement(id);

    const project = ids(WebIFC.IFCPROJECT)[0];
    const pl = project != null ? line(project) : null;
    return {
      schema: api.GetModelSchema(modelID) || 'IFC',
      project: pl ? str(pl.LongName) || str(pl.Name) : '',
      elements,
      spaces,
      hasQuantities: qtoOf.size > 0,
      lengthUnit,
    };
  } finally {
    api.CloseModel(modelID);
  }
}

const pick = (q: Record<string, number>, names: string[]): number | null => {
  for (const n of names) if (Number.isFinite(q[n]) && q[n] > 0) return q[n];
  return null;
};

/** Nombre del tipo sin el identificador que agrega Revit (Muro básico:Genérico 15 cm:123456). */
function typeLabel(el: Element): string {
  const raw = (el.typeName || el.name || '').replace(/:\d+$/, '').replace(/\s*\[\d+\]$/, '').trim();
  return raw.replace(/:/g, ' · ');
}

export function summarizeIfc(measure: IfcMeasure, opts: { filename: string }): LocalReading {
  const warnings: string[] = [];
  if (!measure.hasQuantities) {
    warnings.push('El IFC no trae cantidades base: las medidas salen de la geometría. En Revit marca «Exportar cantidades base» para cifras exactas.');
  }

  // Espacios
  const spaces: TakeoffSpace[] = measure.spaces
    .map((s) => {
      const area = pick(s.qto, ['NetFloorArea', 'GrossFloorArea', 'NetArea', 'GrossArea']) ?? (s.stats.upArea > 0 ? s.stats.upArea : null);
      const perimeter = pick(s.qto, ['NetPerimeter', 'GrossPerimeter']);
      const height = pick(s.qto, ['Height', 'FinishCeilingHeight', 'NetHeight', 'GrossHeight']) ?? (heightOf(s.stats) || null);
      const name = [s.name, s.longName].filter(Boolean).join(' ').trim() || 'Espacio';
      return { name, areaM2: area != null ? round(area, 2) : null, perimeterM: perimeter != null ? round(perimeter, 2) : null, heightM: height != null ? round(height, 2) : null };
    })
    .sort((a, b) => (b.areaM2 || 0) - (a.areaM2 || 0))
    .slice(0, 100);
  const spacesArea = spaces.reduce((a, s) => a + (s.areaM2 || 0), 0);

  // Agrupar por clase + tipo
  interface Bucket {
    cls: string;
    info: { label: string; section: string; kind: Kind };
    type: string;
    predefined: string;
    els: Element[];
  }
  const buckets = new Map<string, Bucket>();
  for (const el of measure.elements) {
    const info = CLASSES[el.cls] || { label: el.cls.replace(/^IFC/, '').toLowerCase(), section: 'Elementos del modelo', kind: 'count' as Kind };
    if (!el.stats.triangles && !Object.keys(el.qto).length) continue;
    const predefined = ['slab', 'covering'].includes(info.kind) ? el.predefined : '';
    const type = typeLabel(el);
    const key = `${el.cls.replace('STANDARDCASE', '').replace('ELEMENTEDCASE', '')}|${predefined}|${type}`;
    const b = buckets.get(key) || { cls: el.cls, info, type, predefined, els: [] };
    b.els.push(el);
    buckets.set(key, b);
  }

  const items: TakeoffItem[] = [];
  const classCounts = new Map<string, number>();
  const itemOf = new Map<Bucket, TakeoffItem>();
  let floorSlabArea = 0;
  for (const b of [...buckets.values()].sort((x, y) => x.info.section.localeCompare(y.info.section) || y.els.length - x.els.length)) {
    const { info, els } = b;
    classCounts.set(info.label, (classCounts.get(info.label) || 0) + els.length);
    const n = els.length;
    const fromQ = (names: string[], geo: (el: Element) => number) => {
      let usedQ = 0;
      const total = els.reduce((acc, el) => {
        const q = pick(el.qto, names);
        if (q != null) usedQ += 1;
        return acc + (q ?? geo(el));
      }, 0);
      return { total, exact: usedQ === n };
    };
    const typical = (fn: (el: Element) => number) => median(els.map(fn));
    const name = b.type ? `${info.label}: ${b.type}` : info.label;
    const src = (exact: boolean) => (exact ? 'cantidades del modelo' : 'medido de la geometría');
    let item: TakeoffItem | null = null;

    switch (info.kind) {
      case 'wall': {
        const area = fromQ(['NetSideArea', 'GrossSideArea', 'NetArea'], (el) => wallFaceArea(el.stats));
        const length = fromQ(['Length'], (el) => planDims(el.stats)[0]);
        const h = typical((el) => pick(el.qto, ['Height']) ?? heightOf(el.stats));
        const t = typical((el) => pick(el.qto, ['Width', 'Thickness']) ?? planDims(el.stats)[1]);
        item = {
          concept: name,
          section: info.section,
          uom: 'm2',
          quantity: round(area.total, 2),
          basis: `${plural(n, 'muro')}, longitud total ${fmt(length.total)} m, altura típica ${fmt(h)} m, espesor ${fmt(t * 100, 1)} cm; área de una cara sin vanos (${src(area.exact)}).`,
          confidence: area.exact ? 'alta' : 'media',
        };
        break;
      }
      case 'slab':
      case 'roof': {
        const area = fromQ(['NetArea', 'GrossArea', 'NetSurfaceArea'], (el) => el.stats.upArea);
        const t = typical((el) => pick(el.qto, ['Depth', 'Width', 'Thickness']) ?? heightOf(el.stats));
        const roof = info.kind === 'roof' || b.predefined === 'ROOF';
        if (!roof && ['FLOOR', 'BASESLAB', ''].includes(b.predefined)) floorSlabArea += area.total;
        const label = roof ? 'Losa de azotea' : b.predefined === 'BASESLAB' ? 'Firme o losa de cimentación' : b.predefined === 'LANDING' ? 'Descanso' : info.label;
        item = {
          concept: b.type ? `${label}: ${b.type}` : label,
          section: roof ? 'Cubiertas' : info.section,
          uom: 'm2',
          quantity: round(area.total, 2),
          basis: `${plural(n, 'pieza')}, espesor típico ${fmt(t * 100, 1)} cm (${src(area.exact)}).`,
          confidence: area.exact ? 'alta' : 'media',
        };
        break;
      }
      case 'covering': {
        const floor = b.predefined === 'FLOORING';
        const ceiling = b.predefined === 'CEILING';
        const area = fromQ(['NetArea', 'GrossArea'], (el) => (floor ? el.stats.upArea : ceiling ? el.stats.downArea : Math.max(el.stats.sideArea / 2, el.stats.upArea)));
        const label = floor ? 'Piso' : ceiling ? 'Plafón' : b.predefined === 'CLADDING' ? 'Recubrimiento de muro' : info.label;
        item = {
          concept: b.type ? `${label}: ${b.type}` : label,
          section: floor ? 'Pisos' : ceiling ? 'Plafones' : 'Acabados',
          uom: 'm2',
          quantity: round(area.total, 2),
          basis: `${plural(n, 'pieza')} (${src(area.exact)}).`,
          confidence: area.exact ? 'alta' : 'media',
        };
        break;
      }
      case 'opening': {
        const w = typical((el) => el.width ?? planDims(el.stats)[0]);
        const h = typical((el) => el.height ?? heightOf(el.stats));
        item = {
          concept: name,
          section: info.section,
          uom: 'pza',
          quantity: n,
          basis: `${plural(n, 'pieza')} de ${fmt(w)} × ${fmt(h)} m (ancho × alto).`,
          confidence: 'alta',
        };
        break;
      }
      case 'volume': {
        const vol = fromQ(['NetVolume', 'GrossVolume'], (el) => el.stats.volume);
        const d = dimsOf(els[0].stats);
        item =
          vol.total > 0.001
            ? {
                concept: name,
                section: info.section,
                uom: 'm3',
                quantity: round(vol.total, 3),
                basis: `${plural(n, 'pieza')}; volumen ${src(vol.exact)}.`,
                confidence: vol.exact ? 'alta' : 'media',
              }
            : {
                concept: name,
                section: info.section,
                uom: 'pza',
                quantity: n,
                basis: `${plural(n, 'pieza')} de ${fmt(d[0])} × ${fmt(d[1])} × ${fmt(d[2])} m.`,
                confidence: 'alta',
              };
        break;
      }
      case 'linear': {
        const length = fromQ(['Length'], (el) => Math.max(planDims(el.stats)[0], heightOf(el.stats)));
        item = {
          concept: name,
          section: info.section,
          uom: 'ml',
          quantity: round(length.total, 2),
          basis: `${plural(n, 'pieza')}; longitud ${src(length.exact)}.`,
          confidence: length.exact ? 'alta' : 'media',
        };
        break;
      }
      case 'plate': {
        const area = fromQ(['NetArea', 'GrossArea'], (el) => {
          const [a, bb] = dimsOf(el.stats).slice().sort((x, y) => y - x);
          return a * bb;
        });
        item = { concept: name, section: info.section, uom: 'm2', quantity: round(area.total, 2), basis: `${plural(n, 'placa')} (${src(area.exact)}).`, confidence: area.exact ? 'alta' : 'media' };
        break;
      }
      default: {
        const d = dimsOf(els[0].stats);
        item = {
          concept: name,
          section: info.section,
          uom: 'pza',
          quantity: n,
          basis: `${plural(n, 'pieza')}${d[0] > 0 ? `; medida típica ${fmt(d[0])} × ${fmt(d[1])} × ${fmt(d[2])} m` : ''}.`,
          confidence: 'alta',
        };
      }
    }
    if (item && item.quantity > 0) {
      itemOf.set(b, item);
      items.push({ ...item, selected: info.section !== 'Elementos del modelo' || n <= 50 });
    }
  }

  const totalArea = spacesArea > 0 ? spacesArea : floorSlabArea;
  const tables: TakeoffTable[] = [
    {
      title: `Elementos por tipo (${buckets.size})`,
      columns: ['Clase', 'Tipo', 'Piezas'],
      rows: [...buckets.values()]
        .sort((a, b) => b.els.length - a.els.length)
        .slice(0, 150)
        .map((b) => [b.info.label, b.type || '—', String(b.els.length)]),
    },
  ];

  const facts = [
    { label: 'Formato', value: `${measure.schema}${measure.project ? ` · ${measure.project}` : ''}` },
    { label: 'Elementos medidos', value: String(measure.elements.length) },
    { label: 'Cantidades base', value: measure.hasQuantities ? 'Sí (se usan las del modelo)' : 'No (medido de la geometría)' },
  ];
  if (spaces.length) facts.push({ label: 'Espacios', value: `${spaces.length} (${fmt(spacesArea)} m²)` });
  for (const [label, count] of [...classCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) facts.push({ label, value: `${count} pza` });

  const modelSummary = {
    format: measure.schema,
    project: measure.project,
    units: 'metros, m² y m³ (convertidos desde el modelo)',
    hasBaseQuantities: measure.hasQuantities,
    spaces,
    elements: [...buckets.values()].slice(0, 200).map((b) => {
      const it = itemOf.get(b);
      return {
        ifcClass: b.cls,
        kind: b.info.label,
        predefinedType: b.predefined || undefined,
        type: b.type || undefined,
        count: b.els.length,
        measured: it ? `${it.quantity} ${it.uom}` : undefined,
      };
    }),
  };

  return {
    kind: 'ifc',
    format: measure.schema,
    filename: opts.filename,
    documentType: 'modelo_3d',
    unit: 'm',
    unitSource: 'archivo',
    summary: `Modelo BIM ${measure.schema} con ${plural(measure.elements.length, 'elemento')}${spaces.length ? ` y ${plural(spaces.length, 'espacio')} (${fmt(spacesArea)} m²)` : ''}.`,
    facts,
    tables,
    spaces,
    totalAreaM2: totalArea > 0 ? round(totalArea, 2) : null,
    items: markDuplicates(items.slice(0, 150)),
    warnings,
    modelSummary,
  };
}
