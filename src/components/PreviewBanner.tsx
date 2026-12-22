import { useEffect, useState } from 'react';
import { Eye } from 'lucide-react';
import { READ_ONLY_EVENT } from '../lib/api';

/** Vista previa de AI Studio: recuerda que los datos son reales y avisa cuando un cambio no se guardó. */
export function PreviewBanner() {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const onReadOnly = () => {
      setBlocked(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setBlocked(false), 4500);
    };
    window.addEventListener(READ_ONLY_EVENT, onReadOnly);
    return () => {
      window.removeEventListener(READ_ONLY_EVENT, onReadOnly);
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <>
      <div className="bg-amber-300 text-amber-950">
        <div className="mx-auto flex max-w-[1440px] items-center gap-2 px-5 py-1.5 text-xs font-medium sm:px-8">
          <Eye className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Vista previa de AI Studio · datos reales en solo lectura</span>
        </div>
      </div>
      {blocked && (
        <div
          role="alert"
          className="fixed left-1/2 top-3 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rounded-2xl bg-amber-300 px-4 py-3 text-center text-sm font-medium text-amber-950 shadow-lg"
        >
          No se guardó: en la vista previa solo se consulta. Haz los cambios en el sitio publicado.
        </div>
      )}
    </>
  );
}
