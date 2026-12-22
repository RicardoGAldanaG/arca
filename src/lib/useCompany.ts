import { useCallback, useEffect, useRef, useState } from 'react';
import { PREVIEW_MODE, api } from './api';
import type { CompanyProfile } from '../types/budget';

/** Lo que se ve mientras nadie captura los datos reales. */
const SAMPLE: CompanyProfile = {
  name: 'ARCA Ingeniería y Costos',
  tagline: 'Análisis de Precios Unitarios, Presupuestos y Cotizaciones',
  address: 'Av. Comercio 100, Piso 4',
  email: 'cotizaciones@arca.ejemplo',
  phone: '+52 (55) 1234-8900',
  taxId: 'RFC-UFL260101',
};
const SAMPLE_NAMES = ['', SAMPLE.name, 'UnitFlow Ingeniería y Costos'];

/** Antes cada navegador guardaba su propia copia. */
const BROWSER_KEYS = ['arca_company_es', 'unitflow_company_es'];
const SAVE_DELAY_MS = 600;

const isSample = (company: CompanyProfile) => SAMPLE_NAMES.includes(company.name.trim());

function fromBrowser(): CompanyProfile | null {
  try {
    const saved = BROWSER_KEYS.map((key) => localStorage.getItem(key)).find(Boolean);
    const company = { ...SAMPLE, ...(saved ? JSON.parse(saved) : {}) } as CompanyProfile;
    return isSample(company) ? null : company;
  } catch {
    return null;
  }
}

/** Datos de la empresa que salen en las cotizaciones y en los enlaces: los mismos para todo el equipo. */
export function useCompany(notify: (message: string) => void) {
  const [company, setCompany] = useState<CompanyProfile>(() => fromBrowser() ?? SAMPLE);
  /** Hay algo escrito aquí que aún no llega al servidor. */
  const pending = useRef<number | undefined>(undefined);

  const save = useCallback(
    async (next: CompanyProfile) => {
      try {
        await api.saveCompany(next);
      } catch (err) {
        notify(`No se guardaron los datos de la empresa: ${err instanceof Error ? err.message : 'inténtalo de nuevo.'}`);
      }
    },
    [notify]
  );

  /** Trae los datos guardados. Si nadie los ha guardado y este navegador los tenía, los comparte con el equipo. */
  const refresh = useCallback(async () => {
    let saved: CompanyProfile | null;
    try {
      saved = await api.company();
    } catch {
      return;
    }
    if (pending.current !== undefined) return;
    const mine = fromBrowser();
    if (saved) setCompany(saved);
    else if (mine && !PREVIEW_MODE) await save(mine);
  }, [save]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const update = (next: CompanyProfile) => {
    setCompany(next);
    if (PREVIEW_MODE) return;
    window.clearTimeout(pending.current);
    const timer = window.setTimeout(async () => {
      await save(next);
      if (pending.current === timer) pending.current = undefined;
    }, SAVE_DELAY_MS);
    pending.current = timer;
  };

  return { company, sampleCompany: isSample(company), updateCompany: update, refreshCompany: refresh };
}
