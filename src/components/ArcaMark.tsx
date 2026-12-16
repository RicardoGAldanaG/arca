/** Isotipo de ARCA: un arco sobre una tecla en relieve con degradado sky. */
export function ArcaMark({ size = 36 }: { size?: number }) {
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center rounded-xl"
      style={{
        width: size,
        height: size,
        background: 'linear-gradient(180deg, #7dd3fc 0%, #0ea5e9 100%)',
        boxShadow:
          'inset 0 1px 0 rgb(255 255 255 / 0.6), 0 0 0 1px rgb(2 132 199 / 0.5), 0 8px 18px -8px rgb(14 165 233 / 0.8)',
      }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width={size * 0.58} height={size * 0.58} fill="none">
        <path
          d="M4 20V12a8 8 0 0 1 16 0v8"
          stroke="#0f172a"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <path d="M9.5 20v-6.5a2.5 2.5 0 0 1 5 0V20" stroke="#0f172a" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </span>
  );
}

/*
 * Logotipo textual dibujado con la geometría del isotipo: trazo de grosor constante (5 u),
 * terminales y uniones redondeadas como el arco del isotipo, y arcos de medio punto.
 * Altura de mayúscula: 24 u; los trazos se dibujan 2.5 u hacia dentro para no salirse de la caja.
 */
const STROKE = 5;

const GLYPHS: Record<'A' | 'R' | 'C', { width: number; d: string }> = {
  // Arco de medio punto sobre dos pilares, con travesaño
  A: { width: 20, d: 'M2.5 21.5V10a7.5 7.5 0 0 1 15 0v11.5M2.5 15.5h15' },
  // Fuste, panza semicircular y pierna diagonal
  R: { width: 19, d: 'M2.5 21.5V2.5h7a5 5 0 0 1 0 10h-7M10 12.5l6.5 9' },
  // Círculo abierto a la derecha
  C: { width: 22, d: 'M18.2 5.3A9.5 9.5 0 1 0 18.2 18.7' },
};

function Glyph({ ch }: { ch: keyof typeof GLYPHS }) {
  const g = GLYPHS[ch];
  return (
    <svg viewBox={`0 0 ${g.width} 24`} className="block h-[0.72em] w-auto overflow-visible" fill="none" aria-hidden="true">
      <path d={g.d} stroke="currentColor" strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Logotipo "ARCA" completo con las letras dibujadas en la misma geometría que el isotipo. */
export function ArcaWordmark({ className = '' }: { className?: string }) {
  return (
    <span role="img" aria-label="ARCA" className={`inline-flex items-baseline gap-[0.13em] leading-none ${className}`}>
      <Glyph ch="A" />
      <Glyph ch="R" />
      <Glyph ch="C" />
      <Glyph ch="A" />
    </span>
  );
}
