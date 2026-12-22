import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  DraftingCompass,
  FileUp,
  Info,
  LoaderCircle,
  RefreshCw,
  Ruler,
  Save,
  TriangleAlert,
  WandSparkles,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { formatMoney, UOM_OPTIONS } from '../lib/pricing';
import { applyRows, candidateCost, candidateCurrency, chosen, foreignCurrencies, forgetMaterial, rowsFromItems, type TakeoffRow } from '../lib/takeoff/apply';
import { dxfUnit, parseDxf, summarizeDxf, type DxfRaw } from '../lib/takeoff/dxf';
import { ACCEPT, binaryDxf, checkFile, decodeText, formatBytes, MAX_MEDIA_BYTES, prepareImage, toBase64, type TakeoffKind } from '../lib/takeoff/files';
import { fmt, UNIT_LABELS, type LengthUnit, type UpAxis } from '../lib/takeoff/geometry';
import { readIfc, summarizeIfc, type IfcMeasure } from '../lib/takeoff/ifc';
import { loadModel, measureModel, modelUnit, summarizeModel, type LoadedModel, type ModelMeasure } from '../lib/takeoff/model3d';
import type { Budget } from '../types/budget';
import type {
  LocalReading,
  TakeoffConfig,
  TakeoffDocumentType,
  TakeoffItem,
  TakeoffQuality,
  TakeoffResult,
  TakeoffSpace,
  TakeoffTable,
} from '../types/takeoff';

interface PlanTakeoffModalProps {
  budget: Budget;
  onApply: (next: Budget, info: { added: number; created: number }) => void;
  onClose: () => void;
}

type Source =
  | { kind: 'dxf'; raw: DxfRaw; note?: string }
  | { kind: 'model3d'; model: LoadedModel; measure: ModelMeasure }
  | { kind: 'ifc'; measure: IfcMeasure };

const DOC_LABELS: Record<TakeoffDocumentType, string> = {
  plano_arquitectonico: 'Plano arquitectónico',
  plano_de_instalaciones: 'Plano de instalaciones',
  plano_de_mobiliario: 'Plano de mobiliario',
  corte_o_fachada: 'Corte o fachada',
  foto_de_obra: 'Foto de obra',
  render: 'Render',
  croquis: 'Croquis',
  modelo_3d: 'Modelo 3D',
  dibujo_cad: 'Dibujo CAD',
  otro: 'Documento',
};

const CONFIDENCE = {
  alta: { label: 'Confianza alta', cls: 'bg-emerald-50 text-emerald-700' },
  media: { label: 'Confianza media', cls: 'bg-amber-50 text-amber-700' },
  baja: { label: 'Confianza baja', cls: 'bg-rose-50 text-rose-700' },
} as const;

const SOURCE_SHORT = { historical: 'Archivo histórico', budget: 'Presupuesto', template: 'Plantilla APU', catalog: 'Catálogo' } as const;

const UNIT_CHOICES: LengthUnit[] = ['m', 'cm', 'mm', 'in', 'ft'];

const sameUom = (a: string, b: string) => {
  const n = (u: string) => {
    const x = (u || '').toLowerCase();
    return x === 'm' ? 'ml' : x === 'unidad' ? 'pza' : x;
  };
  return n(a) === n(b);
};

const errorText = (err: unknown) =>
  err instanceof ApiError || err instanceof Error ? err.message : 'Ocurrió un error inesperado. Intenta de nuevo.';

export const PlanTakeoffModal: React.FC<PlanTakeoffModalProps> = ({ budget, onApply, onClose }) => {
  const currency = (budget.currency || 'MXN').toUpperCase();
  const [config, setConfig] = useState<TakeoffConfig | null>(null);
  const [rules, setRules] = useState('');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesState, setRulesState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<TakeoffKind | null>(null);
  const [fileError, setFileError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [notes, setNotes] = useState('');
  const [quality, setQuality] = useState<TakeoffQuality>('rapido');

  const [phase, setPhase] = useState<'pick' | 'busy' | 'result'>('pick');
  const [busyMsg, setBusyMsg] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');

  const [local, setLocal] = useState<LocalReading | null>(null);
  const sourceRef = useRef<Source | null>(null);
  const [unit, setUnit] = useState<LengthUnit>('m');
  const [up, setUp] = useState<UpAxis>(1);
  const [ai, setAi] = useState<TakeoffResult | null>(null);
  const [tab, setTab] = useState<'local' | 'ia'>('local');
  const [rowsLocal, setRowsLocal] = useState<TakeoffRow[]>([]);
  const [rowsAi, setRowsAi] = useState<TakeoffRow[]>([]);
  const [pricing, setPricing] = useState(false);
  const [pricingError, setPricingError] = useState('');
  const [rates, setRates] = useState<Record<string, string>>({});
  const [target, setTarget] = useState('auto');
  const [useSurface, setUseSurface] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const pricingSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    api
      .takeoffConfig()
      .then((cfg) => {
        if (cancelled) return;
        setConfig(cfg);
        setRules(cfg.rules || '');
      })
      .catch(() => {
        if (!cancelled) setConfig({ aiEnabled: false, fastModel: '', proModel: '', rules: '', rulesUpdatedAt: null, rulesUpdatedBy: '', maxMediaMB: 7 });
      });
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (phase !== 'busy') return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && phase !== 'busy') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, onClose]);

  const aiEnabled = !!config?.aiEnabled;
  const rows = tab === 'ia' && ai ? rowsAi : rowsLocal;
  const setRows = tab === 'ia' && ai ? setRowsAi : setRowsLocal;

  const view = useMemo(() => {
    if (tab === 'ia' && ai) {
      return {
        source: 'ia' as const,
        documentType: ai.documentType,
        summary: ai.summary,
        scale: ai.scale,
        totalAreaM2: ai.totalAreaM2,
        spaces: ai.spaces,
        warnings: ai.warnings,
        facts: [] as LocalReading['facts'],
        tables: [] as TakeoffTable[],
      };
    }
    if (!local) return null;
    return {
      source: 'local' as const,
      documentType: local.documentType,
      summary: local.summary,
      scale: null as string | null,
      totalAreaM2: local.totalAreaM2,
      spaces: local.spaces,
      warnings: local.warnings,
      facts: local.facts,
      tables: local.tables,
    };
  }, [tab, ai, local]);

  useEffect(() => {
    setUseSurface(!!view?.totalAreaM2 && !(budget.surfaceM2 && budget.surfaceM2 > 0));
  }, [view?.totalAreaM2, budget.surfaceM2]);

  const pickFile = (f: File | null | undefined) => {
    setError('');
    if (!f) return;
    const check = checkFile(f);
    if ('error' in check) {
      setFile(null);
      setKind(null);
      setFileError(check.error);
      return;
    }
    setFile(f);
    setKind(check.kind);
    setFileError(check.kind === 'media' && !aiEnabled && config ? 'Para leer PDF e imágenes hace falta la IA, que no está configurada en el servidor.' : '');
  };

  /** Busca en la Memoria precios para las partidas (las medidas en el navegador o las que se renombraron). */
  const priceRows = async (which: 'local' | 'ia', list: TakeoffRow[], documentType: TakeoffDocumentType) => {
    const sent = list.filter((r) => r.quantity > 0 && r.concept.trim());
    if (!sent.length) return;
    const seq = ++pricingSeq.current;
    setPricing(true);
    setPricingError('');
    try {
      const res = await api.analyzeTakeoff({
        mode: 'prices',
        documentType,
        items: sent.map((r) => ({
          concept: r.concept.trim(),
          section: r.section,
          uom: r.uom,
          quantity: r.quantity,
          basis: r.basis,
          space: r.space || undefined,
          confidence: r.confidence,
        })),
      });
      if (seq !== pricingSeq.current) return;
      const asked = new Map(sent.map((r) => [r.key, r.concept]));
      const found = new Map<string, TakeoffItem>();
      sent.forEach((r, i) => {
        const match = res.items.length === sent.length ? res.items[i] : res.items.find((x) => x.concept === r.concept.trim());
        if (match) found.set(r.key, match);
      });
      (which === 'ia' ? setRowsAi : setRowsLocal)((prev) =>
        prev.map((row) => {
          const match = found.get(row.key);
          if (!match) return row;
          const refs = match.candidates || [];
          const candidates = asked.get(row.key) === row.concept ? refs : forgetMaterial(refs);
          const current = row.choice >= 0 ? row.candidates[row.choice] : undefined;
          const kept = current ? candidates.findIndex((c) => c.id === current.id && c.sourceKind === current.sourceKind) : -1;
          // El precio elegido se respeta, salvo que la partida se haya renombrado y ya no sea del mismo material.
          const renamed = current !== undefined && current.material === undefined;
          const wrong = renamed && kept >= 0 && ['different', 'ref_unknown'].includes(candidates[kept].material || '');
          return { ...row, candidates, choice: kept >= 0 && !wrong ? kept : (match.suggestedIndex ?? -1) };
        }),
      );
    } catch (err) {
      if (seq === pricingSeq.current) setPricingError(`No se pudieron buscar precios en la Memoria: ${errorText(err)}`);
    } finally {
      if (seq === pricingSeq.current) setPricing(false);
    }
  };

  const showLocal = (reading: LocalReading) => {
    const fresh = rowsFromItems(reading.items, 'loc');
    setLocal(reading);
    setRowsLocal(fresh);
    setTab('local');
    setPhase('result');
    void priceRows('local', fresh, reading.documentType);
  };

  const summarize = (src: Source, u: LengthUnit, unitSource: 'archivo' | 'estimada' | 'elegida', name: string): LocalReading => {
    if (src.kind === 'dxf') return summarizeDxf(src.raw, { filename: name, unit: u, unitSource, unitNote: unitSource === 'elegida' ? undefined : src.note });
    if (src.kind === 'model3d') {
      return summarizeModel(src.measure, { filename: name, format: src.model.format.toUpperCase(), unit: u, unitSource, domain: budget.domain });
    }
    return summarizeIfc(src.measure, { filename: name });
  };

  const analyze = async () => {
    if (!file || !kind) return;
    setError('');
    setAi(null);
    setRowsAi([]);
    setLocal(null);
    setRowsLocal([]);
    sourceRef.current = null;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase('busy');
    const breathe = () => new Promise((resolve) => setTimeout(resolve, 40));
    const cancelled = () => controller.signal.aborted;
    try {
      if (kind === 'media') {
        setBusyMsg(quality === 'preciso' ? 'Leyendo el plano con IA en modo preciso (puede tardar 1 a 3 minutos)…' : 'Leyendo el plano con IA…');
        const blob = await prepareImage(file);
        if (blob.size > MAX_MEDIA_BYTES) throw new Error(`El archivo pesa ${formatBytes(blob.size)}; el máximo para leer con IA es 7 MB.`);
        const contentBase64 = await toBase64(blob);
        const res = await api.analyzeTakeoff(
          { mode: 'media', filename: file.name, contentBase64, notes, currency, domain: budget.domain, quality },
          controller.signal,
        );
        if (cancelled()) return;
        setAi(res);
        setRowsAi(rowsFromItems(res.items, 'ia'));
        setTab('ia');
        setPhase('result');
        return;
      }
      const buffer = await file.arrayBuffer();
      if (cancelled()) return;
      if (kind === 'dxf') {
        if (binaryDxf(buffer)) throw new Error('Es un DXF binario. En AutoCAD guárdalo como DXF ASCII (texto) y súbelo de nuevo.');
        setBusyMsg('Leyendo capas, bloques y textos del DXF…');
        await breathe();
        const raw = parseDxf(decodeText(buffer));
        if (!raw.entityCount && !raw.model.inserts.length) throw new Error('El DXF no tiene elementos en el espacio modelo que se puedan medir.');
        const u = dxfUnit(raw);
        if (cancelled()) return;
        const src: Source = { kind: 'dxf', raw, note: u.note };
        sourceRef.current = src;
        setUnit(u.unit);
        showLocal(summarize(src, u.unit, u.source, file.name));
      } else if (kind === 'model3d') {
        setBusyMsg('Abriendo el modelo 3D…');
        await breathe();
        const model = await loadModel(file.name, buffer);
        setBusyMsg('Midiendo componentes, materiales y tableros…');
        await breathe();
        const measure = await measureModel(model, model.defaultUp);
        if (cancelled()) return;
        if (!measure.meshes) throw new Error('El modelo no tiene superficies que medir.');
        const u = modelUnit(model, measure, budget.domain);
        const src: Source = { kind: 'model3d', model, measure };
        sourceRef.current = src;
        setUp(model.defaultUp);
        setUnit(u.unit);
        showLocal(summarize(src, u.unit, u.source, file.name));
      } else {
        setBusyMsg('Abriendo el modelo IFC…');
        await breathe();
        const measure = await readIfc(buffer, setBusyMsg);
        if (cancelled()) return;
        if (!measure.elements.length && !measure.spaces.length) throw new Error('El IFC no tiene elementos con geometría o cantidades.');
        const src: Source = { kind: 'ifc', measure };
        sourceRef.current = src;
        setUnit('m');
        showLocal(summarize(src, 'm', 'archivo', file.name));
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setPhase('pick');
        return;
      }
      setError(errorText(err));
      setPhase('pick');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const changeUnit = (u: LengthUnit) => {
    const src = sourceRef.current;
    if (!src || !file || src.kind === 'ifc') return;
    setUnit(u);
    showLocal(summarize(src, u, 'elegida', file.name));
  };

  const changeUp = async (axis: UpAxis) => {
    const src = sourceRef.current;
    if (!src || !file || src.kind !== 'model3d' || axis === up) return;
    setUp(axis);
    const measure = await measureModel(src.model, axis);
    const next: Source = { ...src, measure };
    sourceRef.current = next;
    showLocal(summarize(next, unit, local?.unitSource === 'elegida' ? 'elegida' : modelUnit(src.model, measure, budget.domain).source, file.name));
  };

  const interpret = async () => {
    if (!local) return;
    setError('');
    const controller = new AbortController();
    abortRef.current = controller;
    setBusyMsg('La IA está interpretando las medidas del modelo…');
    setPhase('busy');
    try {
      const res = await api.analyzeTakeoff(
        {
          mode: 'summary',
          modelSummary: { file: local.filename, ...local.modelSummary },
          documentType: local.documentType,
          notes,
          currency,
          domain: budget.domain,
          quality,
        },
        controller.signal,
      );
      setAi(res);
      setRowsAi(rowsFromItems(res.items, 'ia'));
      setTab('ia');
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setPhase('result');
      }
    }
  };

  const cancel = () => {
    abortRef.current?.abort();
    setPhase(local || ai ? 'result' : 'pick');
  };

  const reset = () => {
    abortRef.current?.abort();
    pricingSeq.current++;
    setPricing(false);
    setPhase('pick');
    setFile(null);
    setKind(null);
    setLocal(null);
    setAi(null);
    setRowsLocal([]);
    setRowsAi([]);
    setError('');
    setPricingError('');
    sourceRef.current = null;
  };

  const saveRules = async () => {
    setRulesState('saving');
    try {
      const cfg = await api.saveTakeoffRules(rules);
      setConfig(cfg);
      setRules(cfg.rules || '');
      setRulesState('saved');
    } catch {
      setRulesState('error');
    }
  };

  const updateRow = (key: string, patch: Partial<TakeoffRow>) => setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const foreign = foreignCurrencies(rows, currency);
  const parsedRates: Record<string, number> = {};
  for (const cur of foreign) parsedRates[cur] = parseFloat((rates[cur] || '').replace(',', '.'));
  const missingRate = foreign.some((cur) => !(parsedRates[cur] > 0));
  const selected = rows.filter((r) => r.include && r.quantity > 0 && r.concept.trim());
  const estimate = selected.reduce((acc, r) => {
    const c = chosen(r);
    if (!c) return acc;
    const cur = candidateCurrency(c, currency);
    const rate = cur === currency ? 1 : parsedRates[cur] || 0;
    return acc + r.quantity * candidateCost(c) * rate;
  }, 0);

  const apply = () => {
    if (!selected.length || missingRate) return;
    const result = applyRows(budget, rows, {
      target,
      rates: parsedRates,
      surfaceM2: useSurface && view?.totalAreaM2 ? view.totalAreaM2 : null,
    });
    onApply(result.budget, { added: result.added, created: result.created });
  };

  const uomChoices = (current: string) => (UOM_OPTIONS.includes(current) ? UOM_OPTIONS : [current, ...UOM_OPTIONS]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 backdrop-blur-sm sm:items-center sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="takeoff-title"
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-3xl bg-slate-100 shadow-2xl sm:max-h-[90vh] sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3 bg-white px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-sky-600">
              <DraftingCompass className="h-3.5 w-3.5" />
              Cuantificación desde plano
            </div>
            <h3 id="takeoff-title" className="truncate text-lg font-bold text-slate-900">
              {file && phase !== 'pick' ? file.name : 'Leer plano, modelo 3D o imagen'}
            </h3>
          </div>
          <button type="button" onClick={onClose} disabled={phase === 'busy'} className="icon-btn" aria-label="Cerrar cuantificación">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          {error && (
            <div role="alert" className="flex gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {phase === 'pick' && (
            <>
              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  pickFile(e.dataTransfer.files?.[0]);
                }}
                className={`card flex cursor-pointer flex-col items-center gap-2 border-2 border-dashed p-6 text-center transition ${
                  dragging ? 'border-sky-400 bg-sky-50' : 'border-slate-200'
                }`}
              >
                <FileUp className="h-7 w-7 text-sky-600" />
                <span className="font-semibold text-slate-900">{file ? file.name : 'Elige o arrastra un archivo'}</span>
                <span className="text-xs text-slate-500">
                  {file ? `${formatBytes(file.size)} · ${checkFileLabel(file)}` : 'PDF o imagen (PNG, JPG, WEBP, HEIC) · DXF · IFC · GLB, glTF, OBJ, STL, DAE, FBX, PLY'}
                </span>
                <input type="file" accept={ACCEPT} className="sr-only" onChange={(e) => pickFile(e.target.files?.[0])} />
              </label>
              {fileError && (
                <div role="alert" className="flex gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{fileError}</span>
                </div>
              )}

              <details className="card p-4 text-sm text-slate-600">
                <summary className="cursor-pointer font-semibold text-slate-800">¿Tienes DWG, SketchUp o Revit?</summary>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  <li>AutoCAD (.dwg): Guardar como → DXF, o imprime el plano a PDF.</li>
                  <li>SketchUp (.skp): Archivo → Exportar → Modelo 3D → Collada (.dae), OBJ, FBX o glTF. Nombra grupos y componentes para que se puedan contar.</li>
                  <li>Revit (.rvt): Archivo → Exportar → IFC, con «Exportar cantidades base» marcado.</li>
                </ul>
              </details>

              <div className="card space-y-3 p-4">
                <label className="block">
                  <span className="label">Indicaciones para este archivo (opcional)</span>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    maxLength={2000}
                    rows={2}
                    placeholder="Ej. Solo cuantifica la cocina; la altura de muros es 2.60 m; el piso va en porcelanato."
                    className="field mt-1"
                  />
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="label">Lectura con IA</span>
                  <div className="segmented" role="group" aria-label="Calidad de lectura con IA">
                    <button type="button" aria-pressed={quality === 'rapido'} onClick={() => setQuality('rapido')}>
                      Rápida
                    </button>
                    <button type="button" aria-pressed={quality === 'preciso'} onClick={() => setQuality('preciso')}>
                      Precisa
                    </button>
                  </div>
                  <span className="text-xs text-slate-500">
                    {quality === 'preciso' ? 'Más lenta, mejor con planos densos.' : 'Segundos; suficiente para la mayoría de planos.'}
                  </span>
                </div>
                <p className="flex gap-2 text-xs text-slate-500">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Los PDF e imágenes se envían a Gemini (Google) para leerlos. DXF, IFC y modelos 3D se miden aquí, en tu navegador; solo si pides
                  «Interpretar con IA» se envía un resumen de medidas, nunca el archivo.
                </p>
                {config && !aiEnabled && (
                  <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900">
                    La lectura con IA no está configurada en el servidor. Puedes medir DXF, IFC y modelos 3D.
                  </p>
                )}
              </div>

              <div className="card p-4">
                <button
                  type="button"
                  onClick={() => setRulesOpen((v) => !v)}
                  aria-expanded={rulesOpen}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <span>
                    <span className="block font-semibold text-slate-900">Reglas del asistente</span>
                    <span className="block text-xs text-slate-500">
                      Se aplican a todas las lecturas con IA del equipo{config?.rulesUpdatedBy ? ` · última edición: ${config.rulesUpdatedBy}` : ''}.
                    </span>
                  </span>
                  <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition ${rulesOpen ? 'rotate-180' : ''}`} />
                </button>
                {rulesOpen && (
                  <div className="mt-3 space-y-2">
                    <textarea
                      value={rules}
                      onChange={(e) => {
                        setRules(e.target.value);
                        setRulesState('idle');
                      }}
                      maxLength={6000}
                      rows={5}
                      placeholder={'Ej.\n- Pintura en muros a dos caras.\n- Desperdicio de 5 % en pisos.\n- Si no se indica, la altura de muros es 2.60 m.'}
                      className="field"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                      <span>{rules.length} / 6000</span>
                      <div className="flex items-center gap-2">
                        {rulesState === 'saved' && <span className="text-emerald-700">Guardadas</span>}
                        {rulesState === 'error' && <span className="text-rose-700">No se pudieron guardar</span>}
                        <button type="button" onClick={saveRules} disabled={rulesState === 'saving'} className="btn btn-soft btn-sm">
                          <Save className="h-3.5 w-3.5" />
                          {rulesState === 'saving' ? 'Guardando…' : 'Guardar reglas'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {phase === 'busy' && (
            <div className="card flex flex-col items-center gap-3 p-8 text-center" aria-live="polite">
              <LoaderCircle className="h-8 w-8 animate-spin text-sky-600" />
              <div className="font-semibold text-slate-900">{busyMsg}</div>
              <div className="num text-xs text-slate-500">{elapsed} s</div>
              <button type="button" onClick={cancel} className="btn btn-soft btn-sm">
                Cancelar
              </button>
            </div>
          )}

          {phase === 'result' && view && (
            <>
              {ai && local && (
                <div className="segmented w-full sm:w-auto" role="tablist" aria-label="Resultado">
                  <button type="button" role="tab" aria-pressed={tab === 'local'} aria-selected={tab === 'local'} onClick={() => setTab('local')}>
                    Medición directa ({rowsLocal.length})
                  </button>
                  <button type="button" role="tab" aria-pressed={tab === 'ia'} aria-selected={tab === 'ia'} onClick={() => setTab('ia')}>
                    Propuesta de la IA ({rowsAi.length})
                  </button>
                </div>
              )}

              <div className="card space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="chip bg-sky-50 text-sky-700">{DOC_LABELS[view.documentType] || 'Documento'}</span>
                  <span className={`chip ${view.source === 'ia' ? 'bg-violet-50 text-violet-700' : 'bg-emerald-50 text-emerald-700'}`}>
                    {view.source === 'ia' ? `Leído con IA${ai?.model ? ` · ${ai.model}` : ''}` : 'Medido en tu navegador'}
                  </span>
                  {view.scale && <span className="chip bg-slate-100 text-slate-600">Escala {view.scale}</span>}
                </div>
                {view.summary && <p className="text-sm text-slate-700">{view.summary}</p>}

                {view.facts.length > 0 && (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {view.facts.map((f) => (
                      <div key={f.label} className="tile p-2.5">
                        <div className="eyebrow">{f.label}</div>
                        <div className="mt-0.5 text-sm font-semibold text-slate-900">{f.value}</div>
                      </div>
                    ))}
                  </div>
                )}

                {view.source === 'local' && local && local.kind !== 'ifc' && (
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="block">
                      <span className="label">Unidades del archivo</span>
                      <select value={unit} onChange={(e) => changeUnit(e.target.value as LengthUnit)} className="field field-sm mt-1">
                        {UNIT_CHOICES.map((u) => (
                          <option key={u} value={u}>
                            {UNIT_LABELS[u]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {local.kind === 'model3d' && (
                      <div>
                        <span className="label">Eje vertical</span>
                        <div className="segmented mt-1" role="group" aria-label="Eje vertical del modelo">
                          <button type="button" aria-pressed={up === 1} onClick={() => changeUp(1)}>
                            Y
                          </button>
                          <button type="button" aria-pressed={up === 2} onClick={() => changeUp(2)}>
                            Z
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {view.totalAreaM2 ? (
                  <label className="flex items-start gap-2 text-sm text-slate-700">
                    <input type="checkbox" checked={useSurface} onChange={(e) => setUseSurface(e.target.checked)} className="mt-0.5 h-4 w-4 accent-sky-600" />
                    <span>
                      Guardar <strong className="num">{fmt(view.totalAreaM2)} m²</strong> como superficie del presupuesto (indicadores por m²)
                      {budget.surfaceM2 ? <span className="text-slate-500"> · hoy tiene {fmt(budget.surfaceM2)} m²</span> : null}
                    </span>
                  </label>
                ) : null}

                {local && view.source === 'local' && aiEnabled && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                    <button type="button" onClick={interpret} className="btn btn-soft btn-sm">
                      <WandSparkles className="h-3.5 w-3.5 text-violet-600" />
                      {ai ? 'Volver a interpretar con IA' : 'Interpretar con IA'}
                    </button>
                    <span className="text-xs text-slate-500">Convierte las medidas en conceptos de presupuesto; envía solo el resumen.</span>
                  </div>
                )}
              </div>

              {view.warnings.length > 0 && (
                <div className="space-y-1 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  {view.warnings.map((w) => (
                    <div key={w} className="flex gap-2">
                      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {view.spaces.length > 0 && <SpacesTable spaces={view.spaces} />}
              {view.tables.map((t) => (
                <DetailTable key={t.title} table={t} />
              ))}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="flex items-center gap-2 font-bold text-slate-900">
                  <Ruler className="h-4 w-4 text-sky-600" />
                  Partidas ({selected.length} de {rows.length} marcadas)
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={pricing || !rows.length}
                    onClick={() => priceRows(tab === 'ia' && ai ? 'ia' : 'local', rows, view.documentType)}
                    title="Vuelve a buscar en la Memoria con los nombres y unidades que tienen ahora las partidas"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${pricing ? 'animate-spin' : ''}`} />
                    Buscar precios
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows((prev) => prev.map((r) => ({ ...r, include: true })))}>
                    Todas
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRows((prev) => prev.map((r) => ({ ...r, include: false })))}>
                    Ninguna
                  </button>
                </div>
              </div>
              {pricingError && <p className="text-xs text-rose-700">{pricingError}</p>}

              {rows.length === 0 ? (
                <div className="card p-6 text-center text-sm text-slate-500">
                  No salieron partidas de este archivo.{' '}
                  {local && view.source === 'local' && aiEnabled ? 'Prueba «Interpretar con IA» o agrega indicaciones.' : 'Agrega indicaciones y vuelve a intentarlo.'}
                </div>
              ) : (
                <div className="space-y-2">
                  {rows.map((row) => {
                    const cand = chosen(row);
                    return (
                      <div key={row.key} className={`card p-3 transition ${row.include ? '' : 'opacity-60'}`}>
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            checked={row.include}
                            onChange={(e) => updateRow(row.key, { include: e.target.checked })}
                            className="mt-2.5 h-4 w-4 shrink-0 accent-sky-600"
                            aria-label={`Agregar ${row.concept}`}
                          />
                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_6.5rem]">
                              <input
                                value={row.concept}
                                onChange={(e) => updateRow(row.key, { concept: e.target.value, candidates: forgetMaterial(row.candidates) })}
                                className="field field-sm col-span-2 sm:col-span-1"
                                aria-label="Concepto"
                              />
                              <input
                                type="number"
                                min="0"
                                step="any"
                                inputMode="decimal"
                                value={Number.isFinite(row.quantity) ? row.quantity : ''}
                                onChange={(e) => updateRow(row.key, { quantity: parseFloat(e.target.value) })}
                                className="field field-sm num text-right"
                                aria-label="Cantidad"
                              />
                              <select value={row.uom} onChange={(e) => updateRow(row.key, { uom: e.target.value })} className="field field-sm" aria-label="Unidad">
                                {uomChoices(row.uom).map((u) => (
                                  <option key={u} value={u}>
                                    {u}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                              <span className={`chip ${CONFIDENCE[row.confidence].cls}`}>{CONFIDENCE[row.confidence].label}</span>
                              <span className="chip bg-slate-100 text-slate-600">{row.section}</span>
                              {row.space && <span className="chip bg-indigo-50 text-indigo-700">{row.space}</span>}
                              <span className="min-w-0 basis-full sm:basis-auto">{row.basis}</span>
                            </div>
                            {row.candidates.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <select
                                  value={row.choice}
                                  onChange={(e) => updateRow(row.key, { choice: parseInt(e.target.value, 10) })}
                                  className="field field-sm w-full min-w-0 sm:w-auto sm:flex-1"
                                  aria-label="Precio de referencia"
                                >
                                  <option value={-1}>Sin precio (capturarlo después)</option>
                                  {row.candidates.map((c, k) => (
                                    <option key={c.id || k} value={k}>
                                      {`${c.name} — ${formatMoney(candidateCost(c), candidateCurrency(c, currency))}/${c.uom}${
                                        c.unitCost > 0 ? '' : ' (precio de venta)'
                                      } · ${SOURCE_SHORT[c.sourceKind]}${
                                        sameUom(c.uom, row.uom) ? '' : ' · otra unidad'
                                      }${c.material === 'different' ? ' · otro material' : ''}`}
                                    </option>
                                  ))}
                                </select>
                                {cand && cand.components.length > 0 && <span className="chip bg-sky-50 text-sky-700">{cand.components.length} insumos APU</span>}
                                {cand && !sameUom(cand.uom, row.uom) && <span className="chip bg-amber-50 text-amber-700">Unidad distinta: {cand.uom}</span>}
                                {cand && cand.material === undefined && (
                                  <span className="chip bg-amber-50 text-amber-700">Cambió el nombre: busca precios otra vez</span>
                                )}
                                {cand?.material === 'different' && <span className="chip bg-amber-50 text-amber-700">Otro material</span>}
                                {(cand?.material === 'item_unknown' || cand?.material === 'ref_unknown') && (
                                  <span
                                    className="chip bg-amber-50 text-amber-700"
                                    title={cand.material === 'item_unknown' ? 'La partida no dice de qué material es' : 'La referencia no dice de qué material es'}
                                  >
                                    Confirma el material
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="text-xs text-slate-400">
                                {pricing ? 'Buscando precio en la Memoria…' : 'Sin referencia en la Memoria: se agrega sin precio.'}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {foreign.length > 0 && (
                <div className="card space-y-2 p-4">
                  <div className="text-sm font-semibold text-slate-900">Tipo de cambio</div>
                  <p className="text-xs text-slate-500">Algunos precios elegidos vienen en otra moneda; se convierten a {currency} al agregarlos.</p>
                  <div className="flex flex-wrap gap-3">
                    {foreign.map((cur) => (
                      <label key={cur} className="flex items-center gap-2 text-sm text-slate-700">
                        <span className="num">1 {cur} =</span>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          inputMode="decimal"
                          value={rates[cur] || ''}
                          onChange={(e) => setRates((prev) => ({ ...prev, [cur]: e.target.value }))}
                          className="field field-sm num w-28 text-right"
                          aria-label={`Tipo de cambio de ${cur} a ${currency}`}
                        />
                        <span className="num">{currency}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
          {phase === 'pick' && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
                Cancelar
              </button>
              <button
                type="button"
                onClick={analyze}
                disabled={!file || !kind || (kind === 'media' && !aiEnabled)}
                className="btn btn-primary btn-sm"
              >
                {kind === 'media' ? <WandSparkles className="h-3.5 w-3.5" /> : <Ruler className="h-3.5 w-3.5" />}
                {kind === 'media' ? 'Leer con IA' : 'Medir archivo'}
              </button>
            </div>
          )}
          {phase === 'busy' && <div className="text-center text-xs text-slate-500">Puedes cancelar si tarda demasiado.</div>}
          {phase === 'result' && (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <button type="button" onClick={reset} className="btn btn-ghost btn-sm">
                  <RefreshCw className="h-3.5 w-3.5" />
                  Otro archivo
                </button>
                {estimate > 0 && (
                  <span className="text-xs text-slate-500">
                    Costo directo de referencia: <strong className="num text-slate-800">{formatMoney(estimate, currency)}</strong>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select value={target} onChange={(e) => setTarget(e.target.value)} className="field field-sm min-w-0 flex-1 sm:w-56 sm:flex-none" aria-label="Sección destino">
                  <option value="auto">Secciones sugeridas</option>
                  {budget.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      Todo en: {s.title}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={apply} disabled={!selected.length || missingRate} className="btn btn-primary btn-sm">
                  Agregar {selected.length} partida{selected.length === 1 ? '' : 's'}
                </button>
              </div>
              {missingRate && <div className="text-xs text-amber-700 sm:basis-full sm:text-right">Escribe el tipo de cambio para continuar.</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function checkFileLabel(file: File): string {
  const check = checkFile(file);
  return 'error' in check ? 'No compatible' : check.label;
}

const SpacesTable: React.FC<{ spaces: TakeoffSpace[] }> = ({ spaces }) => (
  <details className="card overflow-hidden" open={spaces.length <= 12}>
    <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900">Espacios ({spaces.length})</summary>
    <div className="overflow-x-auto">
      <table className="table-clean w-full text-sm">
        <thead>
          <tr>
            <th className="text-left">Espacio</th>
            <th className="text-right">Área (m²)</th>
            <th className="text-right">Perímetro (m)</th>
            <th className="text-right">Altura (m)</th>
          </tr>
        </thead>
        <tbody>
          {spaces.map((s, i) => (
            <tr key={`${s.name}-${i}`} className="border-t border-slate-100">
              <td className="px-3 py-2">{s.name}</td>
              <td className="num px-3 py-2 text-right">{s.areaM2 != null ? fmt(s.areaM2) : '—'}</td>
              <td className="num px-3 py-2 text-right">{s.perimeterM != null ? fmt(s.perimeterM) : '—'}</td>
              <td className="num px-3 py-2 text-right">{s.heightM != null ? fmt(s.heightM) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>
);

const DetailTable: React.FC<{ table: TakeoffTable }> = ({ table }) => (
  <details className="card overflow-hidden">
    <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900">{table.title}</summary>
    <div className="max-h-72 overflow-auto">
      <table className="table-clean w-full text-sm">
        <thead>
          <tr>
            {table.columns.map((c, i) => (
              <th key={c} className={i === 0 ? 'text-left' : 'text-right'}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i} className="border-t border-slate-100">
              {r.map((cell, j) => (
                <td key={j} className={`px-3 py-2 ${j === 0 ? 'max-w-[16rem] break-words' : 'num text-right whitespace-nowrap'}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>
);
