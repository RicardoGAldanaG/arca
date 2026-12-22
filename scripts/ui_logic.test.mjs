// Lógica de la interfaz sin pantalla: qué pasa cuando dos personas editan lo mismo y qué cambió entre dos versiones.
// La corre server/test_ui_logic.py. Requiere Node >= 23.6 (importa .ts directamente quitando los tipos).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as store from '../src/lib/budgetStore.ts';
import { compareBudgets } from '../src/lib/compare.ts';
import { formatDay, formatWhen } from '../src/lib/dates.ts';
import { rateTo, summarizePortfolio } from '../src/lib/portfolio.ts';
import { computeBudget } from '../src/lib/pricing.ts';
import { createSession } from '../src/lib/session.ts';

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
  const res = { id: 'res-1', unitCost: 150, name: 'Panel nuevo', uom: 'pza', code: 'M-1' };
  const synced = [{ id: 'a', from: 'v1', to: 'v2' }, { id: 'b', from: 'v1', to: 'v2' }, { id: 'c', from: 'v1b', to: 'v2' }];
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

const FX = { base: 'MXN', rates: { USD: { rate: 20 }, EUR: { rate: 22 } } };

test('convierte entre monedas y nunca supone 1 a 1', () => {
  assert.equal(rateTo('MXN', 'USD', FX), 20);
  assert.equal(rateTo('USD', 'MXN', FX), 1 / 20);
  assert.equal(rateTo('USD', 'EUR', FX), 22 / 20);
  assert.equal(rateTo('COP', 'COP', FX), 1);
  assert.equal(rateTo('MXN', 'COP', FX), null);
  assert.equal(rateTo('COP', 'MXN', FX), null);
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
