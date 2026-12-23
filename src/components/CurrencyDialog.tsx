import { ArrowLeftRight, Calculator, Tag } from 'lucide-react';
import { Choice, Modal } from './Modal';
import { convertBudget, currencyOf, describeRates, missingRates } from '../lib/currency';
import { computeBudget, formatMoney } from '../lib/pricing';
import type { Budget } from '../types/budget';
import type { FxRates } from '../types/revisions';

interface CurrencyDialogProps {
  budget: Budget;
  /** Moneda a la que se va a cambiar. */
  currency: string;
  fx: FxRates;
  onConvert: () => void;
  onRelabel: () => void;
  onClose: () => void;
}

/** Un presupuesto con precios cambia de moneda: no se puede saber si los números ya eran de la nueva, así que se pregunta. */
export function CurrencyDialog({ budget, currency, fx, onConvert, onRelabel, onClose }: CurrencyDialogProps) {
  const from = currencyOf(budget);
  const total = (b: Budget) => formatMoney(computeBudget(b).summary.grandTotal, b.currency);
  const known = !missingRates([from, currency], fx).length;
  return (
    <Modal icon={ArrowLeftRight} eyebrow={budget.code} title={`Cambiar de ${from} a ${currency}`} onClose={onClose}>
      <p className="text-sm text-slate-600">Este presupuesto ya tiene precios. ¿Qué hago con ellos?</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice
          icon={Calculator}
          title="Convertir los precios"
          detail={
            known
              ? `El total pasa de ${total(budget)} a ${total(convertBudget(budget, currency, fx))}, con ${describeRates([from, currency], fx)}.`
              : 'Te pido el tipo de cambio que falta y convierto cada precio.'
          }
          onClick={onConvert}
        />
        <Choice
          icon={Tag}
          title="Solo cambiar la moneda"
          detail={`Los números se quedan igual, por si ya estaban en ${currency}. El total queda en ${total({ ...budget, currency })}.`}
          onClick={onRelabel}
        />
      </div>
    </Modal>
  );
}
