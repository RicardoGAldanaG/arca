import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, CircleAlert, Link2, ShieldCheck, TriangleAlert } from 'lucide-react';
import { ArcaMark, ArcaWordmark } from './ArcaMark';
import { AccessMessage, GoogleButton, useGoogleAccess, type AccessProps } from './GoogleAccess';
import { CATEGORY_META, computeLineItem, formatMoney, formatQty } from '../lib/pricing';
import type { LineItem } from '../types/budget';

/** El muro que acompaña toda la página. Cifras inventadas: la página lo dice donde aparecen. */
const WALL: LineItem = {
  id: 'muro',
  code: 'MUR-01',
  name: 'Muro de tablaroca a dos caras',
  description: '',
  uom: 'm2',
  quantity: 25.11,
  itemType: 'upa',
  components: [
    { id: 'panel', category: 'material', code: '', name: 'Panel de yeso de 1/2"', uom: 'hoja', quantity: 0.7, wastePct: 8, unitCost: 235 },
    { id: 'perfil', category: 'material', code: '', name: 'Perfiles, tornillos y pasta', uom: 'juego', quantity: 1, wastePct: 0, unitCost: 104 },
    { id: 'cuadrilla', category: 'labor', code: '', name: 'Cuadrilla de tablaroca', uom: 'jornada', quantity: 0.1, wastePct: 0, unitCost: 1650 },
    { id: 'andamio', category: 'equipment', code: '', name: 'Andamio y herramienta', uom: 'día', quantity: 0.1, wastePct: 0, unitCost: 140 },
  ],
};
const CONTINGENCY_PCT = 3;

const mxn = (value: number) => formatMoney(value, 'MXN');
const cents = (value: number) => Math.round(value * 100) / 100;

function Slider({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (value: number) => void }) {
  return (
    <label className="grid grid-cols-[1fr_auto] items-center gap-x-3 text-sm">
      <span className="text-slate-600">{label}</span>
      <span className="num font-semibold text-slate-900">{value}%</span>
      <input
        type="range"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="col-span-2 h-7 w-full cursor-pointer accent-sky-600"
      />
    </label>
  );
}

/** Plano a escala: 8.20 × 5.90 m, 40 unidades por metro. Los muros interiores suman 9.30 m. */
function Plan() {
  return (
    <svg viewBox="-40 -36 374 278" className="h-auto w-full max-w-72" role="img" aria-label="Plano de un consultorio de 8.20 por 5.90 metros con los muros interiores resaltados">
      <g className="fill-none stroke-slate-400 dark:stroke-slate-500" strokeWidth="1">
        <path d="M0 -14H328M0 -19v10M328 -19v10M-14 0V236M-19 0h10M-19 236h10" />
        <path d="M192 90a36 36 0 0 1 -36 -36M192 186a36 36 0 0 1 -36 -36" strokeDasharray="3 3" />
        <path d="M192 54h-36M192 150h-36" />
      </g>
      <rect width="328" height="236" className="fill-none stroke-slate-500 dark:stroke-slate-400" strokeWidth="6" />
      <path d="M192 3V54M192 90V150M192 186V233M192 120H325" className="fill-none stroke-sky-500" strokeWidth="7" />
      <g className="fill-slate-600 text-[17px] font-medium dark:fill-slate-300" textAnchor="middle">
        <text x="164" y="-21">8.20 m</text>
        <text transform="translate(-22 118) rotate(-90)">5.90 m</text>
        <text x="76" y="122">Recepción</text>
        <text x="260" y="66">Consultorio 1</text>
        <text x="260" y="196">Consultorio 2</text>
      </g>
    </svg>
  );
}

function Step({ number, title, text, children }: { number: number; title: string; text: string; children: ReactNode }) {
  return (
    <li className="card flex flex-col p-6 sm:p-8">
      <h3 className="flex items-baseline gap-3 text-xl font-bold tracking-tight text-slate-900">
        <span className="text-sky-700">{number}</span>
        {title}
      </h3>
      <p className="mt-2 max-w-prose text-[15px] leading-relaxed text-slate-600">{text}</p>
      <div className="mt-6 flex flex-1 flex-col justify-end">{children}</div>
    </li>
  );
}

/** Renglón de los recortes de pantalla: concepto a la izquierda y cifra a la derecha. */
function Row({ children, value }: { children: ReactNode; value?: string }) {
  return (
    <li className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
      <span className="flex min-w-0 items-baseline gap-2 text-slate-700">{children}</span>
      {value && <span className="num shrink-0 font-semibold text-slate-900">{value}</span>}
    </li>
  );
}

const EVERYDAY = [
  {
    title: 'Dos personas en el mismo presupuesto',
    text: 'Si alguien guardó mientras tú editabas, ARCA te avisa, te enseña las diferencias y tú eliges con cuál versión se quedan.',
  },
  {
    title: 'Revisiones que no se pierden',
    text: 'Congela la versión que mandaste. Después puedes compararla partida por partida con la actual, o regresar a ella.',
  },
  {
    title: 'Toda tu cartera en una moneda',
    text: 'Suma lo cotizado en pesos, dólares o euros con los tipos de cambio que tú captures, y mira cuánto falta por responder.',
  },
  {
    title: 'Excel cuando lo necesites',
    text: 'Exporta el presupuesto completo con el análisis de cada partida. También lee cotizaciones anteriores en Excel, CSV o PDF.',
  },
  {
    title: 'Conversor de unidades',
    text: 'Pasa medidas y precios de un sistema a otro sin salir de la app, por ejemplo de pesos por pie cuadrado a pesos por metro cuadrado.',
  },
  {
    title: 'En la computadora y en el celular',
    text: 'Se abre en el navegador, sin instalar nada. Tiene tema claro y oscuro.',
  },
];

const TRADES = [
  { name: 'Construcción', text: 'Muros, pisos, pintura e instalaciones, por metro cuadrado, metro cúbico, metro o pieza.' },
  { name: 'Manufactura', text: 'Muebles, herrería y piezas a la medida, con su material y sus horas de taller.' },
  { name: 'Servicios', text: 'Diseño, consultoría y mantenimiento, por hora, por visita o por proyecto.' },
];

const QUESTIONS = [
  {
    q: '¿Quién puede entrar?',
    a: 'Solo las cuentas de Google que un administrador agregó a la lista. Si la tuya no está, pídele acceso a quien administra ARCA en tu empresa.',
  },
  {
    q: '¿Mi cliente necesita una cuenta?',
    a: 'No. Abre el enlace en su navegador y ve la cotización. Tú eliges si vence en 7, 30 o 90 días, y puedes desactivarlo cuando quieras.',
  },
  {
    q: '¿Qué ve mi cliente?',
    a: 'Las partidas con su cantidad, precio e importe, el total y las condiciones. No ve tus costos, tu margen ni tus notas internas.',
  },
  {
    q: '¿La inteligencia artificial pone los precios?',
    a: 'No. Los precios sugeridos salen de tu catálogo y de tus trabajos anteriores. La inteligencia artificial lee planos, fotos y cotizaciones, y da una opinión cuando la pides. Nada entra al presupuesto sin que tú lo aceptes.',
  },
  {
    q: '¿Qué archivos lee para medir?',
    a: 'Planos en PDF, imagen o DXF, y modelos IFC, glTF, OBJ, STL, DAE, FBX y PLY. Los de AutoCAD (.dwg), SketchUp (.skp) y Revit (.rvt) primero se exportan a uno de esos formatos.',
  },
  {
    q: '¿Dónde quedan mis datos?',
    a: 'En el servidor de ARCA, con un respaldo diario. La inteligencia artificial es Gemini, de Google: recibe información solo cuando la usas, y la pantalla te dice qué se manda.',
  },
];

/** Portada para quien llega sin sesión: qué hace ARCA, con un ejemplo que se puede mover. */
export default function Landing({ firebase, onLoggedIn }: AccessProps) {
  const access = useGoogleAccess({ firebase, onLoggedIn });
  const [waste, setWaste] = useState(8);
  const [overhead, setOverhead] = useState(12);
  const [profit, setProfit] = useState(20);

  const wall = computeLineItem(
    { ...WALL, components: WALL.components.map((c) => (c.id === 'panel' ? { ...c, wastePct: waste } : c)) },
    { overheadPct: overhead, contingencyPct: CONTINGENCY_PCT, profitPct: profit, pricingMode: 'markup' }
  );
  // En centavos cerrados, para que el desglose que se ve sume exactamente el precio.
  const unitPrice = cents(wall.computed.unitPrice);
  const direct = cents(wall.computed.directUnitCost);
  const indirect = cents(wall.computed.overheadAmount + wall.computed.contingencyAmount);
  const parts = [
    { label: 'Costo directo', value: direct, color: 'bg-sky-500' },
    { label: 'Indirectos e imprevistos', value: indirect, color: 'bg-indigo-500' },
    { label: 'Utilidad', value: unitPrice - direct - indirect, color: 'bg-emerald-500' },
  ];

  return (
    <div className="min-h-screen text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/80 backdrop-blur-lg dark:bg-slate-950/75">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
          <span className="flex items-center gap-2.5">
            <ArcaMark size={34} />
            <ArcaWordmark className="text-[22px] text-slate-900 dark:text-white" />
          </span>
          <nav aria-label="Secciones" className="ml-auto hidden gap-6 text-sm font-medium text-slate-600 md:flex">
            <a href="#como" className="hover:text-slate-900 dark:hover:text-white">Cómo se trabaja</a>
            <a href="#diario" className="hover:text-slate-900 dark:hover:text-white">Todos los días</a>
            <a href="#preguntas" className="hover:text-slate-900 dark:hover:text-white">Preguntas</a>
          </nav>
          <button type="button" onClick={access.signIn} disabled={access.busy} className="btn btn-primary ml-auto md:ml-0">
            Entrar
          </button>
        </div>
        <AccessMessage access={access} className="mx-4 mb-3 sm:mx-auto sm:max-w-2xl" />
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 pt-12 pb-16 sm:px-6 lg:grid-cols-[1fr_1.05fr] lg:gap-14 lg:pt-20 lg:pb-24">
          <div>
            <h1 className="text-4xl leading-[1.08] font-bold tracking-tight text-balance text-slate-900 sm:text-5xl lg:text-6xl">
              Cotiza sabiendo de dónde sale cada precio
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-600">
              ARCA arma el análisis de precio unitario de cada partida: materiales, mano de obra, equipo, indirectos y utilidad. Tú
              decides cuánto ganas y tu cliente recibe una cotización clara.
            </p>
            <GoogleButton access={access} className="mt-8 px-7" />
            <p className="mt-4 flex items-center gap-1.5 text-sm text-slate-600">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              Entran las cuentas que tu administrador autorizó.
            </p>
          </div>

          <div className="card p-5 sm:p-7">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold tracking-tight text-slate-900">{WALL.name}</h2>
                <p className="mt-0.5 text-sm text-slate-600">Qué lleva un metro cuadrado</p>
              </div>
              <span className="chip bg-amber-50 text-amber-900">Ejemplo</span>
            </div>
            <ul className="mt-4 divide-y divide-slate-100 border-y border-slate-100">
              {wall.components.map((c) => (
                <li key={c.id} className="flex items-baseline justify-between gap-4 py-2.5">
                  <span className="min-w-0">
                    <span className="flex items-baseline gap-2 text-sm font-medium text-slate-900">
                      <span className={`h-2 w-2 shrink-0 -translate-y-px rounded-full ${CATEGORY_META[c.category].bar}`} aria-hidden="true" />
                      {c.name}
                    </span>
                    <span className="block pl-4 text-xs text-slate-600">
                      {CATEGORY_META[c.category].short} · {formatQty(c.quantity)} {c.uom} × {mxn(c.unitCost)}
                      {c.wastePct > 0 && ` + ${c.wastePct}% de desperdicio`}
                    </span>
                  </span>
                  <span className="num shrink-0 text-sm font-semibold text-slate-900">{mxn(c.totalCost)}</span>
                </li>
              ))}
            </ul>

            <div className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-3">
              <Slider label="Desperdicio" value={waste} max={30} onChange={setWaste} />
              <Slider label="Indirectos" value={overhead} max={30} onChange={setOverhead} />
              <Slider label="Utilidad" value={profit} max={50} onChange={setProfit} />
            </div>

            <div className="panel-dark mt-4 p-5">
              <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="text-sm text-slate-300">Precio por m²</span>
                <span className="text-3xl font-bold tracking-tight sm:text-4xl" aria-live="polite">{mxn(unitPrice)}</span>
              </p>
              <div className="mt-4 flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                {parts.map((p) => (
                  <span key={p.label} className={p.color} style={{ width: `${(p.value / unitPrice) * 100}%` }} />
                ))}
              </div>
              <dl className="mt-4 space-y-1.5 text-sm">
                {parts.map((p) => (
                  <div key={p.label} className="flex items-baseline justify-between gap-4">
                    <dt className="flex items-baseline gap-2 text-slate-300">
                      <span className={`h-2 w-2 shrink-0 -translate-y-px rounded-full ${p.color}`} aria-hidden="true" />
                      {p.label}
                    </dt>
                    <dd className="num font-medium">{mxn(p.value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section id="como" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 lg:py-20">
          <h2 className="text-3xl font-bold tracking-tight text-balance text-slate-900 sm:text-4xl">Un muro, del plano a la cotización</h2>
          <p className="mt-3 max-w-2xl text-lg text-slate-600">
            Así avanza una partida en ARCA. Las cifras y los nombres son de ejemplo, y el precio es el que dejaste arriba.
          </p>
          <ol className="mt-10 grid gap-5 lg:grid-cols-2">
            <Step
              number={1}
              title="Mide"
              text="Sube el plano, una foto o el modelo 3D. ARCA propone las partidas con sus cantidades y tú eliges cuáles entran."
            >
              <div className="tile grid items-center gap-x-5 gap-y-4 p-5 sm:grid-cols-2">
                <Plan />
                <ul className="divide-y divide-slate-100">
                  {[
                    ['Muros interiores', `${WALL.quantity} m²`],
                    ['Piso', '48.38 m²'],
                    ['Puertas', '2 pza'],
                  ].map(([name, amount]) => (
                    <Row key={name} value={amount}>
                      <Check className="h-4 w-4 shrink-0 translate-y-0.5 text-sky-600" aria-hidden="true" />
                      {name}
                    </Row>
                  ))}
                </ul>
              </div>
            </Step>
            <Step
              number={2}
              title="Ponle precio"
              text="Toma los insumos de tu catálogo o parte de una plantilla. La Memoria te enseña a cuánto cobraste trabajos parecidos, con el mismo material y la misma unidad."
            >
              <div className="tile p-5">
                <p className="text-xs font-medium text-slate-600">Muro de tablaroca, en tus trabajos anteriores</p>
                <ul className="mt-1 divide-y divide-slate-100">
                  <Row value="$598.00 / m²">Local comercial, marzo</Row>
                  <Row value="$631.50 / m²">Oficina en planta alta, agosto</Row>
                </ul>
              </div>
            </Step>
            <Step
              number={3}
              title="Revísalo"
              text="La auditoría marca lo que conviene corregir antes de mandar la cotización: partidas en cero, conceptos repetidos, precios viejos y trabajos por debajo de tu costo."
            >
              <ul className="tile divide-y divide-slate-100 px-5 py-2">
                <Row>
                  <CircleAlert className="h-4 w-4 shrink-0 translate-y-0.5 text-rose-700" aria-hidden="true" />
                  El zoclo no tiene cantidad y se cotiza en cero.
                </Row>
                <Row>
                  <TriangleAlert className="h-4 w-4 shrink-0 translate-y-0.5 text-amber-700" aria-hidden="true" />
                  Panel de yeso: aquí $235.00, en el catálogo $248.00.
                </Row>
              </ul>
            </Step>
            <Step
              number={4}
              title="Mándalo"
              text="Tu cliente abre un enlace de solo lectura, o recibe el PDF. Ve lo que le cobras; tus costos y tu margen se quedan contigo."
            >
              <ul className="tile divide-y divide-slate-100 px-5 py-2">
                <Row value={mxn(unitPrice * WALL.quantity)}>
                  <span>
                    <span className="block font-medium text-slate-900">{WALL.name}</span>
                    <span className="num text-xs text-slate-600">
                      {WALL.quantity} m² × {mxn(unitPrice)}
                    </span>
                  </span>
                </Row>
                <Row>
                  <Link2 className="h-4 w-4 shrink-0 translate-y-0.5 text-sky-600" aria-hidden="true" />
                  Enlace activo, vence en 30 días
                </Row>
              </ul>
            </Step>
          </ol>
        </section>

        <section id="diario" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14 sm:px-6 lg:py-20">
          <h2 className="text-3xl font-bold tracking-tight text-balance text-slate-900 sm:text-4xl">Para el trabajo de todos los días</h2>
          <dl className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {EVERYDAY.map((f) => (
              <div key={f.title} className="border-t border-slate-300 pt-5">
                <dt className="text-lg font-semibold tracking-tight text-slate-900">{f.title}</dt>
                <dd className="mt-2 text-[15px] leading-relaxed text-slate-600">{f.text}</dd>
              </div>
            ))}
          </dl>
          <div className="card mt-14 p-6 sm:p-8">
            <h3 className="text-xl font-bold tracking-tight text-slate-900">Sirve para obra, fabricación y servicios</h3>
            <dl className="mt-5 grid gap-6 sm:grid-cols-3 sm:gap-10">
              {TRADES.map((t) => (
                <div key={t.name}>
                  <dt className="font-semibold text-slate-900">{t.name}</dt>
                  <dd className="mt-1 text-[15px] leading-relaxed text-slate-600">{t.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section id="preguntas" className="mx-auto max-w-3xl scroll-mt-20 px-4 py-14 sm:px-6 lg:py-20">
          <h2 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Preguntas</h2>
          <div className="card mt-8 divide-y divide-slate-100 px-5 sm:px-7">
            {QUESTIONS.map((item) => (
              <details key={item.q} className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-lg py-4 text-base font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
                  {item.q}
                  <ChevronDown className="h-5 w-5 shrink-0 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
                </summary>
                <p className="pb-5 text-[15px] leading-relaxed text-slate-600">{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 pt-4 pb-16 sm:px-6 lg:pb-24">
          <div className="panel-dark flex flex-col items-start gap-6 p-8 sm:p-12 md:flex-row md:items-center md:justify-between">
            <h2 className="max-w-lg text-3xl font-bold tracking-tight text-balance sm:text-4xl">Haz tu próxima cotización en ARCA</h2>
            <GoogleButton access={access} className="px-7" />
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 px-4 py-8 text-center text-sm text-slate-600">
        ARCA · Presupuestos, análisis de precios unitarios y cotizaciones
      </footer>
    </div>
  );
}
