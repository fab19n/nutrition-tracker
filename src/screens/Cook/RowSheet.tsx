/**
 * Everything one ingredient row can be asked to do, in one sheet: a menu of big buttons, and a
 * page each for the weight, the "Check" question, the name and kcal, Move to… and Split. It stays
 * one sheet as its page changes, so closing it returns focus to what opened it.
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRightLeft, Check, Pencil, Scale, Split, Trash2 } from 'lucide-react';
import { BottomSheet, SheetTitle } from '@/components/BottomSheet/BottomSheet';
import { editResult, parseKcalInput, type IngredientEdit } from '@/components/IngredientRow/IngredientRow';
import { Button } from '@/components/ui/Button';
import {
  CHECK_ERROR_SHARE,
  OIL_GRAMS_PER_TBSP,
  canSplit,
  isRowGrams,
  needsAmount,
  riceCupGrams,
  weightText,
  type PackChoice,
} from '@/cook/ingredients';
import type { CookDraft, CookIngredient } from '@/cook/types';
import { fmtApprox, roundTo10 } from '@/domain/format';
import { aboutWeight, isRawRice, packOptions, parseNumberInput, rowKcalText, weightLine } from './cookModel';
import type { RowSheetMode } from './CookRow';
import { MoveChoices, type DishTarget } from './MoveSheet';
import { SplitForm, type DishShare } from './SplitSheet';
import { parseTbsp } from './stepModel';
import styles from './Cook.module.css';

export interface RowSheetProps {
  /** The row it's about; undefined (nothing picked, or the row has gone) closes the sheet. */
  row: CookIngredient | undefined;
  mode: RowSheetMode;
  cook: CookDraft;
  /** The other dishes being cooked. */
  targets: readonly CookDraft[];
  busy: boolean;
  onMode: (mode: RowSheetMode) => void;
  onClose: () => void;
  onWeight: (row: CookIngredient, grams: number) => void;
  onPackChoice: (row: CookIngredient, choice: PackChoice) => void;
  onConfirm: (row: CookIngredient) => void;
  onEdit: (row: CookIngredient, edit: IngredientEdit) => void;
  onMove: (row: CookIngredient, target: DishTarget) => void;
  onSplit: (row: CookIngredient, shares: DishShare[]) => void;
  onRemove: (row: CookIngredient) => void;
}

export function RowSheet(props: RowSheetProps) {
  const { row, mode, onClose } = props;
  return (
    <BottomSheet open={row !== undefined} onClose={onClose} title="Ingredient">
      {row ? <Page key={`${row.id}:${mode}`} {...props} row={row} /> : null}
    </BottomSheet>
  );
}

/** A page of the sheet. One without a field of its own takes the focus, so it isn't lost with the last page's button. */
function Page(props: RowSheetProps & { row: CookIngredient }) {
  const { row, mode, cook, targets, busy, onMode, onClose } = props;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const page = ref.current;
    if (page && !page.contains(document.activeElement)) page.focus({ preventScroll: true });
  }, []);

  return (
    <div ref={ref} tabIndex={-1} className={styles.sheetBody}>
      {mode === 'menu' ? (
        <Menu row={row} onMode={onMode} onRemove={() => props.onRemove(row)} />
      ) : mode === 'weight' || mode === 'check' ? (
        <WeightForm
          row={row}
          check={mode === 'check'}
          onSave={(grams) => props.onWeight(row, grams)}
          onPackChoice={(choice) => props.onPackChoice(row, choice)}
          onConfirm={() => props.onConfirm(row)}
          onCancel={onClose}
        />
      ) : mode === 'amount' || mode === 'edit' ? (
        <EditForm row={row} focusAmount={mode === 'amount'} onSave={(edit) => props.onEdit(row, edit)} onCancel={onClose} />
      ) : mode === 'move' ? (
        <>
          <SheetTitle>Move {row.name} to…</SheetTitle>
          <MoveChoices targets={targets} onPick={(target) => props.onMove(row, target)} />
        </>
      ) : (
        <SplitForm row={row} cook={cook} targets={targets} busy={busy} onSplit={(shares) => props.onSplit(row, shares)} onCancel={onClose} />
      )}
    </div>
  );
}

interface MenuProps {
  row: CookIngredient;
  onMode: (mode: RowSheetMode) => void;
  onRemove: () => void;
}

function Menu({ row, onMode, onRemove }: MenuProps) {
  const weighed = row.per100g !== undefined;
  const item = (label: string, icon: ReactNode, onClick: () => void, danger?: boolean) => (
    <li>
      <button type="button" className={[styles.menuButton, danger ? styles.menuDanger : ''].filter(Boolean).join(' ')} onClick={onClick}>
        {icon}
        <span className={styles.menuText}>{label}</span>
      </button>
    </li>
  );
  const icon = { size: 20, strokeWidth: 2, 'aria-hidden': true } as const;
  return (
    <>
      <SheetTitle>{row.name}</SheetTitle>
      <p className={styles.sheetLead}>
        {weightLine(row)} · {rowKcalText(row)}
      </p>
      <ul className={styles.menu}>
        {item(weighed ? 'Change weight' : 'Change amount', <Scale {...icon} />, () => onMode(weighed ? 'weight' : 'amount'))}
        {item('Edit name or kcal', <Pencil {...icon} />, () => onMode('edit'))}
        {item('Move to…', <ArrowRightLeft {...icon} />, () => onMode('move'))}
        {/* A row with no weight and no pack has nothing to share out yet. */}
        {canSplit(row) ? item('Split between pots', <Split {...icon} />, () => onMode('split')) : null}
        {item('Remove', <Trash2 {...icon} />, onRemove, true)}
      </ul>
    </>
  );
}

type WeightUnit = 'grams' | 'cups' | 'tbsp';

/** Raw rice can be measured by the cup, and oil or ghee by the spoon. */
const RICE_UNITS: readonly { value: WeightUnit; label: string }[] = [
  { value: 'grams', label: 'Grams' },
  { value: 'cups', label: 'Cups' },
];

const OIL_UNITS: readonly { value: WeightUnit; label: string }[] = [
  { value: 'grams', label: 'Grams' },
  { value: 'tbsp', label: 'Tbsp' },
];

const TBSP_CHOICES = [1, 2, 4, 6] as const;

const CUP_CHOICES: readonly { value: string; label: string }[] = [
  { value: '0.5', label: '½' },
  { value: '1', label: '1' },
  { value: '1.5', label: '1½' },
  { value: '2', label: '2' },
  { value: '3', label: '3' },
];

interface WeightFormProps {
  row: CookIngredient;
  /** The "Check" question: is the weight judged by eye right? */
  check: boolean;
  onSave: (grams: number) => void;
  onPackChoice: (choice: PackChoice) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A weight-based row's weight: grams, cups of raw rice, spoons of oil, or a share of its pack. */
function WeightForm({ row, check, onSave, onPackChoice, onConfirm, onCancel }: WeightFormProps) {
  const id = useId();
  const rice = isRawRice(row);
  const oil = row.isOil === true || row.group === 'oil';
  const units = rice ? RICE_UNITS : oil ? OIL_UNITS : undefined;
  // A row that was said in spoons opens in spoons.
  const [spooned] = useState(() => oil && /tbsp$/.test(row.amount) && row.grams !== undefined);
  const [unit, setUnit] = useState<WeightUnit>(spooned ? 'tbsp' : 'grams');
  const [text, setText] = useState(() => {
    if (row.grams === undefined) return '';
    return String(spooned ? Math.round((row.grams / OIL_GRAMS_PER_TBSP) * 10) / 10 : row.grams);
  });
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const packs = check ? [] : packOptions(row);
  const confirming = check && row.grams !== undefined;

  const typed = unit === 'tbsp' ? parseTbsp(text) : parseNumberInput(text);
  const grams =
    typed === undefined ? undefined : unit === 'cups' ? riceCupGrams(typed) : unit === 'tbsp' ? typed * OIL_GRAMS_PER_TBSP : typed;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (grams === undefined || !isRowGrams(grams)) {
      setError(
        unit === 'cups'
          ? 'Enter cups as a number, like 1.5.'
          : unit === 'tbsp'
            ? 'Enter tablespoons as a number, like 2.'
            : 'Enter a weight in grams, like 450.',
      );
      input.current?.focus();
      return;
    }
    onSave(grams);
  };

  const title = confirming ? 'Check the weight' : needsAmount(row) ? `How much ${row.name} went in?` : `${row.name}: weight`;
  const swing = fmtApprox(roundTo10(row.macros.kcal * CHECK_ERROR_SHARE));

  return (
    <>
      <SheetTitle>{title}</SheetTitle>
      {confirming ? (
        <>
          <p className={styles.sheetLead}>
            {row.name}: {aboutWeight(row.grams as number)}, judged by eye. A quarter more or less changes the pot by {swing} kcal.
          </p>
          <Button onClick={onConfirm}>{weightText(row.grams as number)} is about right</Button>
        </>
      ) : null}
      {packs.length > 0 ? (
        <div className={styles.choices} role="group" aria-label="Share of the pack">
          {packs.map((option) => (
            <button
              key={option.choice}
              type="button"
              className={styles.choice}
              aria-label={option.spoken}
              onClick={() => onPackChoice(option.choice)}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
      <form className={styles.sheetBody} onSubmit={submit} noValidate>
        {units ? (
          <div className={styles.choices} role="group" aria-label="Measure in">
            {units.map((option) => (
              <button
                key={option.value}
                type="button"
                className={[styles.choice, styles.choiceWide, unit === option.value ? styles.choiceOn : ''].filter(Boolean).join(' ')}
                aria-pressed={unit === option.value}
                onClick={() => {
                  if (unit === option.value) return;
                  setUnit(option.value);
                  setText('');
                  setError(null);
                }}
              >
                {unit === option.value ? <Check size={16} strokeWidth={3} aria-hidden="true" /> : null}
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        {unit === 'cups' ? (
          <div className={styles.choices} role="group" aria-label="Cups of raw rice">
            {CUP_CHOICES.map((cup) => (
              <button
                key={cup.value}
                type="button"
                className={[styles.choice, text === cup.value ? styles.choiceOn : ''].filter(Boolean).join(' ')}
                aria-pressed={text === cup.value}
                aria-label={`${cup.label} cups`}
                onClick={() => {
                  setText(cup.value);
                  setError(null);
                }}
              >
                {cup.label}
              </button>
            ))}
          </div>
        ) : null}
        {unit === 'tbsp' ? (
          <div className={styles.choices} role="group" aria-label="Tablespoons">
            {TBSP_CHOICES.map((tbsp) => (
              <button
                key={tbsp}
                type="button"
                className={[styles.choice, text === String(tbsp) ? styles.choiceOn : ''].filter(Boolean).join(' ')}
                aria-pressed={text === String(tbsp)}
                aria-label={`${tbsp} tbsp`}
                onClick={() => {
                  setText(String(tbsp));
                  setError(null);
                }}
              >
                {tbsp}
              </button>
            ))}
          </div>
        ) : null}
        <div className={styles.field}>
          <label htmlFor={`${id}-weight`} className={styles.fieldLabel}>
            {unit === 'cups'
              ? 'Cups of raw rice (rice cooker cup)'
              : unit === 'tbsp'
                ? 'Tablespoons of oil or ghee'
                : confirming
                  ? 'Or the right weight in grams'
                  : 'Weight in grams'}
          </label>
          <input
            ref={input}
            id={`${id}-weight`}
            className={[styles.input, error ? styles.invalid : ''].filter(Boolean).join(' ')}
            value={text}
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            // The keyboard would cover the quicker answers where there are some.
            autoFocus={!confirming && packs.length === 0 && !units}
            aria-invalid={error ? true : undefined}
            aria-describedby={error || unit !== 'grams' ? `${id}-note` : undefined}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
          {error ? (
            <p id={`${id}-note`} className={styles.error} role="alert">
              {error}
            </p>
          ) : unit === 'cups' ? (
            <p id={`${id}-note`} className={styles.hint} aria-live="polite">
              {grams !== undefined && isRowGrams(grams) ? `That's ${aboutWeight(grams)} of raw rice.` : 'One cup is about 200 g of raw rice.'}
            </p>
          ) : unit === 'tbsp' ? (
            <p id={`${id}-note`} className={styles.hint} aria-live="polite">
              {grams !== undefined && isRowGrams(grams) ? `That's ${aboutWeight(grams)}.` : 'One tablespoon is about 13.5 g.'}
            </p>
          ) : null}
        </div>
        <div className={styles.formActions}>
          <Button type="submit" variant={confirming ? 'secondary' : 'primary'}>
            Save weight
          </Button>
          <Button variant="ghost" size="md" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}

interface EditFormProps {
  row: CookIngredient;
  focusAmount: boolean;
  onSave: (edit: IngredientEdit) => void;
  onCancel: () => void;
}

/** Name and kcal; a row without a weight keeps its amount as text too. */
function EditForm({ row, focusAmount, onSave, onCancel }: EditFormProps) {
  const id = useId();
  const weighed = row.per100g !== undefined;
  const waiting = needsAmount(row);
  // As they were when the editor opened, so only what you changed counts.
  const [start] = useState(() => ({ name: row.name, amount: row.amount, kcal: waiting ? '' : String(Math.round(row.macros.kcal)) }));
  const [name, setName] = useState(start.name);
  const [amount, setAmount] = useState(start.amount);
  const [kcal, setKcal] = useState(start.kcal);
  const kcalInvalid = kcal.trim() !== '' && parseKcalInput(kcal) === undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!kcalInvalid) onSave(editResult(start, { name, amount, kcal }));
  };

  const note = weighed
    ? waiting
      ? 'If you set the kcal, it stops asking for a weight.'
      : 'Your kcal stays right when you change the weight.'
    : 'Change the amount and kcal follows. Or set the kcal yourself.';
  // A new name doesn't change what a weighed food is worth (a rough guess is read again).
  const nameKeepsKcal = weighed && !row.roughGuess;

  return (
    <>
      <SheetTitle>{focusAmount ? `${row.name}: amount` : `Edit ${row.name}`}</SheetTitle>
      <form className={styles.sheetBody} onSubmit={submit} noValidate>
        <div className={styles.field}>
          <label htmlFor={`${id}-name`} className={styles.fieldLabel}>
            Ingredient
          </label>
          <input
            id={`${id}-name`}
            className={styles.input}
            value={name}
            autoComplete="off"
            maxLength={80}
            aria-describedby={nameKeepsKcal ? `${id}-name-note` : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          {nameKeepsKcal ? (
            <p id={`${id}-name-note`} className={styles.hint}>
              A new name keeps the same kcal for each gram. For a different food, remove this and add it again.
            </p>
          ) : null}
        </div>
        {!weighed ? (
          <div className={styles.field}>
            <label htmlFor={`${id}-amount`} className={styles.fieldLabel}>
              Amount
            </label>
            <input
              id={`${id}-amount`}
              className={styles.input}
              value={amount}
              placeholder="3 biji"
              autoComplete="off"
              autoFocus={focusAmount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
        ) : null}
        <div className={styles.field}>
          <label htmlFor={`${id}-kcal`} className={styles.fieldLabel}>
            kcal
          </label>
          <input
            id={`${id}-kcal`}
            className={[styles.input, kcalInvalid ? styles.invalid : ''].filter(Boolean).join(' ')}
            value={kcal}
            inputMode="numeric"
            autoComplete="off"
            aria-invalid={kcalInvalid ? true : undefined}
            aria-describedby={`${id}-note`}
            onChange={(e) => setKcal(e.target.value)}
          />
          {kcalInvalid ? (
            <p id={`${id}-note`} className={styles.error} role="alert">
              Enter kcal as a number, like 350.
            </p>
          ) : (
            <p id={`${id}-note`} className={styles.hint}>
              {note}
            </p>
          )}
        </div>
        <div className={styles.formActions}>
          <Button type="submit" disabled={kcalInvalid}>
            Save
          </Button>
          <Button variant="ghost" size="md" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
