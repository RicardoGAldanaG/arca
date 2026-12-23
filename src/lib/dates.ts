const DAY_MS = 86_400_000;

/**
 * La fecha de aquí, «2026-12-31», con los días que se le sumen. toISOString() daría la de Londres: después de las seis de
 * la tarde, la de mañana.
 */
export function localDay(plusDays = 0, now = new Date()): string {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + plusDays);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** Días que van de una fecha «2026-12-31» a otra; NaN si alguna no es válida. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** «hoy a las 10:42», «ayer a las 18:03» o «12 dic 2026, 9:15». Vacío si la fecha no es válida. */
export function formatWhen(iso: string | null | undefined, now = new Date()): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const time = date.toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit', hour12: false });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= startOfToday && date.getTime() < startOfToday + DAY_MS) return `hoy a las ${time}`;
  if (date.getTime() >= startOfToday - DAY_MS && date.getTime() < startOfToday) return `ayer a las ${time}`;
  return `${formatDay(iso)}, ${time}`;
}

/** «12 dic 2026». Una fecha sin hora («2026-12-12») se toma como ese día aquí, no como medianoche en Londres. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });
}
