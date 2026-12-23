import { useCallback, useRef, useState } from 'react';
import { api } from './api';
import { NO_RATES, missingRates } from './currency';
import type { FxRates } from '../types/revisions';

/** Tipos de cambio que hay que pedirle a la persona para poder seguir. */
export interface RateQuestion {
  missing: string[];
  onSave: (rates: Record<string, number>) => Promise<void>;
  onCancel: () => void;
}

/** Tipos de cambio del equipo, los mismos en toda la pantalla. Si al convertir falta uno, se pide en ese momento. */
export function useRates() {
  /** null mientras cargan por primera vez. */
  const [fx, setFx] = useState<FxRates | null>(null);
  const [error, setError] = useState('');
  const [question, setQuestion] = useState<RateQuestion | null>(null);
  const live = useRef(NO_RATES);

  const keep = useCallback((next: FxRates) => {
    live.current = next;
    setFx(next);
    setError('');
    return next;
  }, []);

  const refresh = useCallback(async () => {
    try {
      return keep(await api.fxRates());
    } catch (err) {
      setFx(live.current);
      setError(err instanceof Error && err.message ? err.message : 'No se pudieron cargar los tipos de cambio.');
      return live.current;
    }
  }, [keep]);

  /** Cambia solo las monedas que recibe; null quita la moneda. */
  const save = useCallback(async (rates: Record<string, number | null>) => keep(await api.saveFxRates(rates)), [keep]);

  /**
   * Los tipos de cambio para convertir entre esas monedas. Si falta alguno mira si el equipo ya lo puso y, si no, lo pide
   * y lo guarda. Null si la persona cancela: entonces no hay que agregar nada.
   */
  const ready = useCallback(
    async (...codes: string[]): Promise<FxRates | null> => {
      const known = missingRates(codes, live.current).length ? await refresh() : live.current;
      const missing = missingRates(codes, known);
      if (!missing.length) return known;
      return new Promise((resolve) => {
        const close = (answer: FxRates | null) => {
          setQuestion(null);
          resolve(answer);
        };
        setQuestion({ missing, onSave: async (rates) => close(await save(rates)), onCancel: () => close(null) });
      });
    },
    [refresh, save]
  );

  return { fx: fx ?? NO_RATES, loading: fx === null, error, question, refresh, save, ready };
}

export type Rates = ReturnType<typeof useRates>;
