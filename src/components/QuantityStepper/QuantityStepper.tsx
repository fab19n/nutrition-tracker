import { Minus, Plus } from 'lucide-react';
import { fmtQuantity } from '@/domain/format';
import { halfStepDown, halfStepUp } from '@/domain/meal';
import styles from './QuantityStepper.module.css';

export const MAX_QUANTITY = 20;

export interface QuantityStepperProps {
  /** Names the buttons: "Ayam goreng". */
  name: string;
  value: number;
  onChange: (value: number) => void;
}

/** − ×1 +, in halves from ½. An amount outside that (a tablespoon off a label) keeps its value until it's stepped. */
export function QuantityStepper({ name, value, onChange }: QuantityStepperProps) {
  const min = Math.min(0.5, value);
  const max = Math.max(MAX_QUANTITY, value);
  return (
    <div className={styles.stepper} role="group" aria-label={`${name} amount`}>
      <button type="button" className={styles.step} aria-label={`Less ${name}`} disabled={value <= min} onClick={() => onChange(halfStepDown(value, min))}>
        <Minus size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      <output className={styles.amount} aria-live="polite">
        {fmtQuantity(value)}
      </output>
      <button type="button" className={styles.step} aria-label={`More ${name}`} disabled={value >= max} onClick={() => onChange(halfStepUp(value, max))}>
        <Plus size={16} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}
