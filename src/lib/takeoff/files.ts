/** Archivos que acepta la cuantificación: qué tipo son, límites de tamaño y preparación para enviarlos. */
import { MODEL_EXTENSIONS } from './model3d';

export type TakeoffKind = 'media' | 'dxf' | 'model3d' | 'ifc';

export const ACCEPT =
  '.pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.dxf,.dwg,.ifc,.ifczip,.glb,.gltf,.obj,.stl,.dae,.fbx,.ply,.skp,.rvt,.rfa';

/** Límite del servidor para leer con IA (el archivo viaja en base64 dentro de JSON). */
export const MAX_MEDIA_BYTES = 7 * 1024 * 1024;
const MAX_LOCAL_BYTES = 200 * 1024 * 1024;

const CLOSED_FORMATS: Record<string, string> = {
  dwg: 'Los .dwg de AutoCAD usan un formato cerrado que ARCA no puede abrir. En AutoCAD usa Guardar como → DXF (o imprime el plano a PDF) y sube ese archivo.',
  skp: 'Los .skp de SketchUp usan un formato cerrado. En SketchUp usa Archivo → Exportar → Modelo 3D y elige Collada (.dae), OBJ, FBX o glTF; luego súbelo aquí.',
  rvt: 'Los .rvt de Revit usan un formato cerrado. En Revit usa Archivo → Exportar → IFC (marca «Exportar cantidades base») y sube el .ifc.',
  rfa: 'Las familias .rfa de Revit no se pueden leer. Exporta el proyecto a IFC y sube el .ifc.',
  ifczip: 'Descomprime el .ifczip y sube el .ifc que trae dentro.',
};

export type FileCheck = { kind: TakeoffKind; ext: string; label: string } | { error: string };

export function checkFile(file: File): FileCheck {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (CLOSED_FORMATS[ext]) return { error: CLOSED_FORMATS[ext] };
  if (file.size === 0) return { error: 'El archivo está vacío.' };
  if (['pdf', 'png', 'jpg', 'jpeg', 'webp', 'heic', 'heif'].includes(ext)) {
    if (ext === 'pdf' && file.size > MAX_MEDIA_BYTES) {
      return { error: 'El PDF pesa más de 7 MB. Exporta solo las hojas que necesitas o reduce la calidad de impresión.' };
    }
    return { kind: 'media', ext, label: ext === 'pdf' ? 'PDF' : 'Imagen' };
  }
  if (file.size > MAX_LOCAL_BYTES) return { error: 'El archivo pesa más de 200 MB; exporta solo la parte del proyecto que vas a cotizar.' };
  if (ext === 'dxf') return { kind: 'dxf', ext, label: 'Plano DXF' };
  if (ext === 'ifc') return { kind: 'ifc', ext, label: 'Modelo IFC' };
  if ((MODEL_EXTENSIONS as readonly string[]).includes(ext)) return { kind: 'model3d', ext, label: `Modelo 3D (${ext.toUpperCase()})` };
  return { error: 'Formato no compatible. Usa PDF, imagen, DXF, IFC o un modelo 3D (GLB, glTF, OBJ, STL, DAE, FBX, PLY).' };
}

/** DXF de texto: UTF-8 (AutoCAD 2007+) o Windows-1252 (versiones anteriores). */
export function decodeText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

export function binaryDxf(buffer: ArrayBuffer): boolean {
  const head = new TextDecoder('latin1').decode(buffer.slice(0, 22));
  return head.startsWith('AutoCAD Binary DXF');
}

export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const s = String(reader.result || '');
      resolve(s.slice(s.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Reduce fotos e imágenes grandes antes de enviarlas (lado mayor 3000 px, JPEG de buena calidad).
 * HEIC no se puede dibujar en la mayoría de navegadores: se manda tal cual si cabe.
 */
export async function prepareImage(file: File, maxSide = 3000): Promise<Blob> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf' || ext === 'heic' || ext === 'heif') return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= 4 * 1024 * 1024) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return file;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  return blob && blob.size < file.size ? blob : file;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString('es-MX', { maximumFractionDigits: 1 })} MB`;
}
