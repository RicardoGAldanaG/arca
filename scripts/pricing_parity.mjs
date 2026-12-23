// Calcula con TypeScript lo mismo que calcula el servidor, para que server/test_parity.py compruebe que coinciden.
// Lee por stdin {budgets, costs, fx} y escribe por stdout los presupuestos calculados y los costos convertidos; cada
// costo es [importe, de, a]. Requiere Node >= 23.6 (importa .ts directamente quitando los tipos).
import { convertCost } from '../src/lib/currency.ts';
import { computeBudget } from '../src/lib/pricing.ts';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

const { budgets, costs, fx } = JSON.parse(input);
process.stdout.write(
  JSON.stringify({
    budgets: budgets.map((b) => computeBudget(b)),
    costs: costs.map(([value, from, to]) => convertCost(value, from, to, fx)),
  })
);
