/**
 * The pot photo's result and the servings (design/cook-a-meal-spec.md §3.5, §4.3): waiting,
 * reading, failed, the result, or servings set by hand when the AI is unavailable. The ingredients
 * set the pot's total; nothing here changes it except adding a food that was left out.
 */
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Camera, Check, Minus, Plus, Scale, TriangleAlert, Trash2 } from 'lucide-react';
import { SkeletonList } from '@/components/Skeleton/Skeleton';
import { SubScreenHeader } from '@/components/TopBar/TopBar';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { chooseCookedWeight, ignoreFood, removePhoto, renameCook, retryPhoto, saveCookAsPot, setServings } from '@/cook/actions';
import { useCookQueueState } from '@/cook/appQueue';
import { MAX_ROW_NAME, cookTotal } from '@/cook/ingredients';
import { clampServings, cookedWeightCheck, servingFigures, type CookedWeightCheck } from '@/cook/maths';
import { cookBlockers, givenName, manualServingsAllowed, oilAnswered, pendingNotInList, potPhotoOf } from '@/cook/state';
import type { CookDraft, CookPhoto } from '@/cook/types';
import { db } from '@/db/db';
import { useProfile, useToday } from '@/db/hooks';
import { POT_KEEPS_DAYS, SERVING_CHOICES, SERVINGS_LIMIT } from '@/db/pots';
import { todayFor } from '@/db/selectors';
import { addDays, compareDays } from '@/domain/day';
import { fmtInt, fmtRelativeDay } from '@/domain/format';
import type { Instant, Pot } from '@/domain/types';
import { useInFlight } from '@/screens/inFlight';
import { useBlobUrl } from '@/screens/Log/hooks';
import { kcalText } from '@/screens/Pots/potModel';
import { useUiStore } from '@/state/ui';
import { TypeItSheet } from './TypeItSheet';
import {
  BLOCK_REASON,
  NAME_ERROR,
  NO_BASIS,
  SERVINGS_ERROR,
  SERVINGS_KEEP_TOTAL,
  PHOTO_HINT,
  blockerReasons,
  foodInSentence,
  gramsText,
  parseServings,
  potPhotoFailure,
  rowSummary,
  saveFailureText,
  servingsWord,
  waitingReason,
} from './stepModel';
import styles from './CookSteps.module.css';

export type SaveIntent = 'fridge' | 'plate';

export interface ServeStepProps {
  cook: CookDraft;
  photos: CookPhoto[];
  onBack(): void;
  onRetakePhoto(): void;
  /** true just before saving (which deletes the cook); false again only if nothing was saved. */
  onSaving(saving: boolean): void;
  onSaved(pot: Pot, intent: SaveIntent): void;
}

type View = 'waiting' | 'reading' | 'failed' | 'result' | 'manual' | 'noPhoto';

interface SaveRequest {
  servings: number;
  /** A name typed here and perhaps not stored yet. */
  name?: string;
}

interface Saving {
  save: (intent: SaveIntent, request: SaveRequest) => void;
  busy: boolean;
}

/** Save once, however often it's tapped. The parent hears first, because saving deletes the cook. */
function useSave({ cook, onSaving, onSaved }: Pick<ServeStepProps, 'cook' | 'onSaving' | 'onSaved'>): Saving {
  const showToast = useUiStore((s) => s.showToast);
  const inFlight = useInFlight();
  const [saved, setSaved] = useState(false);
  const done = useRef(false);

  const save = (intent: SaveIntent, { servings, name }: SaveRequest) =>
    void inFlight.run('save', async () => {
      if (done.current) return;
      onSaving(true);
      let pot: Pot | undefined;
      try {
        if (name?.trim()) await renameCook(cook.id, name);
        pot = await saveCookAsPot(cook.id, { servings });
      } catch (error) {
        onSaving(false);
        showToast(saveFailureText(error));
        return;
      }
      if (!pot) {
        onSaving(false);
        showToast('This dish was already saved or discarded.');
        return;
      }
      done.current = true;
      setSaved(true);
      onSaved(pot, intent);
    });

  return { save, busy: saved || inFlight.busy('save') };
}

interface SaveButtonsProps {
  /** What stops saving; empty when nothing does. */
  reasons: readonly string[];
  busy: boolean;
  onSave: (intent: SaveIntent) => void;
  onFix: () => void;
  /** The pot would be saved already cleared: nothing goes to the fridge, and nothing can be plated. */
  cleared?: boolean;
}

function SaveButtons({ reasons, busy, onSave, onFix, cleared }: SaveButtonsProps) {
  const reasonsId = useId();
  const blocked = reasons.length > 0;
  return (
    <div className={styles.actions}>
      <div aria-live="polite">
        {blocked ? (
          <Card radius="card" padding="14px" className={[styles.card, styles.attention].join(' ')}>
            <div className={styles.titleRow}>
              <TriangleAlert size={20} strokeWidth={2} aria-hidden="true" className={styles.titleIcon} />
              <h2 className={styles.title}>Before you can save</h2>
            </div>
            <ul id={reasonsId} className={styles.reasons}>
              {reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            <div className={styles.actions}>
              <Button variant="secondary" size="md" onClick={onFix}>
                Go back to fix it
              </Button>
            </div>
          </Card>
        ) : null}
      </div>
      <Button disabled={blocked || busy} aria-describedby={blocked ? reasonsId : undefined} onClick={() => onSave('fridge')}>
        {cleared ? 'Save as a cleared pot' : 'Save to fridge'}
      </Button>
      {cleared ? null : (
        <Button
          variant="secondary"
          disabled={blocked || busy}
          aria-describedby={blocked ? reasonsId : undefined}
          onClick={() => onSave('plate')}
        >
          Make my plate
        </Button>
      )}
    </div>
  );
}

interface NameFieldProps {
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onFocusChange: (focused: boolean) => void;
  error?: string | null;
  inputRef?: Ref<HTMLInputElement>;
}

function NameField({ value, onChange, onCommit, onFocusChange, error, inputRef }: NameFieldProps) {
  const id = useId();
  return (
    <div className={styles.field}>
      <label htmlFor={id} className={styles.fieldLabel}>
        Dish name
      </label>
      <input
        ref={inputRef}
        id={id}
        className={styles.input}
        value={value}
        maxLength={MAX_ROW_NAME}
        placeholder="Chicken curry"
        autoComplete="off"
        enterKeyHint="done"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => onFocusChange(true)}
        onBlur={() => {
          onFocusChange(false);
          onCommit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
        }}
      />
      {error ? (
        <p id={`${id}-error`} className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The name as typed: it follows the stored one while you aren't in the field. */
function useNameDraft(stored: string) {
  const [text, setText] = useState(stored);
  const focused = useRef(false);
  /** What the field showed when you went into it. */
  const entered = useRef(stored);
  useEffect(() => {
    if (!focused.current) setText(stored);
  }, [stored]);
  return {
    text,
    setText,
    onFocusChange: (value: boolean) => {
      if (value && !focused.current) entered.current = text;
      focused.current = value;
    },
    /** False when you left the field as you found it, even if the dish was named meanwhile. */
    changed: () => text !== entered.current,
  };
}

function RoundButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={styles.round} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

const minus = <Minus size={28} strokeWidth={2.5} aria-hidden="true" />;
const plus = <Plus size={28} strokeWidth={2.5} aria-hidden="true" />;

/** Why there's no number from the ingredients: only a measured water answer allows one (cook/maths.ts). */
const NO_FIGURE_WITH_MORE =
  'With more than 2 cups of water the ingredients can’t give a number. Use the photo, or set it with − and + below.';
const NO_FIGURE_UNANSWERED =
  'For a number from the ingredients, answer the water question before the pot photo. Or use the photo, or set it with − and + below.';
const FROM_INGREDIENTS = 'The weight comes from the ingredients, not the photo.';
/** Something changed after you took the ingredients' figure: the servings stay, and this says where they're from. */
const INGREDIENT_FIGURE_GONE = 'You took the ingredients’ servings earlier, and they can’t give a weight now. Check the number with − and +.';

interface WeightQuestionProps {
  check: CookedWeightCheck;
  water: CookDraft['water'];
  onChoose: (choice: 'photo' | 'ingredients') => void;
}

/** Both weights, when the photo's is more than 20% outside what the ingredients make. */
function WeightQuestion({ check, water, onChoose }: WeightQuestionProps) {
  const titleId = useId();
  const { photo, predicted, photoServings, ingredientServings } = check;
  if (!photo || !predicted) return null;
  const servings = (n: number | undefined) => (n === undefined ? '' : `, about ${fmtInt(n)} ${servingsWord(n)}`);
  return (
    <Card radius="card" padding="14px" className={[styles.card, styles.attention].join(' ')} role="group" aria-labelledby={titleId}>
      <div className={styles.titleRow}>
        <Scale size={20} strokeWidth={2} aria-hidden="true" className={styles.titleIcon} />
        <h2 id={titleId} className={styles.title}>
          The two weights don't match
        </h2>
      </div>
      <dl className={styles.weights}>
        <div>
          <dt>From the photo</dt>
          <dd>
            about {gramsText(photo.likely)} cooked{servings(photoServings)}
          </dd>
        </div>
        <div>
          <dt>From the ingredients</dt>
          <dd>
            about {gramsText(predicted.low)} to {gramsText(predicted.high)} cooked{servings(ingredientServings)}
          </dd>
        </div>
      </dl>
      <div className={styles.pair}>
        <Button variant="secondary" size="md" onClick={() => onChoose('photo')}>
          Use the photo
        </Button>
        {ingredientServings === undefined ? null : (
          <Button variant="secondary" size="md" onClick={() => onChoose('ingredients')}>
            Use the ingredients
          </Button>
        )}
      </div>
      <p className={styles.note}>
        {ingredientServings !== undefined
          ? 'Or set the number with − and + below.'
          : water === 'more'
            ? NO_FIGURE_WITH_MORE
            : NO_FIGURE_UNANSWERED}
      </p>
    </Card>
  );
}

interface ViewProps extends Saving {
  cook: CookDraft;
  photos: CookPhoto[];
  headingRef: Ref<HTMLHeadingElement>;
  reasons: string[];
  onBack: () => void;
  onRetakePhoto: () => void;
}

function PotThumb({ photo }: { photo: CookPhoto | undefined }) {
  const url = useBlobUrl(photo?.thumb instanceof Blob ? photo.thumb : undefined);
  return url ? <img className={styles.thumb} src={url} alt="Your pot photo" /> : <div className={styles.thumb} aria-hidden="true" />;
}

/**
 * The − and + number. Taps can come faster than the database answers, so the tapped number shows
 * until the live cook is at least as new as the write that stored it. (Comparing the numbers isn't
 * enough: after + then −, the old number matches before either has arrived.)
 */
function useTappedServings(cook: CookDraft) {
  const [tapped, setTapped] = useState<{ value: number; storedAt?: Instant } | undefined>(undefined);
  const taps = useRef(0);
  const caughtUp = tapped?.storedAt !== undefined && cook.updatedAt >= tapped.storedAt;
  const shown = (tapped && !caughtUp ? tapped.value : cook.servings) ?? SERVINGS_LIMIT.min;
  const latest = useRef(shown);
  latest.current = shown;

  const step = (delta: number) => {
    const value = clampServings(latest.current + delta) ?? SERVINGS_LIMIT.min;
    latest.current = value;
    taps.current += 1;
    const tap = taps.current;
    setTapped({ value });
    void (async () => {
      await setServings(cook.id, value);
      const stored = await db.cooks.get(cook.id);
      if (stored && taps.current === tap) setTapped({ value, storedAt: stored.updatedAt });
    })();
  };

  /** Something else is about to set the number ("Use the photo"). */
  const forget = () => {
    taps.current += 1;
    setTapped(undefined);
  };

  return { shown, latest, step, forget };
}

function ResultView({ cook, photos, headingRef, reasons, save, busy, onBack, onRetakePhoto }: ViewProps) {
  const estimate = cook.potEstimate;
  const showToast = useUiStore((s) => s.showToast);
  const countRef = useRef<HTMLOutputElement>(null);
  const notInListRef = useRef<HTMLParagraphElement>(null);
  const name = useNameDraft(cook.name);
  const [adding, setAdding] = useState<{ food: string; before: ReadonlySet<string> } | null>(null);
  const [handled, setHandled] = useState('');

  const { shown, latest, step, forget } = useTappedServings(cook);

  const profile = useProfile();
  const today = useToday();

  const choose = async (choice: 'photo' | 'ingredients') => {
    // The buttons may go with the choice: focus moves to the number it changed.
    countRef.current?.focus({ preventScroll: true });
    forget();
    if (!(await chooseCookedWeight(cook.id, choice))) showToast("That weight can't be worked out any more.");
  };

  const check = cookedWeightCheck(cook);
  const figures = servingFigures(cook, shown);
  const foods = pendingNotInList(cook);
  if (!estimate || !figures) return null;
  const { total, perServing, gramsPerServing } = figures;
  const potPhoto = potPhotoOf(photos);

  const commitName = () => {
    if (!name.changed() || !name.text.trim()) name.setText(cook.name);
    else void renameCook(cook.id, name.text);
  };

  const answered = (message: string) => {
    setHandled(message);
    notInListRef.current?.focus({ preventScroll: true });
  };

  const ignore = async (food: string) => {
    await ignoreFood(cook.id, food);
    answered(`Left ${foodInSentence(food)} out.`);
  };

  /** The sheet closed: if it added anything, that food is dealt with, whatever the new row is called. */
  const closeSheet = async () => {
    const open = adding;
    setAdding(null);
    if (!open) return;
    const now = await db.cooks.get(cook.id);
    const added = now?.ingredients.filter((row) => !open.before.has(row.id)) ?? [];
    if (added.length === 0) return;
    await ignoreFood(cook.id, open.food);
    // This screen doesn't list the rows, so what was counted is said here.
    const rough = added.some((row) => row.roughGuess) ? ' That kcal is a rough guess: check it with the ingredients.' : '';
    answered(
      `Added ${foodInSentence(open.food)}: ${added.map(rowSummary).join('; ')}.${rough} The pot's total changed; the servings stayed the same.`,
    );
  };

  // The pot is dated by its photo, so one old enough would be saved already cleared.
  const photoDay = todayFor(profile, new Date(estimate.takenAt));
  const cleared = compareDays(addDays(photoDay, POT_KEEPS_DAYS), today) < 0;

  return (
    <>
      <Card radius="card" padding="14px" className={styles.card}>
        <div className={styles.photoRow}>
          <PotThumb photo={potPhoto} />
          <div>
            <p className={styles.text}>{estimate.basis.trim() || NO_BASIS}</p>
            {estimate.confidence === 'low' ? <p className={styles.note}>The photo was hard to judge, so check the servings.</p> : null}
          </div>
        </div>
        <NameField value={name.text} onChange={name.setText} onCommit={commitName} onFocusChange={name.onFocusChange} />
      </Card>

      {check.unresolved ? <WeightQuestion check={check} water={cook.water} onChoose={(choice) => void choose(choice)} /> : null}

      <Card radius="card" padding="14px" className={styles.card}>
        <h2 ref={headingRef} tabIndex={-1} className={[styles.title, styles.focusTarget].join(' ')}>
          Servings in the pot
        </h2>
        <div className={styles.stepper} role="group" aria-label="Servings">
          <RoundButton label="Fewer servings" disabled={busy || shown <= SERVINGS_LIMIT.min} onClick={() => step(-1)}>
            {minus}
          </RoundButton>
          <output ref={countRef} tabIndex={-1} className={[styles.count, styles.focusTarget].join(' ')} aria-live="polite">
            <span className={styles.about}>about </span>
            <span className={styles.number}>{fmtInt(shown)}</span>
            <span className={styles.unit}> {servingsWord(shown)}</span>
          </output>
          <RoundButton label="More servings" disabled={busy || shown >= SERVINGS_LIMIT.max} onClick={() => step(1)}>
            {plus}
          </RoundButton>
        </div>
        {gramsPerServing !== undefined ? <p className={styles.each}>about {gramsText(gramsPerServing)} each</p> : null}
        <div className={styles.perServing}>
          <p className={['t-metric', styles.perServingKcal].join(' ')}>{kcalText(perServing.kcal)} kcal a serving</p>
          <dl className={styles.macros}>
            <div>
              <dt>Protein</dt>
              <dd>~{fmtInt(perServing.proteinG)} g</dd>
            </div>
            <div>
              <dt>Carbs</dt>
              <dd>~{fmtInt(perServing.carbsG)} g</dd>
            </div>
            <div>
              <dt>Fat</dt>
              <dd>~{fmtInt(perServing.fatG)} g</dd>
            </div>
          </dl>
        </div>
        <p className={styles.total}>Whole pot {kcalText(total.kcal)} kcal, from the ingredients</p>
        <p className={styles.note}>{SERVINGS_KEEP_TOTAL}</p>
        {cook.weightChoice === 'ingredients' ? (
          <div className={styles.actions}>
            <p className={styles.note}>{check.ingredientServings === undefined ? INGREDIENT_FIGURE_GONE : FROM_INGREDIENTS}</p>
            <Button variant="ghost" size="md" onClick={() => void choose('photo')}>
              Use the photo instead
            </Button>
          </div>
        ) : check.disagrees && cook.weightChoice === 'photo' && check.ingredientServings !== undefined ? (
          <div className={styles.actions}>
            <p className={styles.note}>The weight comes from the photo, though the ingredients suggest otherwise.</p>
            <Button variant="ghost" size="md" onClick={() => void choose('ingredients')}>
              Use the ingredients instead
            </Button>
          </div>
        ) : null}
      </Card>

      {foods.map((food) => (
        <Card key={food} radius="card" padding="14px" className={[styles.card, styles.attention].join(' ')}>
          <div className={styles.titleRow}>
            <TriangleAlert size={20} strokeWidth={2} aria-hidden="true" className={styles.titleIcon} />
            <p className={styles.question}>I see {foodInSentence(food)}, but none were added.</p>
          </div>
          <div className={styles.pair}>
            <Button
              variant="secondary"
              size="md"
              aria-label={`Add ${foodInSentence(food)}`}
              disabled={busy}
              onClick={() => setAdding({ food, before: new Set(cook.ingredients.map((row) => row.id)) })}
            >
              Add
            </Button>
            <Button variant="ghost" size="md" aria-label={`Ignore ${foodInSentence(food)}`} disabled={busy} onClick={() => void ignore(food)}>
              Ignore
            </Button>
          </div>
        </Card>
      ))}
      <p ref={notInListRef} tabIndex={-1} className={[styles.note, styles.focusTarget, handled ? '' : 'sr-only'].join(' ')} aria-live="polite">
        {handled}
      </p>

      {cleared ? (
        <Card radius="card" padding="14px" className={[styles.card, styles.attention].join(' ')}>
          <div className={styles.titleRow}>
            <TriangleAlert size={20} strokeWidth={2} aria-hidden="true" className={styles.titleIcon} />
            <h2 className={styles.title}>This pot photo is too old for the fridge</h2>
          </div>
          <p className={styles.text}>
            It's from {fmtRelativeDay(photoDay, today)}, and a pot clears {POT_KEEPS_DAYS} days after its photo. Saved now, it's already cleared.
          </p>
          <p className={styles.note}>Cooked it more recently? Take a new pot photo. Or leave the dish here.</p>
        </Card>
      ) : null}

      <SaveButtons
        reasons={reasons}
        busy={busy}
        cleared={cleared}
        onSave={(intent) => save(intent, { servings: latest.current, name: name.text })}
        onFix={onBack}
      />
      <div className={styles.actions}>
        <Button variant="ghost" size="md" icon={<Camera size={18} strokeWidth={2} />} disabled={busy} onClick={onRetakePhoto}>
          Take a new pot photo
        </Button>
      </div>

      <TypeItSheet
        open={adding !== null}
        cookId={cook.id}
        initialText={adding?.food ?? ''}
        title={adding ? `Add ${foodInSentence(adding.food)}` : undefined}
        requireAmount
        onClose={() => void closeSheet()}
      />
    </>
  );
}

interface ManualViewProps extends ViewProps {
  /** Why the AI can't count the servings now. */
  why: string;
  /** There's a pot photo to go back to waiting for (or to its error). */
  onClose?: () => void;
}

/** "Set servings myself": a dish name and a number. No photo. */
function ManualView({ cook, headingRef, reasons, save, busy, onBack, onRetakePhoto, why, onClose }: ManualViewProps) {
  const id = useId();
  const name = useNameDraft(givenName(cook) ?? '');
  const nameRef = useRef<HTMLInputElement>(null);
  const countRef = useRef<HTMLInputElement>(null);
  const [count, setCount] = useState(cook.servings === undefined ? '' : String(cook.servings));
  const [nameError, setNameError] = useState<string | null>(null);
  const [countError, setCountError] = useState(false);
  const servings = parseServings(count);
  const total = cookTotal(cook);
  const figures = servingFigures(cook, servings);

  // Losing the form takes the field with it before it can blur: a name still being typed is kept.
  const unsaved = useRef('');
  useEffect(
    () => () => {
      if (unsaved.current.trim()) void renameCook(cook.id, unsaved.current).catch(() => undefined);
    },
    [cook.id],
  );

  // A valid number is kept with the dish, so a reload brings it back.
  const enter = (text: string) => {
    setCount(text);
    setCountError(false);
    const n = parseServings(text);
    if (n !== undefined) void setServings(cook.id, n);
  };

  const commitName = () => {
    unsaved.current = '';
    if (name.text.trim()) void renameCook(cook.id, name.text);
  };

  const submit = (intent: SaveIntent) => {
    const typed = name.text.trim();
    // The placeholder name ("New dish") isn't a name of your own.
    const unnamed = !typed || (cook.nameFrom === 'default' && typed === cook.name);
    setNameError(unnamed ? NAME_ERROR : null);
    setCountError(servings === undefined);
    if (unnamed) nameRef.current?.focus();
    else if (servings === undefined) countRef.current?.focus();
    else save(intent, { servings, name: typed });
  };

  return (
    <>
      <Card radius="card" padding="14px" className={styles.card}>
        <h2 ref={headingRef} tabIndex={-1} className={[styles.title, styles.focusTarget].join(' ')}>
          Set servings yourself
        </h2>
        <p className={styles.text}>{why}</p>
        <p className={styles.note}>No pot photo needed. The pot's total comes from the ingredients.</p>
        <NameField
          inputRef={nameRef}
          value={name.text}
          error={nameError}
          onChange={(value) => {
            name.setText(value);
            unsaved.current = value;
            if (value.trim()) setNameError(null);
          }}
          onCommit={commitName}
          onFocusChange={name.onFocusChange}
        />
        <div className={styles.field}>
          <label htmlFor={`${id}-servings`} className={styles.fieldLabel}>
            Servings
          </label>
          <div className={styles.stepper}>
            <RoundButton
              label="Fewer servings"
              disabled={busy || servings === undefined || servings <= SERVINGS_LIMIT.min}
              onClick={() => enter(String((servings ?? SERVINGS_LIMIT.min) - 1))}
            >
              {minus}
            </RoundButton>
            <input
              ref={countRef}
              id={`${id}-servings`}
              className={[styles.input, styles.servingsInput].join(' ')}
              value={count}
              inputMode="numeric"
              enterKeyHint="done"
              autoComplete="off"
              placeholder="?"
              aria-invalid={countError ? true : undefined}
              aria-describedby={countError ? `${id}-servings-error` : undefined}
              onChange={(e) => enter(e.target.value)}
            />
            <RoundButton
              label="More servings"
              disabled={busy || (servings !== undefined && servings >= SERVINGS_LIMIT.max)}
              onClick={() => enter(String(servings === undefined ? SERVINGS_LIMIT.min : servings + 1))}
            >
              {plus}
            </RoundButton>
          </div>
          {countError ? (
            <p id={`${id}-servings-error`} className={styles.error} role="alert">
              {SERVINGS_ERROR}
            </p>
          ) : null}
        </div>
        <div className={styles.options} role="group" aria-label="Common servings">
          {SERVING_CHOICES.map((n) => (
            <button key={n} type="button" className={styles.option} aria-pressed={servings === n} onClick={() => enter(String(n))}>
              {servings === n ? <Check size={16} strokeWidth={3} aria-hidden="true" className={styles.optionIcon} /> : null}
              {fmtInt(n)}
            </button>
          ))}
        </div>
        <p className={styles.total} aria-live="polite">
          {figures ? `${kcalText(figures.perServing.kcal)} kcal a serving. ` : ''}Whole pot {kcalText(total.kcal)} kcal.
        </p>
      </Card>

      <SaveButtons reasons={reasons} busy={busy} onSave={submit} onFix={onBack} />
      <div className={styles.actions}>
        {onClose ? (
          <Button variant="ghost" size="md" disabled={busy} onClick={onClose}>
            Back to the pot photo
          </Button>
        ) : null}
        <Button variant="ghost" size="md" icon={<Camera size={18} strokeWidth={2} />} disabled={busy} onClick={onRetakePhoto}>
          Photograph the pot instead
        </Button>
      </div>
    </>
  );
}

interface PhotoViewProps {
  view: 'waiting' | 'reading' | 'failed';
  photo: CookPhoto;
  headingRef: Ref<HTMLHeadingElement>;
  /** Why it's waiting, or why it failed. */
  message: string;
  manualAllowed: boolean;
  onManual: () => void;
  onRetakePhoto: () => void;
}

const PHOTO_TITLE = {
  waiting: 'Waiting to read the pot photo',
  reading: 'Reading the pot photo…',
  failed: "Couldn't count the servings",
} as const;

/** The pot photo before there's a result: waiting, being read, or failed. */
function PhotoView({ view, photo, headingRef, message, manualAllowed, onManual, onRetakePhoto }: PhotoViewProps) {
  const showToast = useUiStore((s) => s.showToast);
  const inFlight = useInFlight();
  // A photo that isn't of cooked food needs another one, not a second reading.
  const wrongPhoto = view === 'failed' && photo.error === 'notCookedFood';
  const retry = view === 'failed' && !wrongPhoto;

  const run = (key: string, work: () => Promise<unknown>, failure: string) =>
    void inFlight.run(key, async () => {
      try {
        await work();
      } catch {
        showToast(failure);
      }
    });

  return (
    <>
      <Card radius="card" padding="14px" className={[styles.card, view === 'failed' ? styles.attention : ''].join(' ')}>
        <div className={styles.photoRow}>
          <PotThumb photo={photo} />
          <div>
            <h2 ref={headingRef} tabIndex={-1} className={[styles.title, styles.focusTarget].join(' ')}>
              {PHOTO_TITLE[view]}
            </h2>
          </div>
        </div>
        <p className={styles.text}>{message}</p>
        {view !== 'failed' ? <p className={styles.note}>You can leave this screen. The dish stays open.</p> : null}
      </Card>
      {view === 'reading' ? <SkeletonList count={2} label="Counting the servings" /> : null}
      <div className={styles.actions}>
        {retry ? (
          <Button disabled={inFlight.busy('retry')} onClick={() => run('retry', () => retryPhoto(photo.id), "Couldn't try again. Try once more.")}>
            Try again
          </Button>
        ) : null}
        <Button
          variant={wrongPhoto ? 'primary' : 'secondary'}
          size={wrongPhoto ? 'lg' : 'md'}
          icon={<Camera size={18} strokeWidth={2} />}
          onClick={onRetakePhoto}
        >
          Retake photo
        </Button>
        {manualAllowed ? (
          <Button variant="secondary" size="md" onClick={onManual}>
            Set servings myself
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="md"
          icon={<Trash2 size={18} strokeWidth={2} />}
          disabled={inFlight.busy('remove')}
          onClick={() => run('remove', () => removePhoto(photo.id), "Couldn't remove that photo. Try again.")}
        >
          Remove photo
        </Button>
      </div>
    </>
  );
}

export default function ServeStep({ cook, photos, onBack, onRetakePhoto, onSaving, onSaved }: ServeStepProps) {
  const queue = useCookQueueState();
  const timeZone = useProfile()?.timeZone;
  const saving = useSave({ cook, onSaving, onSaved });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [byHand, setByHand] = useState(false);

  const photo = potPhotoOf(photos);
  const manualAllowed = manualServingsAllowed(cook, photos, queue.blocked);
  // A retry in the middle of an outage doesn't show the AI is back, so the form you're filling in
  // isn't pulled away by one.
  const lastBlock = useRef(queue.blocked);
  if (queue.blocked) lastBlock.current = queue.blocked;
  const retryingInOutage =
    !queue.blocked && lastBlock.current === 'unreachable' && (photo?.status === 'waiting' || photo?.status === 'reading');
  const keepByHand = manualAllowed || (byHand && retryingInOutage && !cook.potEstimate);
  // Once the AI is back, "by hand" is over; it mustn't spring back after a later failure.
  useEffect(() => {
    if (!keepByHand) setByHand(false);
  }, [keepByHand]);

  const view: View = cook.potEstimate
    ? 'result'
    : !photo
      ? manualAllowed
        ? 'manual'
        : 'noPhoto'
      : byHand && keepByHand
        ? 'manual'
        : photo.status === 'waiting'
          ? 'waiting'
          : photo.status === 'reading'
            ? 'reading'
            : 'failed';

  const reasons = blockerReasons(cookBlockers(cook, photos), cook, oilAnswered(cook));

  const message =
    view === 'waiting'
      ? waitingReason({
          blocked: queue.blocked,
          retryAt: queue.retryAt,
          readingAnother: queue.readingPhotoId !== undefined && queue.readingPhotoId !== photo?.id,
          timeZone,
        })
      : view === 'reading'
        ? 'This usually takes a few seconds.'
        : view === 'failed'
          ? potPhotoFailure(photo?.error)
          : '';

  const why = queue.blocked
    ? BLOCK_REASON[queue.blocked]
    : photo?.status === 'failed'
      ? potPhotoFailure(photo.error)
      : "The AI can't count the servings right now.";

  const announcement: Record<View, string> = {
    waiting: `${PHOTO_TITLE.waiting}. ${message}`,
    reading: PHOTO_TITLE.reading,
    failed: `${PHOTO_TITLE.failed}. ${message}`,
    result: cookedWeightCheck(cook).unresolved
      ? "The servings are ready to check. The photo's weight and the ingredients' don't match."
      : 'The servings are ready to check.',
    manual: 'You can set the servings yourself.',
    noPhoto: 'No pot photo yet.',
  };

  // The button you pressed may have gone with the old view: don't leave focus nowhere.
  const lastView = useRef(view);
  useEffect(() => {
    if (lastView.current === view) return;
    lastView.current = view;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus({ preventScroll: true });
  }, [view]);

  const shared = { cook, photos, headingRef, reasons, onBack, onRetakePhoto, ...saving };
  const unready = view === 'waiting' || view === 'reading' || view === 'failed';

  return (
    <div className={styles.screen}>
      <SubScreenHeader title="Servings" onBack={onBack} backLabel="Back to ingredients" />
      {view !== 'result' ? <p className={styles.dish}>{cook.name}</p> : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement[view]}
      </p>
      <div className={styles.stack}>
        {view === 'result' ? <ResultView key={cook.potEstimate?.photoId} {...shared} /> : null}
        {view === 'manual' ? <ManualView {...shared} why={why} onClose={photo ? () => setByHand(false) : undefined} /> : null}
        {unready && photo ? (
          <PhotoView
            view={view}
            photo={photo}
            headingRef={headingRef}
            message={message}
            manualAllowed={manualAllowed}
            onManual={() => setByHand(true)}
            onRetakePhoto={onRetakePhoto}
          />
        ) : null}
        {view === 'noPhoto' ? (
          <>
            <Card radius="card" padding="14px" className={styles.card}>
              <h2 ref={headingRef} tabIndex={-1} className={[styles.title, styles.focusTarget].join(' ')}>
                No pot photo yet
              </h2>
              <p className={styles.text}>Take a photo of the cooked dish to count the servings.</p>
              <p className={styles.note}>{PHOTO_HINT}</p>
            </Card>
            <div className={styles.actions}>
              <Button icon={<Camera size={20} strokeWidth={2} />} onClick={onRetakePhoto}>
                Photograph the pot
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
