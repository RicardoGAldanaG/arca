// Calcula presupuestos con el motor de precios de TypeScript (src/lib/pricing.ts).
// Lee un arreglo JSON de presupuestos por stdin y escribe el arreglo calculado por stdout.
// Lo usa server/test_parity.py para comprobar que coincide con server/pricing.py.
// Requiere Node >= 23.6 (importa .ts directamente quitando los tipos).
import { computeBudget } from '../src/lib/pricing.ts';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

const budgets = JSON.parse(input);
process.stdout.write(JSON.stringify(budgets.map((b) => computeBudget(b))));
