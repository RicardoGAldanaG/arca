/**
 * Lectura de modelos 3D en el navegador (GLB/glTF, OBJ, STL, DAE de SketchUp, FBX y PLY): cuenta
 * componentes por nombre, mide piezas, áreas por material y tableros (carpintería). Nada sale del equipo.
 */
import type { BufferAttribute, BufferGeometry, InstancedMesh, InterleavedBufferAttribute, Material, Mesh, Object3D } from 'three';
import type { LocalReading, TakeoffItem, TakeoffTable } from '../../types/takeoff';
import {
  addMesh,
  cleanName,
  dimsOf,
  fmt,
  fmtDims,
  guessSection,
  guessUnit,
  isGenericName,
  markDuplicates,
  median,
  mergeStats,
  newStats,
  otherUnit,
  plural,
  round,
  sortedDims,
  wallFaceArea,
  UNIT_LABELS,
  UNIT_TO_M,
  type LengthUnit,
  type Stats,
  type UpAxis,
} from './geometry';

export const MODEL_EXTENSIONS = ['glb', 'gltf', 'obj', 'stl', 'dae', 'fbx', 'ply'] as const;
export type ModelFormat = (typeof MODEL_EXTENSIONS)[number];

export interface LoadedModel {
  format: ModelFormat;
  root: Object3D;
  /** Unidad conocida por el formato (glTF y DAE ya vienen en metros; FBX la declara). */
  fileUnit: LengthUnit | null;
  defaultUp: UpAxis;
}

export async function loadModel(filename: string, buffer: ArrayBuffer): Promise<LoadedModel> {
  const ext = (filename.split('.').pop() || '').toLowerCase() as ModelFormat;
  const THREE = await import('three');
  const text = () => new TextDecoder().decode(buffer);
  const base = filename.replace(/\.[^.]+$/, '');
  switch (ext) {
    case 'glb':
    case 'gltf': {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import('three/examples/jsm/loaders/GLTFLoader.js'),
        import('three/examples/jsm/libs/meshopt_decoder.module.js'),
      ]);
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      try {
        const gltf = await loader.parseAsync(ext === 'glb' ? buffer : text(), '');
        return { format: ext, root: gltf.scene, fileUnit: 'm', defaultUp: 1 };
      } catch (err) {
        const msg = String((err as Error)?.message || err);
        if (/draco/i.test(msg)) throw new Error('El modelo usa compresión Draco. Expórtalo sin compresión (o como OBJ o DAE) y vuelve a subirlo.');
        if (ext === 'gltf') throw new Error('No se pudo leer el glTF. Si sus datos vienen en un .bin aparte, expórtalo como GLB (un solo archivo).');
        throw new Error('No se pudo leer el modelo GLB.');
      }
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      return { format: ext, root: new OBJLoader().parse(text()), fileUnit: null, defaultUp: 1 };
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const mesh = new THREE.Mesh(new STLLoader().parse(buffer));
      mesh.name = base;
      const group = new THREE.Group();
      group.add(mesh);
      return { format: ext, root: group, fileUnit: null, defaultUp: 2 };
    }
    case 'ply': {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
      const mesh = new THREE.Mesh(new PLYLoader().parse(buffer));
      mesh.name = base;
      const group = new THREE.Group();
      group.add(mesh);
      return { format: ext, root: group, fileUnit: null, defaultUp: 1 };
    }
    case 'dae': {
      const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
      const res = new ColladaLoader().parse(daeWithComponentNames(text()), '');
      if (!res?.scene) throw new Error('No se pudo leer el archivo Collada (.dae).');
      // ColladaLoader ya aplica la unidad del archivo y gira Z arriba → Y arriba.
      return { format: ext, root: res.scene, fileUnit: 'm', defaultUp: 1 };
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
      const root = new FBXLoader().parse(buffer, '');
      // UnitScaleFactor = centímetros por unidad del archivo.
      const usf = Number(root.userData?.unitScaleFactor) || 1;
      const known: Array<[number, LengthUnit]> = [
        [0.1, 'mm'],
        [1, 'cm'],
        [2.54, 'in'],
        [30.48, 'ft'],
        [100, 'm'],
      ];
      const hit = known.find(([v]) => Math.abs(v - usf) / v < 0.01);
      return { format: ext, root, fileUnit: hit ? hit[1] : null, defaultUp: 1 };
    }
    default:
      throw new Error('Formato de modelo no compatible.');
  }
}

/** Elementos que un nodo de COLLADA puede traer además de su contenido (posición y metadatos). */
const DAE_NODE_EXTRAS = new Set(['matrix', 'translate', 'rotate', 'scale', 'lookat', 'skew', 'asset', 'extra']);

/**
 * SketchUp guarda cada componente una vez en library_nodes («Escritorio») y en la escena solo pone
 * «instance_0», «instance_1»…, que es el nombre con el que se queda ColladaLoader. Antes de leerlo, cada
 * copia toma el nombre de su componente (salvo que el componente tenga un nombre genérico) para poder contarlas.
 */
export function daeWithComponentNames(xml: string): string {
  if (typeof DOMParser === 'undefined' || !xml.includes('instance_node')) return xml;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return xml;
  const names = new Map<string, string>();
  for (const lib of Array.from(doc.getElementsByTagName('library_nodes'))) {
    for (const node of Array.from(lib.getElementsByTagName('node'))) {
      const id = node.getAttribute('id');
      const name = (node.getAttribute('name') || '').trim();
      if (id && name && !isGenericName(name)) names.set(id, name);
    }
  }
  if (!names.size) return xml;
  let changed = 0;
  for (const node of Array.from(doc.getElementsByTagName('node'))) {
    const children = Array.from(node.children);
    const refs = children.filter((c) => c.localName === 'instance_node');
    if (refs.length !== 1 || children.some((c) => c !== refs[0] && !DAE_NODE_EXTRAS.has(c.localName))) continue;
    const name = names.get((refs[0].getAttribute('url') || '').replace(/^#/, ''));
    if (!name || node.getAttribute('name') === name) continue;
    node.setAttribute('name', name);
    changed++;
  }
  return changed ? new XMLSerializer().serializeToString(doc) : xml;
}

interface NodeAcc {
  key: string;
  name: string;
  stats: Stats;
  parent: NodeAcc | null;
  hasNamedChild: boolean;
}

interface PartAcc {
  stats: Stats;
  materials: Map<string, number>;
  owner: NodeAcc | null;
}

export interface ModelMeasure {
  up: UpAxis;
  total: Stats;
  meshes: number;
  nodes: NodeAcc[];
  parts: PartAcc[];
  materials: Map<string, { area: number; upArea: number; downArea: number; sideArea: number }>;
  unnamed: Stats;
  unnamedMeshes: number;
}

function positionsOf(attr: BufferAttribute | InterleavedBufferAttribute): { positions: ArrayLike<number>; stride: number; offset: number } {
  const inter = attr as InterleavedBufferAttribute;
  if (inter.isInterleavedBufferAttribute && !inter.normalized) {
    return { positions: inter.data.array as ArrayLike<number>, stride: inter.data.stride, offset: inter.offset };
  }
  const plain = attr as BufferAttribute;
  if (!plain.normalized && (plain.array instanceof Float32Array || plain.array instanceof Float64Array)) {
    return { positions: plain.array, stride: plain.itemSize, offset: 0 };
  }
  const out = new Float32Array(attr.count * 3);
  for (let i = 0; i < attr.count; i++) {
    out[3 * i] = attr.getX(i);
    out[3 * i + 1] = attr.getY(i);
    out[3 * i + 2] = attr.getZ(i);
  }
  return { positions: out, stride: 3, offset: 0 };
}

/**
 * Une los nombres que solo difieren por el número de copia que agregan los programas
 * (Silla, Silla_1 · Silla001, Silla002) sin juntar medidas distintas como Puerta 80 y Puerta 90.
 */
export function nameResolver(rawNames: string[]): (raw: string) => string {
  const cleaned = new Set(rawNames.map((n) => cleanName(n)));
  const triple = new Map<string, number>();
  for (const n of cleaned) {
    const m = /^(.*\D)\d{3}$/.exec(n);
    if (m) triple.set(m[1].trim(), (triple.get(m[1].trim()) || 0) + 1);
  }
  return (raw: string) => {
    const n = cleanName(raw);
    const seq = /^(.*?)\s+\d{1,3}$/.exec(n);
    if (seq && cleaned.has(seq[1].trim())) return seq[1].trim();
    const m = /^(.*\D)\d{3}$/.exec(n);
    if (m && (cleaned.has(m[1].trim()) || (triple.get(m[1].trim()) || 0) >= 2)) return m[1].trim();
    return n;
  };
}

const nameOf = (obj: Object3D): string => String((obj.userData && (obj.userData as { name?: string }).name) || obj.name || '');
const materialName = (m: Material | undefined): string => (m?.name || '').trim() || 'Sin material';

export async function measureModel(model: LoadedModel, up: UpAxis): Promise<ModelMeasure> {
  const THREE = await import('three');
  const root = model.root;
  root.updateMatrixWorld(true);

  const meshes: Mesh[] = [];
  const allNames: string[] = [];
  root.traverseVisible((obj) => {
    if ((obj as Mesh).isMesh) meshes.push(obj as Mesh);
    const n = nameOf(obj);
    if (n && !isGenericName(n)) allNames.push(n);
  });
  const resolve = nameResolver(allNames);
  const meaningful = (obj: Object3D) => obj !== root && !isGenericName(nameOf(obj));

  const nodes = new Map<string, NodeAcc>();
  const nodeFor = (obj: Object3D): NodeAcc | null => {
    let cur: Object3D | null = obj;
    while (cur && !meaningful(cur)) cur = cur.parent;
    if (!cur) return null;
    const name = resolve(nameOf(cur));
    let anc: Object3D | null = cur.parent;
    while (anc && !meaningful(anc)) anc = anc.parent;
    // Un nodo con el mismo nombre que su padre es el mismo componente (glTF repite el nombre en la malla).
    if (anc && resolve(nameOf(anc)) === name) return nodeFor(anc);
    const existing = nodes.get(cur.uuid);
    if (existing) return existing;
    const parent = anc ? nodeFor(anc) : null;
    const node: NodeAcc = { key: cur.uuid, name, stats: newStats(), parent, hasNamedChild: false };
    if (parent) parent.hasNamedChild = true;
    nodes.set(cur.uuid, node);
    return node;
  };

  const parts = new Map<string, PartAcc>();
  const materials = new Map<string, { area: number; upArea: number; downArea: number; sideArea: number }>();
  const total = newStats();
  const unnamed = newStats();
  let unnamedMeshes = 0;
  const instMatrix = new THREE.Matrix4();
  const world = new THREE.Matrix4();

  for (const mesh of meshes) {
    const geometry = mesh.geometry as BufferGeometry;
    const pos = geometry?.getAttribute('position') as BufferAttribute | InterleavedBufferAttribute | undefined;
    if (!pos || pos.count < 3) continue;
    const { positions, stride, offset } = positionsOf(pos);
    const index = geometry.index ? (geometry.index.array as ArrayLike<number>) : null;
    const inst = mesh as unknown as InstancedMesh;
    const isInstanced = !!inst.isInstancedMesh;
    const copies = isInstanced ? inst.count : 1;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

    // Mallas instanciadas (glTF con EXT_mesh_gpu_instancing): cada copia es una pieza.
    let baseNode: NodeAcc | null = null;
    let instName = '';
    let instParent: NodeAcc | null = null;
    if (isInstanced) {
      const geomName = String(geometry.name || '');
      instName = meaningful(mesh) ? resolve(nameOf(mesh)) : !isGenericName(geomName) ? resolve(geomName) : 'Pieza repetida';
      instParent = mesh.parent ? nodeFor(mesh.parent) : null;
      if (instParent && instParent.name === instName) instParent = instParent.parent;
      if (instParent) instParent.hasNamedChild = true;
    } else {
      baseNode = nodeFor(mesh);
    }

    // Pieza física: la malla con nombre, o el grupo cuyas mallas solo separan materiales (grupo de SketchUp).
    const parentObj = mesh.parent && mesh.parent !== root ? mesh.parent : null;
    const splitByMaterial =
      !!parentObj &&
      parentObj.children.every(
        (c) => (c as Mesh).isMesh && (isGenericName(nameOf(c)) || resolve(nameOf(c)) === resolve(nameOf(mesh))),
      );
    const holder = parentObj && splitByMaterial && (!meaningful(mesh) || parentObj.children.length > 1) ? parentObj : mesh;

    for (let i = 0; i < copies; i++) {
      let matrix: ArrayLike<number> = mesh.matrixWorld.elements;
      let node = baseNode;
      if (isInstanced) {
        inst.getMatrixAt(i, instMatrix);
        world.multiplyMatrices(mesh.matrixWorld, instMatrix);
        matrix = world.elements;
        node = { key: `${mesh.uuid}#${i}`, name: instName, stats: newStats(), parent: instParent, hasNamedChild: false };
        nodes.set(node.key, node);
      }
      const src = { positions, stride, offset, vertexCount: pos.count, index, matrix };
      const s = newStats();
      addMesh(s, src, up, true);
      mergeStats(total, s);

      const partKey = isInstanced ? `${mesh.uuid}#${i}` : holder.uuid;
      const part = parts.get(partKey) || { stats: newStats(), materials: new Map<string, number>(), owner: node };
      mergeStats(part.stats, s);
      parts.set(partKey, part);

      const addMaterial = (name: string, ms: Stats) => {
        const m = materials.get(name) || { area: 0, upArea: 0, downArea: 0, sideArea: 0 };
        m.area += ms.area;
        m.upArea += ms.upArea;
        m.downArea += ms.downArea;
        m.sideArea += ms.sideArea;
        materials.set(name, m);
        part.materials.set(name, (part.materials.get(name) || 0) + ms.area);
      };
      if (Array.isArray(mesh.material) && geometry.groups.length) {
        for (const g of geometry.groups) {
          const ms = newStats();
          addMesh(ms, { ...src, start: g.start, count: g.count }, up, false);
          addMaterial(materialName(mats[g.materialIndex ?? 0]), ms);
        }
      } else addMaterial(materialName(mats[0]), s);

      if (node) {
        for (let n: NodeAcc | null = node; n; n = n.parent) mergeStats(n.stats, s);
      } else {
        mergeStats(unnamed, s);
        unnamedMeshes += 1;
      }
    }
  }

  return {
    up,
    total,
    meshes: meshes.length,
    nodes: [...nodes.values()],
    parts: [...parts.values()],
    materials,
    unnamed,
    unnamedMeshes,
  };
}

/** Unidad del modelo: la del formato si la declara; si no, la que deja un tamaño creíble. */
export function modelUnit(model: LoadedModel, measure: ModelMeasure, domain = 'general'): { unit: LengthUnit; source: 'archivo' | 'estimada' } {
  if (model.fileUnit) return { unit: model.fileUnit, source: 'archivo' };
  const max = Math.max(...dimsOf(measure.total));
  let unit = guessUnit(max, domain);
  // Entre 250 y 2,500 unidades puede ser una casa en cm o un mueble en mm: los nombres de carpintería deciden.
  if (unit === 'cm') {
    const names = [...new Set(measure.nodes.map((n) => n.name))];
    const shop = names.filter((n) => ['Cocina y carpintería', 'Tableros y cantos', 'Mobiliario'].includes(guessSection(n, ''))).length;
    const build = names.filter((n) => ['Muros', 'Pisos', 'Plafones', 'Losas y estructura', 'Escaleras y barandales', 'Cubiertas'].includes(guessSection(n, ''))).length;
    if (shop > build) unit = 'mm';
  }
  return { unit, source: 'estimada' };
}

interface Group {
  name: string;
  nodes: NodeAcc[];
  leaf: boolean;
  parent: string | null;
}

const MIN_BOARD = 0.003;
const MAX_BOARD = 0.06;

export function summarizeModel(
  measure: ModelMeasure,
  opts: { filename: string; format: string; unit: LengthUnit; unitSource: 'archivo' | 'estimada' | 'elegida'; domain: string },
): LocalReading {
  const f = UNIT_TO_M[opts.unit];
  const f2 = f * f;
  const f3 = f2 * f;
  const overall = dimsOf(measure.total).map((x) => x * f);
  const warnings: string[] = [];

  // Componentes agrupados por nombre
  const groupMap = new Map<string, Group>();
  for (const node of measure.nodes) {
    const g = groupMap.get(node.name) || { name: node.name, nodes: [], leaf: true, parent: null };
    g.nodes.push(node);
    if (node.hasNamedChild) g.leaf = false;
    groupMap.set(node.name, g);
  }
  for (const g of groupMap.values()) {
    const counts = new Map<string, number>();
    for (const n of g.nodes) if (n.parent) counts.set(n.parent.name, (counts.get(n.parent.name) || 0) + 1);
    g.parent = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }
  const isContainer = (g: Group) => g.nodes.length === 1 && !g.leaf;
  const countable = (g: Group | undefined) => !!g && !isContainer(g);

  const typical = (g: Group) => {
    const dims = g.nodes.map((n) => dimsOf(n.stats));
    return [median(dims.map((d) => d[0])), median(dims.map((d) => d[1])), median(dims.map((d) => d[2]))].map((x) => x * f);
  };
  const sum = (g: Group, key: 'area' | 'upArea' | 'downArea' | 'sideArea') => g.nodes.reduce((a, n) => a + n.stats[key], 0) * f2;
  const thinNode = (n: NodeAcc) => {
    const [a, b, t] = sortedDims(n.stats).map((x) => x * f);
    return { a, b, t, thin: t > 0 && t <= MAX_BOARD && b >= 5 * t };
  };

  const groups = [...groupMap.values()].sort((a, b) => b.nodes.length - a.nodes.length || sum(b, 'area') - sum(a, 'area'));
  const items: TakeoffItem[] = [];
  const boardItems: TakeoffItem[] = [];
  for (const g of groups) {
    if (isContainer(g)) continue;
    const parent = g.parent ? groupMap.get(g.parent) : undefined;
    const subPart = countable(parent);
    const section = guessSection(`${g.name} ${g.parent || ''}`, 'Componentes del modelo');
    const count = g.nodes.length;
    const dims = typical(g);
    const thin = g.nodes.map(thinNode);
    const allThin = thin.every((x) => x.thin);
    const of = subPart && g.parent ? ` (parte de «${g.parent}»)` : '';
    let boardGroup = false;
    let item: TakeoffItem;
    if (section === 'Muros' && !allThin) {
      item = {
        concept: g.name,
        section,
        uom: 'm2',
        quantity: round(g.nodes.reduce((a, n) => a + wallFaceArea(n.stats, f), 0) * f2, 2),
        basis: `Área vertical de ${plural(count, 'pieza')} ÷ 2 (una cara del muro, sin cabeceras); altura típica ${fmt(dims[2])} m.`,
        confidence: 'media',
      };
    } else if (section === 'Pisos' || section === 'Cubiertas' || (/losa|slab|deck|firme/i.test(g.name) && !allThin)) {
      item = {
        concept: g.name,
        section,
        uom: 'm2',
        quantity: round(sum(g, 'upArea'), 2),
        basis: `Área de las caras que miran hacia arriba en ${plural(count, 'pieza')}.`,
        confidence: 'media',
      };
    } else if (section === 'Plafones') {
      item = {
        concept: g.name,
        section,
        uom: 'm2',
        quantity: round(sum(g, 'downArea'), 2),
        basis: `Área de las caras que miran hacia abajo en ${plural(count, 'pieza')}.`,
        confidence: 'media',
      };
    } else if (allThin && thin.length) {
      boardGroup = thin.every((x) => x.t >= MIN_BOARD);
      const area = thin.reduce((a, x) => a + x.a * x.b, 0);
      item = {
        concept: g.name,
        section,
        uom: 'm2',
        quantity: round(area, 3),
        basis: `${plural(count, 'pieza plana', 'piezas planas')} de ${fmt(thin[0].a)} × ${fmt(thin[0].b)} m, espesor ${fmt(thin[0].t * 1000, 0)} mm; suma de largo × ancho${of}.`,
        confidence: 'media',
      };
    } else {
      item = {
        concept: g.name,
        section,
        uom: 'pza',
        quantity: count,
        basis: `${plural(count, 'pieza')} en el modelo; medida típica ${fmtDims(dims)} (largo × ancho × alto)${of}.`,
        confidence: 'alta',
      };
    }
    if (item.quantity > 0) {
      const pushed = { ...item, selected: !subPart };
      items.push(pushed);
      if (boardGroup) boardItems.push(pushed);
    }
  }

  // Tableros: piezas físicas planas de 3 a 60 mm (cortes de carpintería)
  const boards = new Map<string, { t: number; material: string; count: number; area: number; edge: number }>();
  for (const p of measure.parts) {
    const [a, b, t] = sortedDims(p.stats).map((x) => x * f);
    if (!(t >= MIN_BOARD && t <= MAX_BOARD && b >= 5 * t)) continue;
    const material = [...p.materials.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] || 'Sin material';
    const tmm = Math.round(t * 1000);
    const key = `${tmm}|${material}`;
    const e = boards.get(key) || { t: tmm, material, count: 0, area: 0, edge: 0 };
    e.count += 1;
    e.area += a * b;
    e.edge += 2 * (a + b);
    boards.set(key, e);
  }
  const boardList = [...boards.values()].sort((x, y) => y.area - x.area);
  const boardCount = boardList.reduce((acc, b) => acc + b.count, 0);
  if (boardCount >= 2) {
    const forShop = opts.domain === 'manufacturing';
    // En manufactura se compran tableros: las piezas planas sueltas ya van incluidas en ellos.
    if (forShop) {
      for (const it of boardItems) {
        if (!it.selected) continue;
        it.selected = false;
        it.basis = `${it.basis} Ya va incluido en los tableros de abajo.`;
      }
    }
    for (const b of boardList.slice(0, 12)) {
      items.push({
        concept: `Tablero de ${b.t} mm${b.material !== 'Sin material' ? ` · ${b.material}` : ''}`,
        section: 'Tableros y cantos',
        uom: 'm2',
        quantity: round(b.area, 3),
        basis: `${plural(b.count, 'pieza plana', 'piezas planas')} de ${b.t} mm; suma de largo × ancho (sin desperdicio).`,
        confidence: 'media',
        selected: forShop,
      });
    }
    const byThickness = new Map<number, { count: number; edge: number }>();
    for (const b of boardList) {
      const e = byThickness.get(b.t) || { count: 0, edge: 0 };
      e.count += b.count;
      e.edge += b.edge;
      byThickness.set(b.t, e);
    }
    for (const [t, e] of byThickness) {
      items.push({
        concept: `Canto para tablero de ${t} mm`,
        section: 'Tableros y cantos',
        uom: 'ml',
        quantity: round(e.edge, 2),
        basis: `Perímetro completo de ${plural(e.count, 'tablero')}; ajústalo a los cantos que sí se enchapan.`,
        confidence: 'baja',
        selected: false,
      });
    }
  }

  // Acabados por material
  const materialList = [...measure.materials.entries()]
    .map(([name, m]) => ({ name, area: m.area * f2, upArea: m.upArea * f2, downArea: m.downArea * f2, sideArea: m.sideArea * f2 }))
    .sort((a, b) => b.area - a.area);
  for (const m of materialList.filter((x) => x.name !== 'Sin material' && x.area >= 0.05).slice(0, 12)) {
    items.push({
      concept: `Acabado: ${m.name}`,
      section: guessSection(m.name, 'Acabados'),
      uom: 'm2',
      quantity: round(m.area, 2),
      basis: `Todas las caras con el material «${m.name}» (${fmt(m.upArea)} m² horizontales hacia arriba, ${fmt(m.sideArea)} m² verticales).`,
      confidence: 'media',
      selected: false,
    });
  }

  const unnamedShare = measure.total.area > 0 ? measure.unnamed.area / measure.total.area : 0;
  if (opts.unitSource === 'estimada') {
    const alt = otherUnit(dimsOf(measure.total), opts.unit);
    warnings.push(
      `Unidades estimadas (${UNIT_LABELS[opts.unit]}): el modelo mide ${fmtDims(overall)}.${
        alt ? ` Si está en ${UNIT_LABELS[alt.unit]}, mediría ${fmtDims(alt.size)}.` : ''
      } Cámbialas arriba si no coincide.`,
    );
  }
  if (!measure.nodes.length) {
    warnings.push('El modelo no trae componentes ni grupos con nombre: solo se midieron áreas por material y tableros.');
  } else if (unnamedShare > 0.25) {
    warnings.push(
      `El ${Math.round(unnamedShare * 100)} % de la superficie está en piezas sin nombre. Nombra grupos o componentes antes de exportar para contarlos.`,
    );
  }

  const floorArea = groups
    .filter((g) => guessSection(g.name, '') === 'Pisos')
    .reduce((a, g) => a + sum(g, 'upArea'), 0);

  const tables: TakeoffTable[] = [];
  if (groups.length) {
    tables.push({
      title: `Componentes con nombre (${groups.length})`,
      columns: ['Componente', 'Piezas', 'Medida típica (m)', 'Dentro de'],
      rows: groups.slice(0, 120).map((g) => [g.name, String(g.nodes.length), typical(g).map((x) => fmt(x)).join(' × '), g.parent || '—']),
    });
  }
  if (materialList.length) {
    tables.push({
      title: `Materiales (${materialList.length})`,
      columns: ['Material', 'Área total (m²)', 'Horizontal ↑ (m²)', 'Vertical (m²)'],
      rows: materialList.slice(0, 60).map((m) => [m.name, fmt(m.area), fmt(m.upArea), fmt(m.sideArea)]),
    });
  }
  if (boardCount >= 2) {
    tables.push({
      title: `Tableros detectados (${boardCount})`,
      columns: ['Espesor', 'Material', 'Piezas', 'Área (m²)', 'Perímetro (ml)'],
      rows: boardList.slice(0, 40).map((b) => [`${b.t} mm`, b.material, String(b.count), fmt(b.area, 3), fmt(b.edge)]),
    });
  }

  const facts = [
    { label: 'Formato', value: opts.format },
    { label: 'Unidades', value: `${UNIT_LABELS[opts.unit]} (${opts.unitSource === 'archivo' ? 'del archivo' : opts.unitSource === 'elegida' ? 'elegidas' : 'estimadas'})` },
    { label: 'Medidas generales', value: `${fmtDims(overall)} (largo × ancho × alto)` },
    { label: 'Componentes con nombre', value: `${plural(groups.length, 'tipo')} · ${plural(measure.nodes.length, 'pieza')}` },
    { label: 'Superficie total de caras', value: `${fmt(measure.total.area * f2)} m²` },
  ];
  if (boardCount >= 2) facts.push({ label: 'Tableros', value: `${plural(boardCount, 'pieza plana', 'piezas planas')}` });

  const modelSummary = {
    format: opts.format,
    units: `metros (convertido desde ${UNIT_LABELS[opts.unit]}, ${opts.unitSource})`,
    verticalAxis: measure.up === 1 ? 'Y' : 'Z',
    overallSizeM: overall.map((x) => round(x, 3)),
    totalSurfaceM2: round(measure.total.area * f2, 2),
    upFacingSurfaceM2: round(measure.total.upArea * f2, 2),
    components: groups.slice(0, 150).map((g) => ({
      name: g.name,
      count: g.nodes.length,
      insideOf: g.parent,
      hasNamedParts: !g.leaf,
      typicalSizeM: typical(g).map((x) => round(x, 3)),
      surfaceM2: round(sum(g, 'area'), 3),
      upFacingM2: round(sum(g, 'upArea'), 3),
      verticalM2: round(sum(g, 'sideArea'), 3),
      volumeM3: round(g.nodes.reduce((a, n) => a + n.stats.volume, 0) * f3, 4),
    })),
    materials: materialList.slice(0, 40).map((m) => ({ name: m.name, surfaceM2: round(m.area, 2), upFacingM2: round(m.upArea, 2), verticalM2: round(m.sideArea, 2) })),
    boards: boardList.slice(0, 40).map((b) => ({ thicknessMm: b.t, material: b.material, pieces: b.count, faceAreaM2: round(b.area, 3), perimeterM: round(b.edge, 2) })),
    unnamedMeshes: measure.unnamedMeshes,
    unnamedSurfaceM2: round(measure.unnamed.area * f2, 2),
  };

  return {
    kind: 'model3d',
    format: opts.format,
    filename: opts.filename,
    documentType: 'modelo_3d',
    unit: opts.unit,
    unitSource: opts.unitSource,
    summary: `Modelo ${opts.format} de ${fmtDims(overall)} con ${plural(groups.length, 'tipo')} de componente${boardCount >= 2 ? ` y ${boardCount} tableros` : ''}.`,
    facts,
    tables,
    spaces: [],
    totalAreaM2: floorArea > 0 ? round(floorArea, 2) : null,
    items: markDuplicates(items.slice(0, 150)),
    warnings,
    modelSummary,
  };
}
