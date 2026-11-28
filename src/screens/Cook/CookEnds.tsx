/** Where cooking a dish ends up besides its steps: saved (with a way back to the others), or gone. */
import { useEffect, useRef } from 'react';
import { SearchX } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState/EmptyState';
import { Button } from '@/components/ui/Button';
import type { CookDraft } from '@/cook/types';
import type { Id } from '@/domain/types';
import styles from './Cook.module.css';

interface ContinueButtonsProps {
  cooks: readonly CookDraft[];
  onContinue: (cookId: Id) => void;
  /** The first is the main action. */
  lead?: boolean;
}

function ContinueButtons({ cooks, onContinue, lead }: ContinueButtonsProps) {
  return cooks.map((cook, index) => (
    <Button key={cook.id} variant={lead && index === 0 ? 'primary' : 'secondary'} size="md" onClick={() => onContinue(cook.id)}>
      Continue cooking · {cook.name}
    </Button>
  ));
}

/** What the saved panel says, kept in the history entry so a reload still shows it. */
export interface SavedDish {
  /** The cook that was saved: the address the panel shows at. */
  cookId: Id;
  potId: Id;
  name: string;
  /** "About 8 servings · ~500 kcal a serving", ready to show. */
  detail: string;
  /** Saved already cleared: its pot photo was too old. */
  cleared?: boolean;
}

export interface SavedPanelProps {
  saved: SavedDish;
  /** The dishes still being cooked, the one used last first. */
  others: readonly CookDraft[];
  onContinue: (cookId: Id) => void;
  onSeePot: () => void;
  onPlate: () => void;
}

/** Saved to the fridge while other dishes are still cooking: the way back to them. */
export function SavedPanel({ saved, others, onContinue, onSeePot, onPlate }: SavedPanelProps) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  return (
    <div className={styles.saved}>
      <h2 ref={title} tabIndex={-1} className={['t-card-headline', styles.savedTitle].join(' ')}>
        {saved.name} {saved.cleared ? 'is saved, already cleared' : 'is in the fridge'}
      </h2>
      <p className={styles.hint}>{saved.detail}</p>
      <ContinueButtons cooks={others} onContinue={onContinue} lead />
      {saved.cleared ? null : (
        <Button variant={others.length > 0 ? 'secondary' : 'primary'} size="md" onClick={onPlate}>
          Make my plate
        </Button>
      )}
      <Button variant="ghost" size="md" onClick={onSeePot}>
        See the pot
      </Button>
    </div>
  );
}

export interface MissingDishProps {
  others: readonly CookDraft[];
  onContinue: (cookId: Id) => void;
  onNew: () => void;
  onPots: () => void;
}

/** The address of a dish that was saved or discarded (an old link, or Back after saving). */
export function MissingDish({ others, onContinue, onNew, onPots }: MissingDishProps) {
  return (
    <div className={styles.block}>
      <EmptyState
        icon={<SearchX />}
        headline="This dish isn't here"
        body="It may have been saved to the fridge or discarded."
        actionLabel="Start a new dish"
        onAction={onNew}
      />
      <ContinueButtons cooks={others} onContinue={onContinue} />
      <Button variant="ghost" size="md" onClick={onPots}>
        Open pots
      </Button>
    </div>
  );
}
