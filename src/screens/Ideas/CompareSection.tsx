import { useId, useRef, useState } from 'react';
import { CompareCard, type CompareNumbers } from '@/components/CompareCard/CompareCard';
import { LogInput } from '@/components/LogInput/LogInput';
import { afterThis } from '@/components/RangeTotal/afterThis';
import { Button } from '@/components/ui/Button';
import { normaliseName } from '@/data/catalogue';
import type { MealRoom } from '@/db/insightsData';
import { compareVerdict, joinNames, MAX_COMPARED, type ComparableMeal } from '@/domain/compare';
import { fmtApprox, fmtInt, fmtRange, roundTo10 } from '@/domain/format';
import { hasMacros, itemsRange, mealMacros } from '@/domain/meal';
import { fitFor } from '@/domain/suggestions';
import { clipText } from '@/domain/text';
import { useOnline } from '@/screens/Log/hooks';
import { itemDisplayName } from '@/screens/Log/library';
import { mealMacrosLabel } from '@/screens/Log/macros';
import type { ComparedMeal, Comparison } from '@/state/ui';
import styles from './IdeasScreen.module.css';

export const COMPARE_PLACEHOLDER = 'grilled salmon or beef burger';
const HINT = 'Put “or” between meals';
const NEED_TWO = 'Add another meal after “or”';
/** Longer names are cut in the sentence; the card has the whole one. */
const VERDICT_NAME_CHARS = 40;

function displayName(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function comparable(meal: ComparedMeal): ComparableMeal {
  const macros = mealMacros({ items: meal.items, finished: 'all' });
  const out: ComparableMeal = { name: clipText(displayName(meal.text), VERDICT_NAME_CHARS, '…'), kcal: macros.kcal };
  if (meal.items.every(hasMacros)) out.proteinG = macros.proteinG;
  return out;
}

function numbersFor(meal: ComparedMeal, room: MealRoom): CompareNumbers {
  const { kcal } = comparable(meal);
  const numbers: CompareNumbers = { kcalLabel: `${fmtApprox(roundTo10(kcal))} kcal`, rangeLabel: `likely ${fmtRange(itemsRange(meal.items))}` };
  const macros = mealMacrosLabel({ items: meal.items, finished: 'all' });
  if (macros) numbers.macrosLabel = macros;
  if (room.leftTodayKcal !== null) {
    numbers.fit = fitFor(kcal, room.leftTodayKcal);
    // The same line Review shows before you save.
    numbers.afterLabel = afterThis({ eatenTodayKcal: room.eatenTodayKcal, mealKcal: kcal, leftTodayKcal: room.leftTodayKcal, savedKcal: room.savedKcal }).line;
  }
  return numbers;
}

/** "Salmon, nasi putih", when it isn't simply what was typed. */
function detailFor(meal: ComparedMeal): string | undefined {
  const names = meal.items.map(itemDisplayName).join(', ');
  return names && normaliseName(names) !== normaliseName(meal.text) ? names : undefined;
}

export interface CompareSectionProps {
  room: MealRoom;
  comparison: Comparison | null;
  /** False when the text names fewer than two meals. */
  onCompare: (text: string) => boolean;
  onRetry: () => void;
  onClear: () => void;
  onLog: (meal: ComparedMeal) => void;
}

/** S36 "Deciding between meals?": type them with "or" between, and see each against what's left today. */
export function CompareSection({ room, comparison, onCompare, onRetry, onClear, onLog }: CompareSectionProps) {
  const headingId = useId();
  const online = useOnline();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Try again and Clear go away when pressed; the heading keeps the place (and no keyboard opens).
  const keepPlace = () => headingRef.current?.focus({ preventScroll: true });
  const [text, setText] = useState(() => comparison?.meals.map((m) => m.text).join(' or ') ?? '');
  const [needTwo, setNeedTwo] = useState(false);

  const meals = comparison?.meals ?? [];
  const busy = meals.some((m) => m.status === 'estimating');
  const ready = meals.filter((m) => m.status === 'ready');
  const leftOut = meals.filter((m) => m.status === 'unknown').map((m) => clipText(displayName(m.text), VERDICT_NAME_CHARS, '…'));
  const verdict = busy ? undefined : compareVerdict(ready.map(comparable), room.leftTodayKcal, leftOut.length > 0);

  return (
    <section className={styles.compare} aria-labelledby={headingId}>
      <h2 ref={headingRef} tabIndex={-1} id={headingId} className={`t-section ${styles.sectionTitle}`}>
        Deciding between meals?
      </h2>
      <LogInput
        value={text}
        onChange={(next) => {
          setText(next);
          setNeedTwo(false);
        }}
        onSubmit={(value) => setNeedTwo(!onCompare(value))}
        label="Meals to compare"
        placeholder={COMPARE_PLACEHOLDER}
        hint={needTwo ? NEED_TWO : HINT}
        sendLabel="Compare"
        sendingLabel="Comparing…"
        sending={busy}
        offline={!online}
      />
      <p className="sr-only" role="status">
        {needTwo ? NEED_TWO : ''}
      </p>
      <div aria-live="polite">
        {verdict ? <p className={styles.verdict}>{verdict}</p> : null}
        {verdict && leftOut.length > 0 ? <p className={styles.compareNote}>{`Leaves out ${joinNames(leftOut)}.`}</p> : null}
        {meals.length > 0 && !busy && !verdict ? (
          <p className="sr-only">{`Couldn't estimate ${joinNames(leftOut)}, so there's nothing to compare yet.`}</p>
        ) : null}
        {comparison?.cut ? <p className={styles.compareNote}>{`Comparing the first ${fmtInt(MAX_COMPARED)}.`}</p> : null}
      </div>
      {meals.map((meal) => {
        const detail = detailFor(meal);
        return (
          <CompareCard
            key={meal.id}
            name={displayName(meal.text)}
            {...(detail ? { detail } : {})}
            {...(meal.note ? { note: meal.note } : {})}
            {...(meal.status === 'ready' ? { numbers: numbersFor(meal, room), onLog: () => onLog(meal) } : {})}
          />
        );
      })}
      {meals.length > 0 && !busy ? (
        <div className={styles.compareActions}>
          {meals.some((m) => m.status === 'unknown' && !m.final) ? (
            <Button variant="secondary" size="md" onClick={() => {
                keepPlace();
                onRetry();
              }}
            >
              Try again
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              keepPlace();
              setText('');
              setNeedTwo(false);
              onClear();
            }}
          >
            Clear comparison
          </Button>
        </div>
      ) : null}
    </section>
  );
}
