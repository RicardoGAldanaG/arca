import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  ChartPie,
  FileSpreadsheet,
  Layers,
  Moon,
  Plus,
  Ruler,
  Search,
  Sun,
  Trash2,
  Users,
} from 'lucide-react';
import { ArcaMark, ArcaWordmark } from './components/ArcaMark';
import { AuditModal, type ItemRef } from './components/AuditModal';
import { BudgetEditor, type BudgetDialog } from './components/BudgetEditor';
import { CatalogManager } from './components/CatalogManager';
import { ConflictDialog } from './components/ConflictDialog';
import { HistoricalMemory } from './components/HistoricalMemory';
import { IntakeModal } from './components/IntakeModal';
import { Portfolio } from './components/Portfolio';
import { QuotePreview, type QuoteTab } from './components/QuotePreview';
import { RatePrompt } from './components/RatePrompt';
import { RevisionsModal } from './components/RevisionsModal';
import { ShareModal } from './components/ShareModal';
import { TemplatesManager } from './components/TemplatesManager';
import { UnitConverter } from './components/UnitConverter';
import { UserMenu } from './components/UserMenu';
import { PREVIEW_MODE, api } from './lib/api';
import { currencyOf, describeConversion } from './lib/currency';
import { daysBetween, localDay } from './lib/dates';
import { computeBudget, formatMoney, uid } from './lib/pricing';
import { addItem, itemFromMatch, itemFromTemplate } from './lib/references';
import { useBudgets } from './lib/useBudgets';
import { useCompany } from './lib/useCompany';
import { useRates } from './lib/useRates';
import type {
  Budget,
  CatalogResource,
  ComputedBudget,
  DomainType,
  ExtractedDoc,
  LineItem,
  MemoryMatch,
  UpaTemplate,
} from './types/budget';
import type { CatalogFix } from './types/audit';
import type { AuthUser } from './types/auth';
import type { FxRates } from './types/revisions';

const THEME_KEY = 'arca_theme';

const DOMAIN_LABELS: Record<DomainType, string> = {
  construction: 'Construcción',
  manufacturing: 'Manufactura',
  services: 'Servicios',
  general: 'General',
};

type NavView = 'budgets' | 'portfolio' | 'catalog' | 'templates' | 'memory' | 'converter';

/** El presupuesto con el costo del catálogo en los insumos indicados. */
function applyCatalogPrices(b: Budget, fixes: CatalogFix[]): Budget {
  const listed = new Map(fixes.map((f) => [`${f.itemId} ${f.componentId}`, f.unitCost]));
  return {
    ...b,
    sections: b.sections.map((sec) => ({
      ...sec,
      items: sec.items.map((item) => ({
        ...item,
        components: item.components.map((c) => ({ ...c, unitCost: listed.get(`${item.id} ${c.id}`) ?? c.unitCost })),
      })),
    })),
  };
}

const messageOf = (err: unknown) => (err instanceof Error && err.message ? err.message : 'No se pudo completar.');

/** Días de vigencia con los que nace un presupuesto. */
const VALID_DAYS = 30;

const usesResource = (b: Budget, id: string) =>
  b.sections.some((sec) => sec.items.some((it) => (it.components || []).some((c) => c.catalogItemId === id)));

/** El mismo contenido con identificadores nuevos, para guardarlo como otro presupuesto. */
function copyOf(b: Budget, changes: Partial<Budget>): Budget {
  return {
    ...b,
    id: '',
    sections: b.sections.map((sec) => ({
      ...sec,
      id: uid('sec'),
      items: sec.items.map((it) => ({
        ...it,
        id: uid('item'),
        components: (it.components || []).map((c) => ({ ...c, id: uid('comp') })),
      })),
    })),
    ...changes,
  };
}

interface AppProps {
  /** Usuario con sesión de Google (null en uso local o con contraseña del servidor). */
  user?: AuthUser | null;
  onLogout?: () => void;
}

function formatEditedBy(b: Budget): string {
  const who = b.updatedByName || b.updatedBy;
  if (!who) return '';
  const date = b.updatedAt ? new Date(b.updatedAt) : null;
  const when =
    date && !Number.isNaN(date.getTime()) ? ` · ${date.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}` : '';
  return `${b.updatedVia === 'catalog' ? 'Precios actualizados' : 'Editado'} por ${who.split(' ')[0]}${when}`;
}

export function App({ user = null, onLogout }: AppProps = {}) {
  const [view, setView] = useState<NavView>('budgets');
  const [activeBudgetId, setActiveBudgetId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogResource[]>([]);
  const [templates, setTemplates] = useState<UpaTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ budgetId: string; tab: QuoteTab; editCompany?: boolean } | null>(null);
  const [dialog, setDialog] = useState<{ budgetId: string; kind: BudgetDialog } | null>(null);
  const [itemToOpen, setItemToOpen] = useState<ItemRef | null>(null);
  /** Documento de la Memoria cuyos insumos se están revisando para el catálogo. */
  const [intakeDoc, setIntakeDoc] = useState<{ id: string; title: string } | null>(null);
  const [toast, setToast] = useState<{ text: string; toCatalog?: boolean } | null>(null);
  const [budgetQuery, setBudgetQuery] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* localStorage no disponible */
    }
  }, [theme]);

  const toggleTheme = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));

  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((text: string, toCatalog = false) => {
    window.clearTimeout(toastTimer.current);
    setToast({ text, toCatalog });
    toastTimer.current = window.setTimeout(() => setToast(null), Math.max(toCatalog ? 8000 : 3000, text.length * 70));
  }, []);

  const { company, sampleCompany, updateCompany, refreshCompany } = useCompany(showToast);
  const store = useBudgets({ notify: showToast, activeId: activeBudgetId, me: user?.email });
  const { budgets, dirty, remote, saving, conflictId, setConflictId, load: loadBudgets } = store;
  const rates = useRates();
  const { refresh: loadRates } = rates;

  /** Carga inicial y reintento: mientras tanto se ve «Cargando». Lo demás se actualiza sin quitar la pantalla. */
  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const [bList, catList, tplList] = await Promise.all([loadBudgets(), api.listCatalog(), api.listTemplates()]);
      setCatalog(catList);
      setTemplates(tplList);
      setActiveBudgetId((prev) => prev || bList[0]?.id || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo conectar con la API del servidor.');
    } finally {
      setLoading(false);
    }
  }, [loadBudgets]);

  useEffect(() => {
    loadAll();
    loadRates();
  }, [loadAll, loadRates]);

  // Cerrar o recargar la página con cambios sin guardar pide confirmación. En la vista previa no hay nada que guardar.
  const unsaved = !user?.readOnly && Object.values(dirty).some(Boolean);
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsaved]);

  const logout = () => {
    if (!unsaved || window.confirm('Tienes cambios sin guardar y se perderían. ¿Cerrar sesión de todos modos?')) onLogout?.();
  };

  // La sesión terminó y quien volvió a entrar es otra cuenta: lo pendiente se conserva, pero se guardaría a su nombre.
  const account = useRef(user?.email);
  useEffect(() => {
    const before = account.current;
    account.current = user?.email;
    if (!before || !user || before === user.email) return;
    showToast(
      `Entraste con otra cuenta: ${user.email}.${unsaved ? ' Lo que quedó sin guardar sigue aquí; revísalo antes de guardarlo.' : ''}`
    );
  }, [user, unsaved, showToast]);

  // Si alguien elimina el que estaba abierto, se muestra el primero de la lista.
  const activeBudget = useMemo(
    () => budgets.find((b) => b.id === activeBudgetId) ?? budgets[0] ?? null,
    [budgets, activeBudgetId]
  );

  const handleSaveActiveBudget = async () => {
    if (activeBudget && (await store.save(activeBudget))) showToast('Presupuesto y análisis APU guardados.');
  };

  /** Guarda un presupuesto nuevo y lo abre. */
  const openNewBudget = async (draft: Budget, message: string) => {
    const saved = await store.create(draft);
    setActiveBudgetId(saved.id);
    setView('budgets');
    showToast(message);
  };

  const createNewBudget = async () => {
    const draft: Budget = {
      id: '',
      code: 'COT', // el servidor le pone el número que sigue
      title: 'Nuevo Presupuesto y Cotización',
      domain: 'general',
      status: 'draft',
      clientName: '',
      clientCompany: '',
      clientEmail: '',
      clientAddress: '',
      currency: 'MXN',
      issueDate: localDay(),
      validUntil: localDay(VALID_DAYS),
      pricingMode: 'markup',
      overheadPct: 12,
      contingencyPct: 3,
      profitPct: 20,
      discountType: 'none',
      discountValue: 0,
      taxName: 'IVA',
      taxRate: 16,
      taxIncluded: false,
      notes: '',
      terms: '50% de anticipo y 50% contra entrega. Vigencia de 30 días.',
      sections: [
        {
          id: uid('sec'),
          title: '01. Alcance General',
          items: [],
        },
      ],
    };
    await openNewBudget(draft, 'Nuevo presupuesto creado.').catch((err) => showToast(messageOf(err)));
  };

  const duplicateActiveBudget = async () => {
    if (!activeBudget) return;
    const { code, title, issueDate, validUntil } = activeBudget;
    // Es una cotización nueva: empieza hoy y vale los mismos días que la original.
    const days = daysBetween(issueDate, validUntil);
    const copy = copyOf(activeBudget, {
      code: `${code}-REV`,
      title: `${title} (Copia)`,
      status: 'draft',
      issueDate: localDay(),
      validUntil: localDay(days > 0 ? days : VALID_DAYS),
    });
    await openNewBudget(copy, 'Presupuesto duplicado.').catch((err) => showToast(messageOf(err)));
  };

  const handleDeleteBudget = async (id: string) => {
    try {
      await api.deleteBudget(id);
      store.remove(id);
      showToast('Presupuesto eliminado.');
    } catch (err) {
      showToast(messageOf(err));
    }
  };

  const samples = budgets.filter((b) => b.sample);
  const removeSamples = async () => {
    const list = samples.map((b) => `• ${b.title}`).join('\n');
    if (!window.confirm(`Se eliminan los presupuestos de ejemplo y no se puede deshacer:\n\n${list}\n\n¿Continuar?`)) return;
    try {
      for (const id of await api.deleteSamples()) store.remove(id);
      showToast('Listo. Solo quedan tus presupuestos.');
    } catch (err) {
      showToast(messageOf(err));
    }
  };

  // Dos personas editaron lo mismo: qué hacer con la versión de cada una.
  const mine = budgets.find((b) => b.id === conflictId);
  const conflict = mine && conflictId && conflictId in remote ? { mine, theirs: remote[conflictId] } : null;

  const replaceTheirs = async () => {
    if (!conflict?.theirs) return;
    const { theirs } = conflict;
    if (await store.save(conflict.mine, theirs.updatedAt)) {
      showToast(`Guardado. La versión de ${theirs.updatedByName || 'la otra persona'} quedó en Revisiones.`);
    }
  };

  const takeTheirs = (theirs: ComputedBudget) => {
    store.adopt(theirs);
    setConflictId(null);
  };

  const saveMineApart = async () => {
    if (!conflict?.theirs) return;
    const { mine: own, theirs } = conflict;
    const title = `${own.title} (mi versión)`;
    try {
      await openNewBudget(copyOf(own, { code: `${own.code}-B`, title }), `Tu versión quedó aparte: «${title}».`);
      takeTheirs(theirs);
    } catch (err) {
      showToast(messageOf(err));
    }
  };

  const saveDeletedAgain = async () => {
    if (!conflict) return;
    try {
      await openNewBudget(conflict.mine, 'Presupuesto guardado de nuevo.');
      setConflictId(null);
    } catch (err) {
      showToast(messageOf(err));
    }
  };

  const handleSaveAsTemplate = async (item: LineItem) => {
    const saved = await api.saveTemplate({
      code: item.code || `PLT-${templates.length + 1}`,
      name: item.name || 'Plantilla APU Guardada',
      domain: activeBudget?.domain || 'general',
      uom: item.uom || 'unidad',
      description: item.description || '',
      currency: activeBudget ? currencyOf(activeBudget) : 'MXN',
      components: (item.components || []).map((c) => ({ ...c, id: uid('comp') })),
    });
    setTemplates((prev) => [saved, ...prev]);
    showToast(`Plantilla "${saved.name}" guardada en Plantillas APU.`);
  };

  /** Agrega al presupuesto abierto una partida que viene de otro lado, con sus costos en la moneda del presupuesto. */
  const insertItem = async (
    source: { name: string; currency: string },
    build: (currency: string, fx: FxRates) => LineItem,
    sectionId?: string
  ) => {
    if (!activeBudget) return;
    const { id, code } = activeBudget;
    const [from, to] = [currencyOf(source), currencyOf(activeBudget)];
    const fx = await rates.ready(from, to);
    if (!fx) return;
    const item = build(to, fx);
    store.edit(id, (b) => addItem(b, item, sectionId));
    setView('budgets');
    showToast(`"${source.name}" insertado en ${code}. ${describeConversion(from, to, fx)}`.trim());
  };

  const handleInsertTemplate = (tpl: UpaTemplate, sectionId?: string) =>
    insertItem(tpl, (currency, fx) => itemFromTemplate(tpl, currency, fx), sectionId);

  const handleInsertMemoryMatch = (match: MemoryMatch, sectionId?: string) =>
    insertItem(match, (currency, fx) => itemFromMatch(match, currency, fx), sectionId);

  const handleImportDocAsBudget = async (doc: ExtractedDoc) => {
    const sectionsMap = new Map<string, LineItem[]>();
    for (const it of doc.items) {
      const secTitle = it.sectionTitle || '01. Partidas Importadas';
      const hasComps = it.components && it.components.length > 0;
      const line: LineItem = {
        id: uid('item'),
        code: it.code || 'IMP',
        name: it.name,
        description: it.description || '',
        uom: it.uom || 'unidad',
        quantity: it.quantity || 1,
        itemType: hasComps ? 'upa' : 'simple',
        simpleUnitCost: hasComps ? 0 : (it.unitCost > 0 ? it.unitCost : it.unitPrice),
        overrideRates: false,
        components: hasComps ? it.components.map((c) => ({ ...c, id: uid('comp') })) : [],
      };
      const arr = sectionsMap.get(secTitle) || [];
      arr.push(line);
      sectionsMap.set(secTitle, arr);
    }

    const draft: Budget = {
      id: '',
      code: 'IMP',
      title: doc.title || 'Presupuesto importado',
      domain: doc.domain || 'construction',
      status: 'draft',
      clientName: doc.client || '',
      clientCompany: doc.client || '',
      clientEmail: '',
      clientAddress: '',
      currency: doc.currency || 'MXN',
      issueDate: localDay(),
      validUntil: localDay(VALID_DAYS),
      surfaceM2: doc.surfaceM2 ?? undefined,
      pricingMode: 'markup',
      overheadPct: 0,
      contingencyPct: 0,
      profitPct: 0,
      discountType: 'none',
      discountValue: 0,
      taxName: 'IVA',
      taxRate: 16,
      taxIncluded: false,
      notes: '',
      internalNotes: `Importado desde ${doc.filename} (${doc.extractor})`,
      terms: '50% de anticipo y 50% contra entrega.',
      sections: Array.from(sectionsMap.entries()).map(([title, items]) => ({
        id: uid('sec'),
        title,
        items,
      })),
    };
    await openNewBudget(draft, 'Presupuesto importado.');
  };

  /** Null si para llevar el precio a los presupuestos falta un tipo de cambio y se dejó para después: no se guarda nada. */
  const saveCatalogItem = async (item: Partial<CatalogResource> & { syncBudgets?: boolean }) => {
    const { id } = item;
    if (id && item.syncBudgets) {
      const using = budgets.filter((b) => usesResource(b, id));
      if (!(await rates.ready(currencyOf(item), ...using.map(currencyOf)))) return null;
    }
    const saved = await api.saveCatalogItem(item);
    const synced = saved.syncedBudgets ?? [];
    if (synced.length) {
      store.applyCatalogPrice(saved, synced);
      await loadBudgets();
    }
    setCatalog(await api.listCatalog());
    return { synced: synced.length, pending: saved.pendingBudgets ?? [] };
  };

  const openDialog = (kind: BudgetDialog) => {
    if (!activeBudget) return;
    if (kind === 'share') refreshCompany();
    setDialog({ budgetId: activeBudget.id, kind });
  };

  const openBudget = dialog && activeBudget?.id === dialog.budgetId ? activeBudget : null;
  const openComputed = useMemo(() => openBudget && computeBudget(openBudget), [openBudget]);
  const dialogProps = openBudget && openComputed && {
    budget: openComputed,
    dirty: Boolean(dirty[openBudget.id]),
    onSave: () => store.save(openBudget),
    reconcile: (err: unknown) => store.reconcile(openBudget.id, err),
    onClose: () => setDialog(null),
  };

  const overlays = (
    <>
      {conflict ? (
        <ConflictDialog
          mine={conflict.mine}
          theirs={conflict.theirs}
          busy={saving}
          onReplace={replaceTheirs}
          onSaveCopy={saveMineApart}
          onTakeTheirs={() => conflict.theirs && takeTheirs(conflict.theirs)}
          onSaveAgain={saveDeletedAgain}
          onDiscard={() => {
            store.remove(conflict.mine.id);
            setConflictId(null);
          }}
          onClose={() => setConflictId(null)}
        />
      ) : dialogProps && dialog?.kind === 'revisions' ? (
        <RevisionsModal {...dialogProps} onRestored={store.adopt} />
      ) : openBudget && dialogProps && dialog?.kind === 'audit' ? (
        <AuditModal
          {...dialogProps}
          onOpenItem={(item) => {
            setDialog(null);
            setItemToOpen(item);
          }}
          onUseCatalogPrices={(fixes) => store.edit(openBudget.id, (b) => applyCatalogPrices(b, fixes))}
        />
      ) : dialogProps && dialog?.kind === 'share' ? (
        <ShareModal
          {...dialogProps}
          company={company}
          sampleCompany={sampleCompany}
          onEditCompany={() => {
            setPreview({ budgetId: dialogProps.budget.id, tab: 'quote', editCompany: true });
            setDialog(null);
          }}
        />
      ) : null}

      {intakeDoc && (
        <IntakeModal
          doc={intakeDoc}
          rates={rates}
          onSaved={(items, message) => {
            setCatalog(items);
            setIntakeDoc(null);
            showToast(message, true);
          }}
          onClose={() => setIntakeDoc(null)}
        />
      )}

      {rates.question && <RatePrompt key={rates.question.missing.join()} {...rates.question} />}

      {toast && (
        <div
          role="status"
          className="no-print panel-dark fixed bottom-24 left-1/2 z-[60] w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-3xl px-5 py-3 text-center text-sm font-medium lg:bottom-6"
        >
          {toast.text}{' '}
          {toast.toCatalog && (
            <button
              type="button"
              onClick={() => {
                setView('catalog');
                setToast(null);
              }}
              className="ml-1 cursor-pointer px-1 py-1 font-semibold text-sky-300 hover:underline"
            >
              Ver catálogo
            </button>
          )}
        </div>
      )}
    </>
  );

  if (preview && activeBudget?.id === preview.budgetId) {
    return (
      <>
        <QuotePreview
          key={String(preview.editCompany)}
          budget={computeBudget(activeBudget)}
          company={company}
          onUpdateCompany={updateCompany}
          initialTab={preview.tab}
          editCompany={preview.editCompany}
          onShare={() => openDialog('share')}
          onClose={() => setPreview(null)}
        />
        {overlays}
      </>
    );
  }

  const navItems: { id: NavView; label: string; short: string; count?: number; icon: typeof FileSpreadsheet }[] = [
    { id: 'budgets', label: 'Presupuestos', short: 'Proyectos', count: budgets.length, icon: FileSpreadsheet },
    { id: 'portfolio', label: 'Cartera', short: 'Cartera', icon: ChartPie },
    { id: 'templates', label: 'Plantillas APU', short: 'Plantillas', count: templates.length, icon: Layers },
    { id: 'catalog', label: 'Catálogo de insumos', short: 'Insumos', count: catalog.length, icon: BookOpen },
    { id: 'memory', label: 'Memoria RAG', short: 'Memoria', icon: Brain },
    { id: 'converter', label: 'Conversiones', short: 'Unidades', icon: Ruler },
  ];

  const q = budgetQuery.trim().toLowerCase();
  const visibleBudgets = q
    ? budgets.filter((b) =>
        [b.code, b.title, b.clientCompany, b.clientName].some((v) => (v || '').toLowerCase().includes(q))
      )
    : budgets;

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 print:min-h-0 print:bg-white dark:bg-transparent dark:text-slate-100">
      {/* Franja superior */}
      <div className="bg-slate-900 text-slate-400 dark:border-b dark:border-slate-800 dark:bg-slate-950">
        <div className="mx-auto flex h-9 max-w-[1440px] items-center justify-between px-5 text-xs sm:px-8">
          <span className="truncate">Presupuestos · Análisis de Precios Unitarios (APU) · Cotizaciones</span>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <span className={`h-1.5 w-1.5 rounded-full ${error ? 'bg-rose-500' : 'bg-emerald-400'}`} />
            {error ? 'Sin conexión con el servidor' : 'Servidor conectado'}
          </span>
        </div>
      </div>

      {/* Barra de navegación */}
      <header className="sticky top-0 z-30 border-b border-white/60 bg-white/75 shadow-[0_8px_24px_-16px_rgb(15_23_42/0.25)] backdrop-blur-xl backdrop-saturate-150 dark:border-slate-800/80 dark:bg-slate-900/80">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-4 px-5 sm:gap-6 sm:px-8">
          <button type="button" onClick={() => setView('budgets')} className="flex shrink-0 items-center gap-2.5">
            <ArcaMark />
            <ArcaWordmark className="text-[20px] text-slate-900 dark:text-white sm:text-[22px]" />
          </button>

          {/* En celular y tableta la navegación pasa a la barra inferior */}
          <nav className="hidden h-full min-w-0 flex-1 items-stretch justify-center gap-4 lg:flex 2xl:gap-6">
            {navItems.map(({ id, label, short, count }) => {
              const active = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setView(id)}
                  aria-current={active ? 'page' : undefined}
                  aria-label={label}
                  className={`relative inline-flex shrink-0 items-center gap-2 px-2 text-sm font-medium transition ${
                    active
                      ? 'text-slate-900 dark:text-white'
                      : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  <span className="xl:hidden">{short}</span>
                  <span className="hidden xl:inline">{label}</span>
                  {count !== undefined && <span className="num text-xs text-slate-400">{count}</span>}
                  <span
                    className={`absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-sky-500 transition-opacity ${
                      active ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                </button>
              );
            })}
          </nav>

          <div className="flex-1 lg:hidden" />
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="btn btn-soft h-10 w-10 px-0"
              aria-label={theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
              title={theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4 text-amber-300" /> : <Moon className="h-4 w-4" />}
            </button>
            <button type="button" onClick={createNewBudget} className="btn btn-accent" aria-label="Nuevo presupuesto">
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline lg:hidden xl:inline">Nuevo presupuesto</span>
            </button>
            {user && onLogout && <UserMenu key={user.email} user={user} onLogout={logout} />}
          </div>
        </div>
      </header>

      {/* Barra de navegación inferior (celular y tableta) */}
      <nav
        aria-label="Secciones"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-white/70 bg-white/85 pb-[env(safe-area-inset-bottom)] shadow-[0_-10px_30px_-18px_rgb(15_23_42/0.35)] backdrop-blur-xl backdrop-saturate-150 dark:border-slate-800 dark:bg-slate-900/90 lg:hidden"
      >
        <div className="mx-auto grid h-16 max-w-lg grid-cols-6">
          {navItems.map(({ id, short, icon: Icon }) => {
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition ${
                  active ? 'text-sky-600 dark:text-sky-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <span
                  className={`flex h-7 w-12 items-center justify-center rounded-full transition ${
                    active ? 'bg-sky-100 shadow-[inset_0_1px_2px_rgb(2_132_199/0.15)] dark:bg-sky-500/20' : ''
                  }`}
                >
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                {short}
              </button>
            );
          })}
        </div>
      </nav>

      {overlays}

      {/* Contenido principal */}
      <div className="mx-auto max-w-[1440px] px-4 pt-6 pb-28 sm:px-8 sm:pt-8 lg:pb-8">
        {loading ? (
          <div className="card p-16 text-center text-sm text-slate-500">
            Cargando presupuestos, plantillas APU y catálogo de insumos…
          </div>
        ) : error ? (
          <div className="card p-10 text-center">
            <div className="text-lg font-bold text-rose-700">No se pudo conectar con el servidor</div>
            <p className="mx-auto mt-2 max-w-lg text-sm text-slate-500">{error}</p>
            <button type="button" onClick={loadAll} className="btn btn-primary mt-6">
              Reintentar conexión
            </button>
          </div>
        ) : view === 'converter' ? (
          <UnitConverter />
        ) : view === 'portfolio' ? (
          <Portfolio
            budgets={budgets.filter((b) => !b.sample)}
            rates={rates}
            samples={samples.length}
            onRemoveSamples={removeSamples}
            onOpen={(id) => {
              setActiveBudgetId(id);
              setView('budgets');
            }}
          />
        ) : view === 'memory' ? (
          <HistoricalMemory
            activeBudget={activeBudget}
            rates={rates}
            onImportAsBudget={handleImportDocAsBudget}
            onInsertMatchIntoBudget={handleInsertMemoryMatch}
            catalog={catalog}
            onReviewInputs={setIntakeDoc}
          />
        ) : view === 'catalog' ? (
          <CatalogManager
            items={catalog}
            onSave={saveCatalogItem}
            onDelete={async (id) => {
              await api.deleteCatalogItem(id);
              setCatalog((prev) => prev.filter((x) => x.id !== id));
            }}
            onImportCsv={async (csv, currency) => {
              const res = await api.importCatalogCsv(csv, currency);
              setCatalog(await api.listCatalog());
              return res.count;
            }}
            onOpenMemory={() => setView('memory')}
          />
        ) : view === 'templates' ? (
          <TemplatesManager
            templates={templates}
            activeBudget={activeBudget}
            fx={rates.fx}
            onInsertTemplate={handleInsertTemplate}
            onDeleteTemplate={async (id) => {
              await api.deleteTemplate(id);
              setTemplates((prev) => prev.filter((x) => x.id !== id));
            }}
          />
        ) : (
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[300px_minmax(0,1fr)]">
            {/* Lista de proyectos: carrusel en pantallas angostas, columna fija en escritorio */}
            <aside className="min-w-0 xl:sticky xl:top-24 xl:self-start">
              <div className="mb-4 flex items-end justify-between gap-3 px-1">
                <div>
                  <h2 className="text-xl font-bold tracking-tight">Proyectos</h2>
                  <p className="text-xs text-slate-500">
                    {budgets.length === 1 ? '1 cotización' : `${budgets.length} cotizaciones`}
                    {samples.length > 0 && `, ${samples.length} de ejemplo`}
                  </p>
                </div>
                <button type="button" onClick={createNewBudget} className="btn btn-soft btn-sm">
                  <Plus className="h-3.5 w-3.5" />
                  Nuevo
                </button>
              </div>

              {budgets.length > 3 && (
                <div className="relative mb-3">
                  <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={budgetQuery}
                    onChange={(e) => setBudgetQuery(e.target.value)}
                    placeholder="Buscar proyecto o cliente"
                    className="field rounded-full bg-white pl-10"
                  />
                </div>
              )}

              <div className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pt-1 pb-2 sm:-mx-8 sm:scroll-px-8 sm:px-8 xl:mx-0 xl:block xl:max-h-[calc(100vh-13rem)] xl:space-y-3 xl:overflow-y-auto xl:px-0 xl:pb-0">
                {visibleBudgets.map((b) => {
                  const comp = computeBudget(b);
                  const isActive = b.id === activeBudget?.id;
                  return (
                    <div
                      key={b.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setActiveBudgetId(b.id)}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setActiveBudgetId(b.id)}
                      className={`group card card-hover w-72 shrink-0 snap-start cursor-pointer p-5 xl:w-auto ${
                        isActive ? 'ring-2 ring-sky-500 ring-offset-2 ring-offset-slate-100 dark:ring-offset-slate-950' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="chip bg-slate-100 text-slate-600">
                          {b.sample ? 'Ejemplo' : DOMAIN_LABELS[b.domain] || b.domain}
                        </span>
                        <div className="flex items-center gap-1">
                          {b.id in remote ? (
                            <span className="chip bg-amber-50 text-amber-700" title="Otra persona guardó cambios mientras lo editabas">
                              Por revisar
                            </span>
                          ) : (
                            dirty[b.id] && (
                              <span className="chip bg-sky-50 text-sky-700" title="Cambios sin guardar">
                                Sin guardar
                              </span>
                            )
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (
                                window.confirm(
                                  `¿Eliminar "${b.title}"? También se eliminan sus revisiones y sus enlaces para clientes. No se puede deshacer.`
                                )
                              ) {
                                handleDeleteBudget(b.id);
                              }
                            }}
                            className="icon-btn icon-btn-danger h-7 w-7 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
                            title="Eliminar presupuesto"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-3 line-clamp-2 text-[15px] leading-snug font-semibold text-slate-900">
                        {b.title}
                      </div>
                      <div className="mt-1 truncate text-xs text-slate-500">
                        {b.code} · {b.clientCompany || b.clientName || 'Sin cliente'}
                      </div>
                      {formatEditedBy(b) && (
                        <div className="mt-0.5 truncate text-[11px] text-slate-400">{formatEditedBy(b)}</div>
                      )}
                      <div className="num mt-4 text-lg font-bold text-slate-900">
                        {formatMoney(comp.summary.grandTotal, b.currency)}
                      </div>
                    </div>
                  );
                })}
                {visibleBudgets.length === 0 && (
                  <div className="card w-72 shrink-0 p-6 text-center text-sm text-slate-500 xl:w-auto">
                    Sin resultados para “{budgetQuery}”.
                  </div>
                )}
              </div>
              {samples.length > 0 && !PREVIEW_MODE && (
                <button type="button" onClick={removeSamples} className="btn btn-ghost btn-sm mt-3">
                  <Trash2 className="h-3.5 w-3.5" />
                  Quitar los de ejemplo
                </button>
              )}
            </aside>

            {/* Área principal de Presupuesto y APU */}
            <main className="min-w-0">
              {activeBudget && activeBudget.id in remote && (
                <div
                  role="alert"
                  className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-amber-50 px-5 py-4 text-sm text-amber-900"
                >
                  <span className="flex min-w-0 flex-1 basis-64 items-center gap-3">
                    <Users className="h-4 w-4 shrink-0" />
                    {remote[activeBudget.id]
                      ? `${remote[activeBudget.id]?.updatedByName || 'Alguien más'} guardó cambios en este presupuesto mientras lo editas. Los tuyos siguen aquí, sin guardar.`
                      : 'Alguien eliminó este presupuesto mientras lo editas. Lo tuyo sigue aquí, sin guardar.'}
                  </span>
                  <button type="button" onClick={() => setConflictId(activeBudget.id)} className="btn btn-primary btn-sm">
                    Revisar
                  </button>
                </div>
              )}
              {activeBudget ? (
                <BudgetEditor
                  budget={activeBudget}
                  catalog={catalog}
                  templates={templates}
                  saving={saving}
                  dirty={Boolean(dirty[activeBudget.id])}
                  repeatedCode={budgets.some((b) => b.id !== activeBudget.id && b.code.trim() === activeBudget.code.trim())}
                  rates={rates}
                  notify={showToast}
                  onChange={(change) => store.edit(activeBudget.id, change)}
                  onInsertTemplate={handleInsertTemplate}
                  onInsertMatch={handleInsertMemoryMatch}
                  onSave={handleSaveActiveBudget}
                  onOpenPreview={(tab) => setPreview({ budgetId: activeBudget.id, tab })}
                  onOpenDialog={openDialog}
                  openItem={itemToOpen}
                  onItemOpened={() => setItemToOpen(null)}
                  onSaveAsTemplate={handleSaveAsTemplate}
                  onDuplicateBudget={duplicateActiveBudget}
                  onDownload={(url) => api.download(url).catch((err) => showToast(messageOf(err)))}
                />
              ) : (
                <div className="card p-16 text-center">
                  <div className="text-2xl font-bold tracking-tight">Empieza tu primera cotización</div>
                  <p className="mt-2 text-sm text-slate-500">
                    Crea un presupuesto y desglosa cada partida con su análisis de precio unitario.
                  </p>
                  <button type="button" onClick={createNewBudget} className="btn btn-primary mt-6">
                    <Plus className="h-4 w-4" />
                    Crear presupuesto
                  </button>
                </div>
              )}
            </main>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
