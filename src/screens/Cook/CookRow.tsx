import { Check, CircleAlert, Ellipsis, Pencil } from 'lucide-react';
import { SourceTag } from '@/components/SourceTag/SourceTag';
import { Card } from '@/components/ui/Card';
import {
  asksHowMuch,
  duplicateOfRow,
  needsAmount,
  needsCheck,
  selectedPackChoice,
  weightText,
  type DuplicateAnswer,
  type PackChoice,
} from '@/cook/ingredients';
import type { CookIngredient } from '@/cook/types';
import { ROUGH_GUESS_NOTE, aboutWeight, isRawRice, packOptions, rowElementId, rowKcalText, weightLine } from './cookModel';
import styles from './Cook.module.css';

/** What a row opens: the sheet's first page. */
export type RowSheetMode = 'menu' | 'weight' | 'check' | 'amount' | 'edit' | 'move' | 'split';

export interface CookRowProps {
  row: CookIngredient;
  /** All the dish's rows, to name the one a "Same one, or more?" points at. */
  rows: readonly CookIngredient[];
  onOpen: (mode: RowSheetMode) => void;
  /** A pack chip: that much of the pack went in. */
  onPackChoice: (choice: PackChoice) => void;
  onDuplicate: (answer: DuplicateAnswer) => void;
}

interface HowMuchProps {
  row: CookIngredient;
  onPackChoice: (choice: PackChoice) => void;
  onGrams: () => void;
}

/** "How much went in?": All · ½ · ¼ of a pack, or a weight. */
function HowMuch({ row, onPackChoice, onGrams }: HowMuchProps) {
  const options = packOptions(row);
  const selected = selectedPackChoice(row);
  const typed = row.grams !== undefined && selected === undefined;
  const rice = isRawRice(row);
  const gramsLabel = rice ? 'Cups or grams' : options.length > 0 ? 'Grams' : 'Enter grams';
  return (
    <div className={styles.question} role="group" aria-label={`How much ${row.name} went in?`}>
      <p className={styles.questionText}>
        How much went in?
        {row.packGrams !== undefined && options.length > 0 ? (
          <span className={styles.questionNote}>
            {row.packShare ? "This dish's share of the pack" : 'The whole pack'} is {aboutWeight(row.packGrams)}.
          </span>
        ) : null}
      </p>
      <div className={styles.choices}>
        {options.map((option) => {
          const on = selected === option.choice;
          return (
            <button
              key={option.choice}
              type="button"
              className={[styles.choice, on ? styles.choiceOn : ''].filter(Boolean).join(' ')}
              aria-pressed={on}
              aria-label={option.spoken}
              onClick={() => onPackChoice(option.choice)}
            >
              {on ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : null}
              {option.label}
            </button>
          );
        })}
        <button
          type="button"
          className={[styles.choice, styles.choiceWide, typed ? styles.choiceOn : ''].filter(Boolean).join(' ')}
          aria-label={`${gramsLabel} of ${row.name}`}
          onClick={onGrams}
        >
          {typed ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : null}
          {gramsLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * One ingredient while cooking: its weight and where that came from, its kcal, and whatever it
 * still asks (how much went in, whether the weight is right, whether it's a repeat). Tapping the
 * weight changes it; the other actions are behind "More options".
 */
export function CookRow({ row, rows, onOpen, onPackChoice, onDuplicate }: CookRowProps) {
  const waiting = needsAmount(row);
  const check = needsCheck(row);
  const repeats = duplicateOfRow(row, rows);
  const weighed = row.per100g !== undefined;
  const line = weightLine(row);
  const rough = row.roughGuess === true;

  return (
    <li id={rowElementId(row.id)} tabIndex={-1} aria-label={row.name}>
      <Card radius="card" padding="12px 14px" ring={waiting || check || repeats || rough ? 'amber' : null}>
        <div className={styles.rowHead}>
          <span className={styles.rowName}>
            {row.name}
            <SourceTag source={row.source} className={styles.tag} />
          </span>
          <span className={[styles.rowKcal, waiting ? styles.rowKcalNone : ''].filter(Boolean).join(' ')}>{rowKcalText(row)}</span>
        </div>
        <div className={styles.rowLine}>
          <button
            type="button"
            className={styles.weight}
            aria-label={`${weighed ? 'Change the weight' : 'Change the amount'} of ${row.name}: ${line}`}
            onClick={() => onOpen(weighed ? 'weight' : 'amount')}
          >
            <span>{line}</span>
            <Pencil size={16} strokeWidth={2} aria-hidden="true" />
          </button>
          <button type="button" className={styles.iconButton} aria-label={`More options for ${row.name}`} onClick={() => onOpen('menu')}>
            <Ellipsis size={22} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        {rough ? (
          <p className={styles.flag}>
            <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
            {ROUGH_GUESS_NOTE}
          </p>
        ) : null}

        {waiting ? (
          <p className={styles.flag}>
            <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
            Needs an amount. It counts as 0 until you say.
          </p>
        ) : null}
        {waiting || asksHowMuch(row) ? <HowMuch row={row} onPackChoice={onPackChoice} onGrams={() => onOpen('weight')} /> : null}

        {check && row.grams !== undefined ? (
          <button
            type="button"
            className={styles.checkButton}
            aria-label={`Check weight of ${row.name}: about ${weightText(row.grams)}`}
            onClick={() => onOpen('check')}
          >
            <CircleAlert size={18} strokeWidth={2} aria-hidden="true" />
            Check weight
          </button>
        ) : null}

        {repeats ? (
          <div className={styles.question} role="group" aria-label={`${row.name}: same one, or more?`}>
            <p className={styles.questionText}>
              Same one, or more?
              <span className={styles.questionNote}>
                This looks like the {repeats.name} already added ({weightLine(repeats)}).
              </span>
            </p>
            <div className={styles.choices}>
              <button type="button" className={[styles.choice, styles.choiceWide].join(' ')} onClick={() => onDuplicate('same')}>
                Same one
              </button>
              <button type="button" className={[styles.choice, styles.choiceWide].join(' ')} onClick={() => onDuplicate('more')}>
                More
              </button>
            </div>
          </div>
        ) : null}
      </Card>
    </li>
  );
}
