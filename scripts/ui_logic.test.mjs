// Lógica de la interfaz sin pantalla: qué pasa cuando dos personas editan lo mismo y qué cambió entre dos versiones.
// La corre server/test_ui_logic.py. Requiere Node >= 23.6 (importa .ts directamente quitando los tipos).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as store from '../src/lib/budgetStore.ts';
import { compareBudgets } from '../src/lib/compare.ts';
import * as money from '../src/lib/currency.ts';
import { daysBetween, formatDay, formatWhen, localDay } from '../src/lib/dates.ts';
import * as intake from '../src/lib/intake.ts';
import { summarizePortfolio } from '../src/lib/portfolio.ts';
import { computeBudget } from '../src/lib/pricing.ts';
import * as refs from '../src/lib/references.ts';
import { createSession } from '../src/lib/session.ts';
import { applyRows, chosenCurrencies, estimateCost, rowsFromItems } from '../src/lib/takeoff/apply.ts';

const item = (id, extra = {}) => ({
  id, code: `P-${id}`, name: `Partida ${id}`, description: '', uom: 'm2', quantity: 2, itemType: 'upa', overrideRates: false,
  components: [{ id: `c-${id}`, category: 'material', catalogItemId: 'res-1', code: 'M-1', name: 'Panel', uom: 'pza', quantity: 1, wastePct: 0, unitCost: 100 }],
  ...extra,
});
const budget = (id, extra = {}) => ({
  id, code: `COT-${id}`, title: `Proyecto ${id}`, domain: 'general', status: 'draft', clientName: '', clientCompany: '', clientEmail: '',
  clientAddress: '', currency: 'MXN', issueDate: '2026-12-01', validUntil: '2026-12-31', pricingMode: 'markup', overheadPct: 10,
  contingencyPct: 0, profitPct: 20, discountType: 'none', discountValue: 0, taxName: 'IVA', taxRate: 16, taxIncluded: false, notes: '',
  terms: '', updatedAt: 'v1', sections: [{ id: 's1', title: 'Muros', items: [item('1'), item('2')] }],
  ...extra,
});
const start = (...budgets) => store.load(store.EMPTY_STORE, budgets);
const get = (s, id) => s.budgets.find((b) => b.id === id);

test('lo que otra persona guarda entra solo si aquí no hay cambios', () => {
  let s = start(budget('a'), budget('b'));
  s = store.edit(s, { ...get(s, 'a'), title: 'Mío' });
  s = store.receive(s, [budget('a', { title: 'Suyo', updatedAt: 'v2' }), budget('b', { title: 'Suyo', updatedAt: 'v2' }), budget('c')], []);
  assert.equal(get(s, 'a').title, 'Mío');
  assert.equal(get(s, 'a').updatedAt, 'v1');
  assert.equal(s.remote.a.title, 'Suyo');
  assert.equal(get(s, 'b').title, 'Suyo');
  assert.equal('b' in s.remote, false);
  assert.equal(s.budgets[0].id, 'c');
});

test('una respuesta atrasada no pisa algo más nuevo', () => {
  let s = start(budget('a', { updatedAt: 'v3', title: 'Nuevo' }));
  s = store.receive(s, [budget('a', { updatedAt: 'v2', title: 'Viejo' })], []);
  assert.equal(get(s, 'a').title, 'Nuevo');
});

test('eliminado por otra persona: sale de la lista, salvo que aquí tenga cambios', () => {
  let s = start(budget('a'), budget('b'));
  s = store.edit(s, { ...get(s, 'a'), title: 'Mío' });
  s = store.receive(s, [], ['a', 'b']);
  assert.deepEqual(s.budgets.map((b) => b.id), ['a']);
  assert.equal(s.remote.a, null);
});

test('recargar todo conserva los cambios sin guardar y dice cuáles chocan', () => {
  let s = start(budget('a'), budget('b'), budget('c'));
  s = store.edit(s, { ...get(s, 'a'), title: 'Mío A' });
  s = store.edit(s, { ...get(s, 'b'), title: 'Mío B' });
  s = store.edit(s, { ...get(s, 'c'), title: 'Mío C' });
  s = store.load(s, [budget('b', { updatedAt: 'v2', title: 'Suyo B' }), budget('a')]);
  assert.deepEqual(s.budgets.map((b) => b.title), ['Mío C', 'Mío B', 'Mío A']);
  assert.deepEqual(Object.keys(s.remote).sort(), ['b', 'c']);
  assert.equal(s.remote.c, null);
  assert.equal(s.dirty.a, true);
});

test('lo que se escribe mientras se guarda no se pierde', () => {
  let s = start(budget('a'));
  s = store.edit(s, { ...get(s, 'a'), title: 'Primero' });
  const sent = get(s, 'a');
  s = store.edit(s, { ...sent, title: 'Primero y segundo' });
  s = store.settle(s, sent, budget('a', { title: 'Primero', updatedAt: 'v2', updatedByName: 'Ana' }));
  assert.equal(get(s, 'a').title, 'Primero y segundo');
  assert.equal(get(s, 'a').updatedAt, 'v2'); // el siguiente guardado parte de la versión nueva
  assert.equal(s.dirty.a, true);

  const again = get(s, 'a');
  s = store.settle(s, again, budget('a', { title: again.title, updatedAt: 'v3' }));
  assert.equal(s.dirty.a, false);
  assert.equal(get(s, 'a').updatedAt, 'v3');
});

test('un precio del catálogo llega a lo que no está guardado sin parecer un conflicto', () => {
  let s = start(budget('a'), budget('b'), budget('c'));
  s = store.edit(s, { ...get(s, 'a'), title: 'Mío' });
  s = store.edit(s, { ...get(s, 'c'), title: 'Mío' });
  const res = { id: 'res-1', unitCost: 7.5, currency: 'USD', name: 'Panel nuevo', uom: 'pza', code: 'M-1' };
  const synced = [['a', 'v1'], ['b', 'v1'], ['c', 'v1b']].map(([id, from]) => ({ id, from, to: 'v2', unitCost: 150 }));
  s = store.applyCatalogPrice(s, res, synced);
  assert.deepEqual([get(s, 'a').updatedAt, get(s, 'a').title], ['v2', 'Mío']);
  assert.equal(get(s, 'a').sections[0].items[1].components[0].unitCost, 150);
  assert.equal(get(s, 'b').updatedAt, 'v1'); // sin cambios: se actualiza al recargar
  assert.equal(get(s, 'c').updatedAt, 'v1'); // otra persona lo había guardado antes: eso sí es un conflicto
});

test('dos versiones iguales no reportan cambios', () => {
  const a = computeBudget(budget('a'));
  const diff = compareBudgets(a, computeBudget({ ...budget('a'), updatedAt: 'v9' }));
  assert.equal(diff.same, true);
});

test('compara partidas repetidas por su id y no por su código', () => {
  const twins = [item('1', { code: 'X', name: 'Puerta' }), item('2', { code: 'X', name: 'Puerta', quantity: 5 })];
  const before = computeBudget(budget('a', { sections: [{ id: 's1', title: 'Muros', items: twins }] }));
  const after = computeBudget(budget('a', { sections: [{ id: 's1', title: 'Muros', items: [twins[0], { ...twins[1], quantity: 7 }] }] }));
  const diff = compareBudgets(before, after);
  assert.equal(diff.items.length, 1);
  assert.deepEqual(diff.items[0].fields, [{ label: 'Cantidad', before: '5', after: '7' }]);
  assert.deepEqual([diff.items[0].before, diff.items[0].after], [660, 924]);
});

test('sin el mismo id empareja por código y concepto; lo demás es agregado o eliminado', () => {
  const before = computeBudget(budget('a'));
  const after = computeBudget(budget('a', { sections: [{ id: 's9', title: 'Muros', items: [item('n1', { code: 'P-1', name: 'Partida 1' }), item('3')] }] }));
  const kinds = compareBudgets(before, after).items.map((i) => [i.kind, i.name]);
  assert.deepEqual(kinds, [['removed', 'Partida 2'], ['added', 'Partida 3']]); // la 1 es la misma: no cambió
});

test('explica cambios de tasas, descuento, sección, análisis y orden', () => {
  const before = computeBudget(budget('a'));
  const labels = (b) => compareBudgets(before, computeBudget(b)).settings.map((f) => `${f.label}: ${f.before} → ${f.after}`);
  assert.deepEqual(labels(budget('a', { profitPct: 25, pricingMode: 'margin', discountType: 'percent', discountValue: 10 })), [
    'Utilidad: 20% sobre el costo → 25% sobre el precio', 'Descuento:  → 10%',
  ]);
  const renamed = budget('a', { sections: [{ ...budget('a').sections[0], title: 'Muros y plafones' }] });
  assert.deepEqual(labels(renamed), ['Sección: Muros → Muros y plafones']);
  assert.equal(compareBudgets(before, computeBudget(renamed)).items.length, 0);

  const swapped = compareBudgets(before, computeBudget(budget('a', { sections: [{ id: 's1', title: 'Muros', items: [item('2'), item('1')] }] })));
  assert.deepEqual(swapped.settings, [{ label: 'Orden de las partidas', before: '', after: 'Cambió' }]);

  const [first, second] = budget('a').sections[0].items;
  const waste = { ...first, components: [{ ...first.components[0], wastePct: 10 }] };
  const [change] = compareBudgets(before, computeBudget(budget('a', { sections: [{ id: 's1', title: 'Muros', items: [waste, second] }] }))).items;
  assert.deepEqual(change.fields.map((f) => f.label), ['Análisis de precio', 'Costo directo', 'Precio unitario']);
  assert.equal(change.fields[0].after, '1 insumo, con cambios');
});

test('separa lo que se editó de lo que solo cambió de precio por las tasas', () => {
  const [first, second] = budget('a').sections[0].items;
  const empty = { ...second, id: 'vacia', code: 'VAC-01', name: 'Sin cantidad', quantity: 0 };
  const muros = (...items) => [{ id: 's1', title: 'Muros', items }];
  const before = computeBudget(budget('a', { sections: muros(first, second, empty) }));
  const after = computeBudget(budget('a', { profitPct: 30, sections: muros({ ...first, quantity: 3 }, second, empty) }));
  const diff = compareBudgets(before, after);
  assert.deepEqual(diff.items.map((i) => i.name), ['Partida 1']);
  assert.deepEqual(diff.repriced.map((i) => [i.name, i.before, i.after]), [['Partida 2', 264, 286]]);
});

test('dice de qué moneda es cada importe', () => {
  const diff = compareBudgets(computeBudget(budget('a')), computeBudget(budget('a', { currency: 'USD' })));
  assert.deepEqual(diff.currency, { before: 'MXN', after: 'USD' });
  assert.equal(diff.settings[0].label, 'Moneda');
});

test('fechas', () => {
  const now = new Date(2026, 11, 22, 12, 0);
  assert.match(formatWhen(new Date(2026, 11, 22, 9, 5).toISOString(), now), /^hoy a las 0?9:05$/);
  assert.equal(formatWhen(new Date(2026, 11, 21, 18, 3).toISOString(), now), 'ayer a las 18:03');
  assert.match(formatWhen(new Date(2026, 10, 2, 18, 3).toISOString(), now), /^2 nov 2026, 18:03$/);
  assert.equal(formatDay('2026-12-31'), '31 dic 2026');
  assert.equal(formatWhen(null), '');
  assert.equal(formatDay('no es fecha'), '');
});

test('la fecha de hoy es la de aquí aunque ya sea de noche', () => {
  assert.equal(localDay(0, new Date(2026, 11, 22, 21, 2)), '2026-12-22');
  assert.equal(localDay(0, new Date(2026, 11, 22, 0, 1)), '2026-12-22');
  assert.equal(localDay(30, new Date(2026, 11, 22, 21, 2)), '2027-01-21');
  assert.equal(daysBetween('2026-12-22', '2027-01-21'), 30);
  assert.equal(daysBetween('', '2027-01-21') > 0, false);
});

const NOW = new Date(2026, 11, 22, 12, 0).getTime();
const FX = {
  base: 'MXN',
  rates: { USD: { rate: 20, updatedAt: '2026-12-20T18:00:00Z' }, EUR: { rate: 22.1234, updatedAt: '2026-10-05T18:00:00Z' } },
};

test('convierte entre monedas y nunca supone 1 a 1', () => {
  assert.equal(money.convert(1, 'USD', 'MXN', FX), 20);
  assert.equal(money.convert(1, 'MXN', 'USD', FX), 1 / 20);
  assert.equal(money.convert(10, 'EUR', 'USD', FX), 221.234 / 20);
  assert.equal(money.convert(3, 'COP', 'COP', FX), 3);
  assert.equal(money.convert(1, 'COP', 'MXN', FX), null);
  assert.equal(money.convert(1, 'MXN', 'COP', FX), null);
  assert.throws(() => money.convertKnownCost(1, 'COP', 'MXN', FX), /tipo de cambio/);

  assert.deepEqual(money.missingRates(['USD', 'USD'], money.NO_RATES), [], 'en la misma moneda no hace falta ninguno');
  assert.deepEqual(money.missingRates(['USD', 'MXN', 'COP', 'COP'], FX), ['COP']);
  assert.deepEqual(money.missingRates(['USD', 'EUR'], money.NO_RATES), ['USD', 'EUR']);
});

test('dice con qué tipo de cambio convirtió y si ya es viejo', () => {
  assert.equal(money.describeConversion('MXN', 'MXN', FX, NOW), '');
  assert.equal(money.describeConversion('USD', 'MXN', FX, NOW), 'Convertido de USD a MXN: 1 USD = $20.00.');
  assert.equal(money.describeConversion('MXN', 'EUR', FX, NOW), 'Convertido de MXN a EUR: 1 EUR = $22.1234 (del 5 oct 2026).');
});

const PANEL = item('1').components;

test('lo que se inserta llega en la moneda del presupuesto', () => {
  const tpl = { id: 't', code: 'PLT-1', name: 'Muro', uom: 'm2', description: '', currency: 'USD', components: PANEL };
  const fromTemplate = refs.itemFromTemplate(tpl, 'MXN', FX);
  assert.deepEqual([fromTemplate.itemType, fromTemplate.components[0].unitCost], ['upa', 2000]);
  assert.notEqual(fromTemplate.components[0].id, PANEL[0].id);
  assert.equal(refs.itemFromTemplate({ ...tpl, currency: undefined }, 'MXN', FX).components[0].unitCost, 2000, 'sin moneda son dólares');

  const match = { code: '', name: 'Barra', description: '', uom: 'pza', sourceLabel: 'Obra', currency: 'MXN', unitCost: 0, unitPrice: 28500, components: [] };
  const simple = refs.itemFromMatch(match, 'USD', FX);
  assert.deepEqual([simple.itemType, simple.simpleUnitCost, simple.components], ['simple', 1425, []]);
  assert.equal(refs.itemFromMatch(match, 'MXN', money.NO_RATES).simpleUnitCost, 28500);
  assert.deepEqual(Object.keys(refs.costsFrom({ ...match, components: PANEL }, 'USD', FX)), ['itemType', 'components']);

  const res = { id: 'r', code: 'T-1', name: 'Tornillo', category: 'material', uom: 'pza', unitCost: 0.85, currency: 'MXN' };
  const comp = refs.componentFromCatalog(res, 'USD', FX);
  assert.deepEqual([comp.unitCost, comp.catalogItemId, comp.wastePct], [0.0425, 'r', 5]);

  const two = budget('a', { sections: [{ id: 's1', title: 'A', items: [] }, { id: 's2', title: 'B', items: [] }] });
  const places = (b) => b.sections.map((s) => s.items.length);
  assert.deepEqual(places(refs.addItem(two, simple, 's2')), [0, 1]);
  assert.deepEqual(places(refs.addItem(two, simple, 'ya no existe')), [1, 0]);
  assert.deepEqual(places(refs.addItem({ ...two, sections: [] }, simple)), [1]);
});

test('las notas del catálogo no llegan a la descripción que ve el cliente', () => {
  const match = { name: 'Cemento', code: 'MAT-1', description: 'Precio de «Cocinas Alfa · REF-1»', uom: 'bulto', unitCost: 200, unitPrice: 0, currency: 'MXN', components: [], sourceLabel: 'Catálogo' };
  const listed = refs.itemFromMatch({ ...match, sourceKind: 'catalog' }, 'MXN', money.NO_RATES);
  assert.equal(listed.description, '');
  assert.equal(listed.internalNote, 'Referencia: Catálogo · Precio de «Cocinas Alfa · REF-1»');
  const archived = (description, sourceKind = 'historical') => refs.itemFromMatch({ ...match, sourceKind, description }, 'MXN', money.NO_RATES);
  assert.equal(archived('Bulto de 50 kg').description, 'Bulto de 50 kg');
  // La descripción de un documento puede traer lo que cobra el proveedor.
  for (const text of ['Placa de 12 mm. Precio de lista $16,000', 'Gris · Precio unitario US$980', 'Tarifa: 350 MXN/m²', 'Cuesta 90 pesos']) {
    const line = archived(text);
    assert.deepEqual([line.description, line.internalNote], ['', `Referencia: Catálogo · ${text}`]);
  }
  assert.equal(archived('Incluye bono de $500', 'budget').description, 'Incluye bono de $500'); // esa ya la vio un cliente
});

test('cambiar de moneda convierte todos los importes', () => {
  const pesos = budget('a', {
    discountType: 'fixed', discountValue: 500, marketAvgPerM2: 9000, marketProjectMax: 200000, priceRounding: 50,
    sections: [{ id: 's1', title: 'Muros', items: [item('1'), item('2', { itemType: 'simple', simpleUnitCost: 640, components: [] })] }],
  });
  const dollars = money.convertBudget(pesos, 'USD', FX);
  assert.deepEqual([dollars.currency, dollars.discountValue, dollars.marketAvgPerM2, dollars.marketProjectMax], ['USD', 25, 450, 10000]);
  const [upa, simple] = dollars.sections[0].items;
  assert.deepEqual([upa.components[0].unitCost, upa.simpleUnitCost, simple.simpleUnitCost], [5, undefined, 32]);
  assert.equal('marketMinPerM2' in dollars, false);
  assert.equal(dollars.priceRounding, 1, '50 pesos son 2.50 dólares: no se redondea a 50 dólares');
  assert.equal(money.convertBudget({ ...dollars, priceRounding: 10 }, 'MXN', FX).priceRounding, 10);
  const total = (b) => computeBudget(b).summary.grandTotal;
  assert.ok(Math.abs(total(dollars) * 20 - total(pesos)) < 0.2, 'solo cambia el redondeo a centavos');

  const percent = budget('a', { discountType: 'percent', discountValue: 10 });
  assert.equal(money.convertBudget(percent, 'USD', FX).discountValue, 10);
  assert.throws(() => money.convertBudget(percent, 'COP', FX), /tipo de cambio/);
});

test('un presupuesto sin importes cambia de moneda sin preguntar', () => {
  const empty = budget('a', { sections: [{ id: 's1', title: 'A', items: [item('1', { components: [], simpleUnitCost: 0 })] }] });
  assert.equal(money.hasPrices(empty), false);
  assert.equal(money.hasPrices({ ...empty, discountType: 'percent', discountValue: 10 }), false);
  assert.equal(money.hasPrices({ ...empty, discountType: 'fixed', discountValue: 10 }), true);
  assert.equal(money.hasPrices({ ...empty, marketAvgPerM2: 9000 }), true);
  assert.equal(money.hasPrices(budget('a')), true);
});

test('lo que sale de un plano se convierte según la moneda de cada precio elegido', () => {
  const candidate = (currency, unitCost, components = []) => ({ name: `En ${currency}`, sourceLabel: 'Obra', code: '', uom: 'm2', currency, unitCost, unitPrice: 0, components });
  const found = (concept, extra) => ({ concept, section: 'Muros', uom: 'm2', quantity: 10, confidence: 'alta', suggestedIndex: 0, ...extra });
  const rows = rowsFromItems([
    found('Muro', { candidates: [candidate('USD', 30)] }),
    found('Plafón', { candidates: [candidate('MXN', 400, PANEL)] }),
    found('Sin precio', { candidates: [] }),
    found('Descartada', { candidates: [candidate('COP', 9)], selected: false }),
  ], 'x');
  assert.deepEqual(chosenCurrencies(rows), ['USD', 'MXN']);
  assert.equal(estimateCost(rows, 'MXN', FX), 10 * 600 + 10 * 400);
  assert.equal(estimateCost(rows, 'MXN', money.NO_RATES), null);

  const next = applyRows(budget('a'), rows, { target: 'auto', fx: FX });
  const added = next.sections[0].items.slice(2);
  assert.deepEqual(added.map((it) => [it.name, it.itemType, it.simpleUnitCost]), [['Muro', 'simple', 600], ['Plafón', 'upa', 0], ['Sin precio', 'simple', 0]]);
  assert.equal(added[1].components[0].unitCost, 100);
  assert.throws(() => applyRows(budget('a'), rows, { target: 'auto', fx: money.NO_RATES }), /tipo de cambio/);
});

test('la cartera suma en una moneda, sin rechazados, y deja fuera lo que no puede convertir', () => {
  // Cada presupuesto: costo 400, venta 528, total con IVA 612.48
  const all = [
    budget('a', { status: 'sent', validUntil: '2026-12-01' }),
    budget('b', { status: 'sent', validUntil: '2026-12-31', currency: 'USD' }),
    budget('c', { status: 'approved' }),
    budget('d', { status: 'rejected' }),
    budget('e', { status: 'approved', currency: 'COP' }),
  ].map(computeBudget);
  const p = summarizePortfolio(all, 'MXN', FX, '2026-12-22');
  assert.deepEqual(p.rows.map((r) => [r.budget.id, r.total]), [['b', 12249.6], ['a', 612.48], ['c', 612.48], ['d', 612.48], ['e', null]]);
  assert.deepEqual(p.missing, [{ currency: 'COP', count: 1 }]);
  assert.deepEqual([p.active.count, p.sent.count, p.sent.expired, p.approved.count], [3, 2, 1, 1]);
  assert.equal(Math.round(p.active.total * 100), Math.round(612.48 * 22 * 100));
  assert.equal(Math.round(p.marginPct * 100) / 100, 16.67);
  assert.deepEqual(p.costs.map((c) => [c.label, c.value, c.pct]), [['Materiales', 8800, 100]]);
});

test('una cartera vacía no divide entre cero', () => {
  const p = summarizePortfolio([], 'MXN', FX, '2026-12-22');
  assert.deepEqual([p.marginPct, p.active.total, p.costs, p.missing], [null, 0, [], []]);
});

/** Un servidor de mentira que solo atiende a quien tenga sesión, y la sesión de la pestaña que lo consulta. */
const withServer = () => {
  const server = { signedIn: '', log: [], asked: 0 };
  const session = createSession(() => server.asked++);
  const call = (name, changes, turns = 1) =>
    session.send(async () => {
      const who = server.signedIn;
      for (let i = 0; i < turns; i++) await tick();
      server.log.push(`${name}:${who || '401'}`);
      return { status: who ? 200 : 401 };
    }, changes);
  const enter = (who) => {
    server.signedIn = who;
    session.open(who);
  };
  return { server, session, call, enter };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const wait = async () => { for (let i = 0; i < 5; i++) await tick(); };

test('si vence la sesión, lo que se estaba guardando espera y se completa al volver a entrar', async () => {
  const { server, session, call, enter } = withServer();
  enter('ana');
  server.signedIn = '';
  const both = Promise.all([call('guardar', true), call('leer')]);
  await wait();
  assert.equal(server.asked, 1, 'se pide entrar una sola vez');
  assert.equal(session.expired, true);

  const later = call('otra', true);
  await wait();
  assert.deepEqual(server.log, ['guardar:401', 'leer:401'], 'mientras tanto no se envía nada más');

  enter('ana');
  assert.deepEqual((await both).map((r) => r.status), [200, 200]);
  assert.equal((await later).status, 200);
  assert.equal(session.expired, false);
  assert.deepEqual(server.log.slice(2).sort(), ['guardar:ana', 'leer:ana', 'otra:ana']);
});

test('una respuesta atrasada no vuelve a pedir que entre, y otro vencimiento sí', async () => {
  const { server, call, enter } = withServer();
  enter('ana');
  server.signedIn = '';
  const first = call('primera');
  const slow = call('lenta', false, 12);
  await wait();
  assert.deepEqual([server.asked, server.log], [1, ['primera:401']]);
  enter('ana'); // vuelve a entrar mientras la lenta sigue en camino
  assert.deepEqual([(await first).status, (await slow).status], [200, 200]);
  assert.ok(server.log.includes('lenta:401'));
  assert.equal(server.asked, 1);

  server.signedIn = '';
  const third = call('tercera');
  await wait();
  assert.equal(server.asked, 2);
  enter('ana');
  assert.equal((await third).status, 200);
});

test('si vuelve a entrar otra cuenta, no se guarda a su nombre lo que no hizo', async () => {
  const { server, call, enter } = withServer();
  enter('ana');
  server.signedIn = '';
  const save = call('guardar', true);
  const read = call('leer');
  await wait();
  enter('luis');
  await assert.rejects(save, /otra cuenta/);
  assert.equal((await read).status, 200);
  assert.equal(server.log.includes('guardar:luis'), false);
  assert.equal((await call('guardar', true)).status, 200, 'lo que haga después sí se guarda');
});

test('sin sesión de Google no hay a quién esperar: la petición falla en el momento', async () => {
  const { server, session, call, enter } = withServer();
  assert.equal((await call('guardar', true)).status, 401);
  enter('ana');
  session.close();
  server.signedIn = '';
  assert.equal((await call('guardar', true)).status, 401);
  assert.equal(server.asked, 2);
  assert.equal(session.expired, false);
});

const listed = (id, extra = {}) => ({ id, code: 'MAT-1', name: 'Cemento Portland', category: 'material', domain: 'general', uom: 'bulto', unitCost: 10, currency: 'USD', supplier: 'Materiales Delta', notes: '', updatedAt: 'x', ...extra });
const found = (name, extra = {}) => ({ code: '', name, category: 'material', uom: 'pza', cost: 100, basis: 'price', detail: '', uses: 1, costRange: null, match: null, ...extra });
const matched = (kind, item, comparable = true) => ({ match: { kind, item, comparable } });
const intakeDoc = { id: 'd1', title: 'Cocinas Alfa · REF-1', domain: 'manufacturing', currency: 'MXN' };
const everyone = { supplier: 'Cocinas Alfa', percent: 100 };
const rowsOf = (...inputs) => intake.rowsFrom({ doc: intakeDoc, supplier: '', inputs, unpriced: 0 });

test('de un documento entran solos los insumos nuevos; lo que ya está espera a que alguien decida', () => {
  const rows = rowsOf(found('Horno'), found('Cocina completa', { uom: 'lote' }), found('Cemento gris', matched('similar', listed('a'))), found('Cemento Portland', matched('same', listed('b'))));
  assert.deepEqual(rows.map((r) => [r.include, r.mode]), [[true, 'add'], [false, 'add'], [false, 'add'], [false, 'update']]);
});

test('compara el precio del documento con el del catálogo en la misma moneda', () => {
  const fx = { base: 'MXN', rates: { USD: { rate: 18, updatedAt: '2026-01-01T00:00:00Z' } } };
  const group = (cost, percent = 100, rates = fx) => intake.groupOf(found('Cemento', { cost, ...matched('same', listed('a')) }), intakeDoc, percent, rates);
  assert.equal(group(180), 'equal');
  assert.equal(group(184), 'equal'); // el tipo de cambio se mueve: 2 % no es otro precio
  assert.equal(group(200), 'price');
  assert.equal(group(360, 50), 'equal'); // el costo es la mitad de lo que dice el documento
  assert.equal(group(180, 100, money.NO_RATES), 'price'); // sin tipo de cambio no se da por igual
  const pesos = (cost) => intake.groupOf(found('Cemento', { cost, ...matched('same', listed('a', { unitCost: 180, currency: 'MXN' })) }), intakeDoc, 100, fx);
  assert.deepEqual([pesos(180.5), pesos(184)], ['equal', 'price']);
  assert.equal(intake.groupOf(found('Horno'), intakeDoc, 100, fx), 'new');
  assert.equal(intake.groupOf(found('Cemento', { cost: 180, ...matched('similar', listed('a')) }), intakeDoc, 100, fx), 'similar');
});

test('un insumo nuevo lleva los datos del documento y lo que la persona corrigió', () => {
  const [row] = rowsOf(found('Horno', { code: 'H-60', cost: 9000, detail: 'De 60 cm' }));
  assert.deepEqual(intake.draftOf(row, intakeDoc, everyone), {
    code: 'H-60', name: 'Horno', category: 'material', domain: 'manufacturing', uom: 'pza', unitCost: 9000, currency: 'MXN',
    supplier: 'Cocinas Alfa', notes: 'De 60 cm · Precio de «Cocinas Alfa · REF-1»',
  });
  const edited = { ...row, edits: { name: 'Horno eléctrico', supplier: '' } };
  const draft = intake.draftOf(edited, intakeDoc, { ...everyone, percent: 60 });
  assert.deepEqual([draft.name, draft.supplier, draft.unitCost], ['Horno eléctrico', '', 5400]);
  // El porcentaje solo se aplica a lo que salió de un precio de venta, y no a un costo escrito a mano.
  assert.equal(intake.draftOf({ ...row, edits: { unitCost: 7000 } }, intakeDoc, { ...everyone, percent: 60 }).unitCost, 7000);
  const [real] = rowsOf(found('Horno', { cost: 9000, basis: 'cost' }));
  assert.equal(intake.draftOf(real, intakeDoc, { ...everyone, percent: 60 }).unitCost, 9000);
});

test('actualizar un precio conserva lo demás del insumo y anota de dónde salió, una sola vez', () => {
  const item = listed('a', { notes: 'Bulto de 50 kg · Precio de «Cotización vieja»' });
  const [row] = rowsOf(found('Cemento gris', { cost: 215, ...matched('similar', item) }));
  const draft = intake.draftOf(intake.choose(row, 'update'), intakeDoc, everyone);
  assert.deepEqual(draft, {
    id: 'a', code: 'MAT-1', name: 'Cemento Portland', category: 'material', domain: 'general', uom: 'bulto', unitCost: 215, currency: 'MXN',
    supplier: 'Materiales Delta', notes: 'Bulto de 50 kg · Precio de «Cocinas Alfa · REF-1»',
  });
  assert.equal(intake.draftOf(intake.choose(row, 'add'), intakeDoc, everyone).id, undefined);
});

test('lo que ya se dijo que era el mismo no se vuelve a preguntar', () => {
  const kind = (notes, comparable = true) => rowsOf(found('Cemento gris', matched('similar', listed('a', { notes }), comparable)))[0].input.match.kind;
  assert.equal(kind('Bulto de 50 kg · Precio de «Cocinas Alfa · REF-1»'), 'same');
  assert.equal(kind('Precio de «Otra cotización»'), 'similar');
  assert.equal(kind('Precio de «Cocinas Alfa · REF-1»', false), 'similar');
});

test('al cambiar entre el mismo y otro, lo corregido para uno no se queda en el otro', () => {
  const [row] = rowsOf(found('Cemento gris', matched('similar', listed('a'))));
  const asOther = { ...intake.choose(row, 'add'), edits: { name: 'Cemento gris 50 kg', unitCost: 210 } };
  assert.equal(asOther.include, true);
  assert.deepEqual(intake.choose(asOther, 'add'), { ...asOther, include: false }); // elegir lo mismo otra vez lo deja fuera
  assert.deepEqual(intake.choose(asOther, 'update').edits, { unitCost: 210 });
});

test('marcar todos agrega los nuevos y actualiza los que ya están; otra vez los quita', () => {
  const news = rowsOf(found('Horno'), found('Cocina completa', { uom: 'lote' }));
  const old = rowsOf(found('Cemento', matched('same', listed('a'))), found('Arena', matched('same', listed('b'))));
  const state = (rows) => rows.map((r) => (r.include ? r.mode : '-'));
  assert.deepEqual(state(intake.toggleAll(news)), ['add', 'add']);
  assert.deepEqual(state(intake.toggleAll(intake.toggleAll(news))), ['-', '-']);
  // El que se iba a agregar aparte también pasa a actualizarse.
  assert.deepEqual(state(intake.toggleAll([intake.choose(old[0], 'add'), old[1]])), ['update', 'update']);
});

test('dice qué falta antes de guardar y cuenta lo que se hizo', () => {
  const same = matched('similar', listed('a'));
  const [horno, gris, blanco] = rowsOf(found('Horno'), found('Cemento gris', same), found('Cemento blanco', same));
  const problem = (...rows) => intake.firstProblem(rows, intakeDoc, everyone)?.message ?? '';
  assert.equal(problem(horno, gris, blanco), '');
  assert.match(problem({ ...horno, edits: { name: ' ' } }), /sin nombre/);
  assert.match(problem({ ...horno, edits: { unitCost: 0 } }), /Falta el costo de «Horno»/);
  assert.equal(problem({ ...horno, include: false, edits: { unitCost: 0 } }), '');
  const both = [intake.choose(gris, 'update'), intake.choose(blanco, 'update')];
  assert.match(problem(...both), /Dos renglones cambian el precio de «Cemento Portland»/);

  assert.equal(intake.describeChoice([gris]), '');
  assert.equal(intake.describeChoice([horno]), 'Agregar un insumo');
  assert.equal(intake.describeChoice([horno, intake.choose(gris, 'add'), both[1]]), 'Agregar 2 y actualizar 1');
  assert.equal(intake.describeChoice(both), 'Actualizar 2 precios');
  assert.equal(intake.describeSaved([horno, ...both]), 'Se agregó un insumo al catálogo. Se actualizaron 2 precios.');
});
