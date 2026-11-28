import { useId, useRef, useState, type FormEvent } from 'react';
import { SheetTitle } from '@/components/BottomSheet/BottomSheet';
import { Button } from '@/components/ui/Button';
import { splitUnit, weightText } from '@/cook/ingredients';
import type { CookDraft, CookIngredient } from '@/cook/types';
import { PERCENT, checkSplit, remainderText } from './cookModel';
import { NEW_DISH, type DishTarget } from './MoveSheet';
import styles from './Cook.module.css';

export interface DishShare {
  target: DishTarget;
  /** In splitUnit(row): grams, or a fraction of the whole. */
  share: number;
}

export interface SplitFormProps {
  row: CookIngredient;
  /** The dish the row is in now. */
  cook: Pick<CookDraft, 'id' | 'name'>;
  /** The other dishes being cooked. */
  targets: readonly CookDraft[];
  onSplit: (shares: DishShare[]) => void;
  onCancel: () => void;
  busy?: boolean;
}

/**
 * "Split between pots": each dish's share, which must add up to the whole row. A row with a
 * weight is shared in grams, any other in percent. This dish keeps what the others leave, until
 * you type its share yourself.
 */
export function SplitForm({ row, cook, targets, onSplit, onCancel, busy }: SplitFormProps) {
  const id = useId();
  const unit = splitUnit(row);
  const whole = unit === 'grams' ? (row.grams ?? 0) : PERCENT;
  const suffix = unit === 'grams' ? 'g' : '%';
  const others: { target: DishTarget; name: string }[] = [
    ...targets.map((other) => ({ target: other.id, name: other.name })),
    { target: NEW_DISH, name: 'A new dish' },
  ];
  const [typed, setTyped] = useState<Record<string, string>>({});
  /** null while this dish's share is whatever the others leave. */
  const [mine, setMine] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstOther = useRef<HTMLInputElement>(null);

  const otherTexts = others.map((other) => typed[other.target] ?? '');
  const mineText = mine ?? remainderText(otherTexts, whole);
  const check = checkSplit(unit, [mineText, ...otherTexts], whole);

  const setOther = (target: DishTarget, text: string) => {
    setTyped((now) => ({ ...now, [target]: text }));
    setError(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const { shares } = check;
    if (!shares) {
      setError(check.error ?? null);
      firstOther.current?.focus();
      return;
    }
    const [kept = 0, ...given] = shares;
    onSplit(
      [
        { target: cook.id, share: kept },
        ...others.map((other, i) => ({ target: other.target, share: given[i] ?? 0 })),
      ].filter((part) => part.share > 0),
    );
  };

  const field = (key: string, label: string, value: string, onChange: (text: string) => void, first?: boolean) => (
    <div className={styles.field}>
      <label htmlFor={`${id}-${key}`} className={styles.fieldLabel}>
        {label}
      </label>
      <span className={styles.suffixed}>
        <input
          ref={first ? firstOther : undefined}
          id={`${id}-${key}`}
          className={styles.input}
          value={value}
          placeholder="0"
          inputMode="decimal"
          autoComplete="off"
          aria-describedby={`${id}-status`}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className={styles.suffix} aria-hidden="true">
          {suffix}
        </span>
      </span>
    </div>
  );

  return (
    <>
      <SheetTitle>Split between pots</SheetTitle>
      <form className={styles.sheetBody} onSubmit={submit} noValidate>
        <p className={styles.sheetLead}>
          {unit === 'grams'
            ? `${row.name}: ${weightText(whole)} altogether. Say how many grams went into each dish.`
            : `${row.name} has no weight here, so share it by percent.`}
        </p>
        <ul className={styles.shares}>
          <li className={styles.share}>
            {field('mine', `${cook.name} (this dish), ${suffix === 'g' ? 'grams' : 'percent'}`, mineText, (text) => {
              setMine(text);
              setError(null);
            })}
          </li>
          {others.map((other, i) => (
            <li key={other.target} className={styles.share}>
              {field(
                other.target,
                `${other.name}, ${suffix === 'g' ? 'grams' : 'percent'}`,
                typed[other.target] ?? '',
                (text) => setOther(other.target, text),
                i === 0,
              )}
              <button
                type="button"
                className={styles.halfButton}
                aria-label={`Give half to ${other.name}`}
                onClick={() => {
                  setMine(null);
                  // Half to this one and the rest stays here: any other share goes.
                  setTyped({ [other.target]: String(Math.round((whole / 2) * 10) / 10) });
                  setError(null);
                }}
              >
                ½
              </button>
            </li>
          ))}
        </ul>
        <p id={`${id}-status`} className={styles.shareStatus} aria-live="polite">
          {check.status}
        </p>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.formActions}>
          <Button type="submit" disabled={busy}>
            Split
          </Button>
          <Button variant="ghost" size="md" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
