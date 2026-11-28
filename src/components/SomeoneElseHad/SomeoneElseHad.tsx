import { useId } from 'react';
import { servingsText } from '@/components/PotCard/PotCard';
import { Button } from '@/components/ui/Button';
import { SHARED_SERVING_CHOICES, someoneElseHad } from '@/db/pots';
import type { Pot } from '@/domain/types';
import { useInFlight } from '@/screens/inFlight';
import { useUiStore } from '@/state/ui';
import styles from './SomeoneElseHad.module.css';

export interface SomeoneElseHadProps {
  pot: Pot;
  /** Something else is saving: the buttons wait. */
  disabled?: boolean;
  className?: string;
}

/** The toast after servings go to someone else: "Someone else had ½ · 2½ left". */
export function sharedToast(taken: number, servingsLeft: number): string {
  const left = servingsLeft > 0 ? `${servingsText(servingsLeft)} left` : 'none left';
  return `Someone else had ${servingsText(taken)} · ${left}`;
}

/**
 * "Someone else had some": − ½ or − 1 serving out of a pot, with Undo. No meal is logged for you.
 * − 1 waits for a whole serving to be there; − ½ also takes whatever smaller scrap is left.
 */
export function SomeoneElseHad({ pot, disabled = false, className }: SomeoneElseHadProps) {
  const labelId = useId();
  const noteId = useId();
  const showToast = useUiStore((s) => s.showToast);
  // One share per tap: a double tap while the first save runs takes it once.
  const inFlight = useInFlight();
  const busy = disabled || inFlight.busy('share');

  const take = (servings: number) =>
    inFlight.run('share', async () => {
      try {
        const result = await someoneElseHad(pot.id, servings);
        showToast(sharedToast(result.taken, result.pot.servingsLeft), () => void result.undo());
      } catch {
        showToast("Couldn't take that out of the pot. Try again.");
      }
    });

  return (
    <div className={[styles.shared, className].filter(Boolean).join(' ')} role="group" aria-labelledby={labelId} aria-describedby={noteId}>
      <div className={styles.text}>
        <span id={labelId} className={styles.label}>
          Someone else had some
        </span>
        <span id={noteId} className={styles.note}>
          Nothing goes in your diary
        </span>
      </div>
      <div className={styles.buttons}>
        {SHARED_SERVING_CHOICES.map((servings) => (
          <Button
            key={servings}
            variant="secondary"
            size="md"
            className={styles.button}
            aria-label={`Someone else had ${servingsText(servings)} serving of ${pot.name}`}
            disabled={busy || pot.servingsLeft <= 0 || (servings >= 1 && pot.servingsLeft < servings)}
            onClick={() => void take(servings)}
          >
            − {servingsText(servings)}
          </Button>
        ))}
      </div>
    </div>
  );
}
