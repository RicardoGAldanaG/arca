import { useState, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, CircleAlert, Link2, LogIn, ShieldCheck, TriangleAlert } from 'lucide-react';
import { ArcaMark, ArcaWordmark } from './ArcaMark';
import { AccessMessage, GoogleButton, useGoogleAccess, type AccessProps } from './GoogleAccess';
import { CATEGORY_META, CURRENCY_OPTIONS, computeLineItem, formatMoney, formatQty } from '../lib/pricing';
import type { LineItem } from '../types/budget';
import officeLarge from '../assets/portada/oficina-1200.webp';
import officeSmall from '../assets/portada/oficina-640.webp';
import siteLarge from '../assets/portada/obra-1200.webp';
import siteSmall from '../assets/portada/obra-640.webp';
import workshopLarge from '../assets/portada/taller-1200.webp';
import workshopSmall from '../assets/portada/taller-640.webp';
import plansLarge from '../assets/portada/planos-1200.webp';
import plansSmall from '../assets/portada/planos-640.webp';

/** El muro del ejemplo. Cifras inventadas: la página lo dice donde aparecen. */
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

const WIDE = 'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8';
/** Franja blanca entre líneas finas, para separar secciones sin cajas. */
const BAND = 'border-y border-slate-200 bg-[#fff] dark:bg-white/[0.02]';

/** Los mismos enlaces arriba y al pie. */
const LINKS = [
  { href: '#como', name: 'Cómo se trabaja' },
  { href: '#sectores', name: 'Sectores' },
  { href: '#diario', name: 'Todos los días' },
  { href: '#preguntas', name: 'Preguntas' },
];

/** Así abre cada sección: etiqueta corta, título y, si hace falta, una línea de contexto. */
function SectionTitle({ label, title, text }: { label: string; title: string; text?: string }) {
  return (
    <div>
      <p className="text-sm font-medium text-sky-700">{label}</p>
      <h2 className="mt-2 text-3xl font-semibold tracking-tight text-balance text-slate-900 sm:text-4xl">{title}</h2>
      {text && <p className="mt-3 max-w-2xl text-lg text-pretty text-slate-600">{text}</p>}
    </div>
  );
}

interface Picture {
  large: string;
  small: string;
  alt: string;
}

/** Foto en dos tamaños: el navegador baja el que su pantalla necesita. */
function Photo({ picture, sizes, first = false }: { picture: Picture; sizes: string; first?: boolean }) {
  return (
    <img
      src={picture.large}
      srcSet={`${picture.small} 640w, ${picture.large} 1200w`}
      sizes={sizes}
      width={1200}
      height={896}
      alt={picture.alt}
      loading={first ? 'eager' : 'lazy'}
      fetchPriority={first ? 'high' : 'auto'}
      decoding="async"
      className="h-full w-full object-cover"
    />
  );
}

const PHOTO_FRAME = 'overflow-hidden rounded-2xl bg-slate-100 shadow-e2 ring-1 ring-slate-900/10 dark:ring-white/10';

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

function Step({ number, title, text, children }: { number: string; title: string; text: string; children: ReactNode }) {
  return (
    <li className="card flex flex-col rounded-2xl p-6 sm:p-8">
      <h3 className="flex items-baseline gap-3 text-xl font-semibold tracking-tight text-slate-900">
        <span className="num text-sky-700">{number}</span>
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

const FACTS = [
  { title: 'Excel en 3 hojas', text: 'Cotización, desglose de cada precio y explosión de insumos.' },
  { title: `${CURRENCY_OPTIONS.length} monedas`, text: 'Pesos, dólares, euros y más, con los tipos de cambio que tú captures.' },
  { title: 'Revisiones', text: 'Congela la versión que mandaste, compárala partida por partida o regresa a ella.' },
  { title: 'Enlace para tu cliente', text: 'Vence en 7, 30 o 90 días y no enseña tus costos ni tu margen.' },
];

const EVERYDAY = [
  {
    title: 'Un catálogo que crece con tus documentos',
    text: 'Sube una cotización anterior en Excel, CSV o PDF. ARCA compara sus insumos con los de tu catálogo y tú eliges cuáles entran.',
  },
  {
    title: 'Plantillas para no empezar de cero',
    text: 'Guarda el análisis de una partida y vuelve a usarlo en el siguiente presupuesto.',
  },
  {
    title: 'Dos personas en el mismo presupuesto',
    text: 'Si alguien guardó mientras tú editabas, ARCA te avisa, te enseña las diferencias y tú eliges con cuál versión se quedan.',
  },
  {
    title: 'Toda tu cartera en una moneda',
    text: 'Suma lo cotizado en pesos, dólares o euros y mira cuánto falta por responder.',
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

const OFFICE: Picture = {
  large: officeLarge,
  small: officeSmall,
  alt: 'Una persona mide sobre un plano en su escritorio, con la laptop abierta y muestras de concreto, metal y madera',
};

const TRADES: { name: string; text: string; picture: Picture }[] = [
  {
    name: 'Construcción',
    text: 'Muros, pisos, pintura e instalaciones, por metro cuadrado, metro cúbico, metro o pieza.',
    picture: { large: siteLarge, small: siteSmall, alt: 'Edificio de concreto y acero en plena obra' },
  },
  {
    name: 'Manufactura',
    text: 'Muebles, herrería y piezas a la medida, con su material y sus horas de taller.',
    picture: { large: workshopLarge, small: workshopSmall, alt: 'Nave industrial con máquinas de control numérico y un brazo robótico' },
  },
  {
    name: 'Servicios',
    text: 'Diseño, consultoría y mantenimiento, por hora, por visita o por proyecto.',
    picture: { large: plansLarge, small: plansSmall, alt: 'Planos enrollados, un calibrador digital y muestras de piedra y aluminio' },
  },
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
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 dark:bg-transparent">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-[#fff]/90 backdrop-blur-lg dark:bg-slate-950/75">
        <div className={`${WIDE} flex h-16 items-center justify-between gap-6`}>
          <span className="flex items-center gap-2.5">
            <ArcaMark size={34} />
            <ArcaWordmark className="text-[22px] text-slate-900 dark:text-white" />
          </span>
          <nav aria-label="Secciones" className="hidden gap-7 text-sm font-medium text-slate-600 md:flex">
            {LINKS.map((link) => (
              <a key={link.href} href={link.href} className="py-2 hover:text-slate-900 dark:hover:text-white">{link.name}</a>
            ))}
          </nav>
          <button type="button" onClick={access.signIn} disabled={access.busy} className="btn btn-primary rounded-xl">
            <LogIn className="h-4 w-4" aria-hidden="true" />
            Entrar
          </button>
        </div>
        <AccessMessage access={access} className="mx-4 mb-3 sm:mx-auto sm:max-w-2xl" />
      </header>

      <main>
        <section className={`${WIDE} grid items-center gap-10 pt-10 pb-10 sm:pt-14 lg:grid-cols-2 lg:gap-16 lg:pb-12`}>
          <div>
            <p className="text-sm text-slate-600">Presupuestos · Precios unitarios · Cotizaciones</p>
            <h1 className="mt-4 text-4xl leading-[1.1] font-semibold tracking-tight text-balance text-slate-900 sm:text-5xl xl:text-[3.5rem]">
              Cotiza sabiendo de dónde sale cada precio
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-600">
              ARCA arma el análisis de precio unitario de cada partida: materiales, mano de obra, equipo, indirectos y utilidad. Tú
              decides cuánto ganas y tu cliente recibe una cotización clara.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2">
              <GoogleButton access={access} solid />
              <a
                href="#precio"
                className="group inline-flex h-12 items-center gap-2 text-[15px] font-medium text-slate-800 hover:text-slate-950 dark:hover:text-white"
              >
                Ver cómo funciona
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
              </a>
            </div>
            <p className="mt-5 flex items-center gap-1.5 text-sm text-slate-600">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              Entran las cuentas que tu administrador autorizó.
            </p>
          </div>
          <div className={`${PHOTO_FRAME} aspect-[4/3] sm:aspect-[16/9] lg:aspect-[4/3]`}>
            <Photo picture={OFFICE} sizes="(min-width: 1280px) 576px, (min-width: 1024px) 46vw, 94vw" first />
          </div>
        </section>

        <section aria-label="Lo esencial" className={`${WIDE} pb-16 lg:pb-24`}>
          <dl className="grid gap-px overflow-hidden rounded-2xl bg-[#e2e8f0] shadow-e1 ring-1 ring-[#e2e8f0] sm:grid-cols-2 lg:grid-cols-4 dark:bg-[#243247] dark:ring-[#243247]">
            {FACTS.map((fact) => (
              <div key={fact.title} className="bg-white p-6">
                <dt className="text-lg font-semibold tracking-tight text-slate-900">{fact.title}</dt>
                <dd className="mt-1.5 text-sm leading-relaxed text-slate-600">{fact.text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="precio" className={`${BAND} scroll-mt-16`}>
          <div className={`${WIDE} py-16 lg:py-24`}>
            <SectionTitle
              label="Precio unitario"
              title="Mueve los números y mira el precio"
              text="Cambia el desperdicio, los indirectos o la utilidad. El precio se calcula aquí igual que en la app."
            />
            <div className="card mt-10 grid overflow-hidden rounded-2xl lg:grid-cols-[1.45fr_1fr]">
              <div className="p-5 sm:p-8">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-xl font-semibold tracking-tight text-slate-900">{WALL.name}</h3>
                    <p className="mt-0.5 text-sm text-slate-600">Qué lleva un metro cuadrado</p>
                  </div>
                  <span className="chip bg-amber-50 text-xs text-amber-900">Ejemplo</span>
                </div>
                <ul className="mt-5 divide-y divide-slate-100 border-y border-slate-100">
                  {wall.components.map((c) => (
                    <li key={c.id} className="flex items-baseline justify-between gap-4 py-3">
                      <span className="min-w-0">
                        <span className="flex items-baseline gap-2 text-[15px] font-medium text-slate-900">
                          <span className={`h-2 w-2 shrink-0 -translate-y-px rounded-full ${CATEGORY_META[c.category].bar}`} aria-hidden="true" />
                          {c.name}
                        </span>
                        <span className="block pl-4 text-xs text-slate-600">
                          {CATEGORY_META[c.category].short} · {formatQty(c.quantity)} {c.uom} × {mxn(c.unitCost)}
                          {c.wastePct > 0 && ` + ${c.wastePct}% de desperdicio`}
                        </span>
                      </span>
                      <span className="num shrink-0 text-[15px] font-semibold text-slate-900">{mxn(c.totalCost)}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-6 grid gap-x-8 gap-y-2 sm:grid-cols-3">
                  <Slider label="Desperdicio" value={waste} max={30} onChange={setWaste} />
                  <Slider label="Indirectos" value={overhead} max={30} onChange={setOverhead} />
                  <Slider label="Utilidad" value={profit} max={50} onChange={setProfit} />
                </div>
              </div>

              <div className="panel-dark flex flex-col justify-between gap-8 rounded-none p-6 sm:p-8">
                <p>
                  <span className="block text-sm text-slate-300">Precio por m²</span>
                  <span className="num mt-1 block text-4xl font-semibold tracking-tight sm:text-5xl" aria-live="polite">{mxn(unitPrice)}</span>
                </p>
                <div>
                  <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                    {parts.map((p) => (
                      <span key={p.label} className={p.color} style={{ width: `${(p.value / unitPrice) * 100}%` }} />
                    ))}
                  </div>
                  <dl className="mt-5 space-y-2 text-sm">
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
            </div>
          </div>
        </section>

        <section id="como" className={`${WIDE} scroll-mt-16 py-16 lg:py-24`}>
          <SectionTitle
            label="Cómo se trabaja"
            title="Un muro, del plano a la cotización"
            text="Así avanza una partida en ARCA. Las cifras y los nombres son de ejemplo, y el precio es el que dejaste arriba."
          />
          <ol className="mt-10 grid gap-5 lg:grid-cols-2">
            <Step
              number="01"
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
              number="02"
              title="Ponle precio"
              text="Toma los insumos de tu catálogo o parte de una plantilla. La Memoria te enseña a cuánto cobraste trabajos parecidos, con el mismo material y la misma unidad."
            >
              <div className="tile p-5">
                <p className="text-xs font-medium text-slate-600">Muro de tablaroca, en tus trabajos anteriores</p>
                <ul className="mt-1 divide-y divide-slate-100">
                  <Row value="$598.00 / m²">Local comercial, marzo</Row>
                  <Row value="$631.50 / m²">Oficina en planta alta, agosto</Row>
                  <Row value={`${mxn(unitPrice)} / m²`}>
                    <span className="font-medium text-slate-900">Este presupuesto</span>
                  </Row>
                </ul>
              </div>
            </Step>
            <Step
              number="03"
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
              number="04"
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

        <section id="sectores" className={`${BAND} scroll-mt-16`}>
          <div className={`${WIDE} py-16 lg:py-24`}>
            <SectionTitle label="Sectores" title="Sirve para obra, fabricación y servicios" />
            <ul className="mt-10 grid gap-10 md:grid-cols-3 md:gap-6 lg:gap-8">
              {TRADES.map((trade) => (
                <li key={trade.name}>
                  <div className={`${PHOTO_FRAME} aspect-[4/3]`}>
                    <Photo picture={trade.picture} sizes="(min-width: 1280px) 384px, (min-width: 768px) 31vw, 94vw" />
                  </div>
                  <h3 className="mt-5 text-xl font-semibold tracking-tight text-slate-900">{trade.name}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-slate-600">{trade.text}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="diario" className={`${WIDE} scroll-mt-16 py-16 lg:py-24`}>
          <SectionTitle label="Más herramientas" title="Para el trabajo de todos los días" />
          <dl className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {EVERYDAY.map((f) => (
              <div key={f.title} className="border-t border-slate-300 pt-5">
                <dt className="text-lg font-semibold tracking-tight text-slate-900">{f.title}</dt>
                <dd className="mt-2 text-[15px] leading-relaxed text-slate-600">{f.text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="preguntas" className={`${BAND} scroll-mt-16`}>
          <div className={`${WIDE} grid gap-x-16 gap-y-8 py-16 lg:grid-cols-[1fr_1.7fr] lg:py-24`}>
            <SectionTitle label="Preguntas frecuentes" title="Antes de empezar" />
            <div className="divide-y divide-slate-200 border-y border-slate-200 dark:divide-slate-700/60">
              {QUESTIONS.map((item) => (
                <details key={item.q} className="group">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-lg py-5 text-base font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
                    {item.q}
                    <ChevronDown className="h-5 w-5 shrink-0 text-slate-400 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                  </summary>
                  <p className="max-w-prose pb-6 text-[15px] leading-relaxed text-slate-600">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="panel-dark rounded-none shadow-none">
          <div className={`${WIDE} flex flex-col items-start gap-8 py-16 md:flex-row md:items-center md:justify-between lg:py-20`}>
            <div>
              <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">Haz tu próxima cotización en ARCA</h2>
              <p className="mt-3 max-w-xl text-lg text-pretty text-slate-300">
                Entra con Google y empieza en blanco, con una plantilla o desde un plano.
              </p>
            </div>
            <GoogleButton access={access} solid />
          </div>
        </section>
      </main>

      <footer className="bg-[#fff] text-sm text-slate-600 dark:bg-transparent">
        <div className={`${WIDE} flex flex-col items-center gap-x-8 gap-y-3 py-8 md:flex-row md:justify-between`}>
          <span className="flex items-center gap-2">
            <ArcaMark size={28} />
            <ArcaWordmark className="text-lg text-slate-900 dark:text-white" />
          </span>
          <nav aria-label="Secciones, al pie" className="flex flex-wrap justify-center gap-x-6">
            {LINKS.map((link) => (
              <a key={link.href} href={link.href} className="py-2.5 hover:text-slate-900 dark:hover:text-white">{link.name}</a>
            ))}
          </nav>
          <p>© {new Date().getFullYear()} ARCA</p>
        </div>
      </footer>
    </div>
  );
}
