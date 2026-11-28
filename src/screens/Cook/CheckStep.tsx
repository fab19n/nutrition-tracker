/**
 * The check before the pot photo (design/cook-a-meal-spec.md §3.4): cooking oil (must be answered),
 * santan, sugar and anything else (add or skip), water, then "Photograph the pot". Used mid-cook,
 * so every answer is one big button.
 */
import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode, type Ref } from 'react';
import { Camera, Check, CircleHelp, Plus } from 'lucide-react';
import { SubScreenHeader } from '@/components/TopBar/TopBar';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { addPhoto, answerDuplicate, setOilAnswer, setWaterAnswer } from '@/cook/actions';
import { useCookQueueState } from '@/cook/appQueue';
import {
  OIL_ANSWER_CHOICES,
  cookTotal,
  duplicateOfRow,
  listedHiddenIngredients,
  listedWater,
  oilAnswerRow,
  type DuplicateAnswer,
} from '@/cook/ingredients';
import { cookBlockers, manualServingsAllowed, oilAnswered, potPhotoOf } from '@/cook/state';
import type { CookDraft, CookIngredient, CookPhoto, WaterAnswer } from '@/cook/types';
import { useInFlight } from '@/screens/inFlight';
import { kcalText } from '@/screens/Pots/potModel';
import { useUiStore } from '@/state/ui';
import { TypeItSheet } from './TypeItSheet';
import {
  BLOCK_REASON,
  KEEP_PHOTO_FAILED,
  PHOTO_HINT,
  amountText,
  blockerReasons,
  parseTbsp,
  rowSummary,
  tbspText,
} from './stepModel';
import styles from './CookSteps.module.css';

export interface CheckStepProps {
  cook: CookDraft;
  photos: CookPhoto[];
  onBack(): void;
  /** On to the servings step: after a new pot photo, and from the buttons that need no new one. */
  onPotPhotoAdded(): void;
}

const WATER_CHOICES: readonly { value: WaterAnswer; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'cups', label: '1–2 cups' },
  { value: 'more', label: 'More' },
];

interface OptionProps {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
  expanded?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}

/** One big answer. A tick shows the chosen one, not just its colour. */
function Option({ selected, onClick, children, expanded, buttonRef }: OptionProps) {
  return (
    <button ref={buttonRef} type="button" className={styles.option} aria-pressed={selected} aria-expanded={expanded} onClick={onClick}>
      {selected ? <Check size={16} strokeWidth={3} aria-hidden="true" className={styles.optionIcon} /> : null}
      {children}
    </button>
  );
}

/** With water already listed, a bare "More" would read as "yes, some more": these say how much. */
const EXTRA_WATER_LABEL: Partial<Record<string, string>> = { none: 'No more', more: 'Over 2 cups' };

function ListedRows({ rows }: { rows: readonly CookIngredient[] }) {
  return (
    <ul className={styles.listed}>
      {rows.map((row) => (
        <li key={row.id}>{rowSummary(row)}</li>
      ))}
    </ul>
  );
}

interface OilQuestionProps {
  cook: CookDraft;
  listed: readonly CookIngredient[];
  headingRef: Ref<HTMLHeadingElement>;
  /** Something typed under Other that isn't the stored answer yet. */
  onPending: (pending: boolean) => void;
}

const OIL_PENDING_REASON = 'Tap “Use this” to count the oil you typed.';

/** "Cooking oil or ghee": what's already listed is shown, and the question becomes "Any more?". */
function OilQuestion({ cook, listed, headingRef, onPending }: OilQuestionProps) {
  const id = useId();
  const [otherOpen, setOtherOpen] = useState(false);
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const otherRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const answer = cook.oilTbsp;
  const custom = answer !== undefined && !(OIL_ANSWER_CHOICES as readonly number[]).includes(answer);
  const anyMore = listed.length > 0;
  const added = oilAnswerRow(cook);
  // Only "Use this" stores what's typed: until then nothing may carry on with the earlier answer.
  const pending = otherOpen && text.trim() !== '' && parseTbsp(text) !== answer;

  useEffect(() => onPending(pending), [pending, onPending]);

  useEffect(() => {
    if (otherOpen) inputRef.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      otherRef.current?.focus();
    }
  }, [otherOpen]);

  const openOther = () => {
    if (otherOpen) {
      returnFocus.current = true;
      setOtherOpen(false);
      return;
    }
    setText(custom ? String(answer) : '');
    setInvalid(false);
    setOtherOpen(true);
  };

  const submitOther = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const tbsp = parseTbsp(text);
    if (tbsp === undefined) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    void setOilAnswer(cook.id, tbsp);
    returnFocus.current = true;
    setOtherOpen(false);
  };

  return (
    <Card radius="card" padding="14px" className={styles.card}>
      <h2 ref={headingRef} tabIndex={-1} className={[styles.title, styles.focusTarget].join(' ')} id={`${id}-title`}>
        Cooking oil or ghee
      </h2>
      {anyMore ? (
        <>
          <p className={styles.note}>Already in the list:</p>
          <ListedRows rows={listed} />
          <p className={styles.question} id={`${id}-more`}>
            Any more?
          </p>
          <p className={styles.note}>Only count what isn't listed above.</p>
        </>
      ) : null}
      <div role="group" className={styles.options} aria-labelledby={anyMore ? `${id}-title ${id}-more` : `${id}-title`}>
        {OIL_ANSWER_CHOICES.map((tbsp) => (
          <Option
            key={tbsp}
            selected={!pending && answer === tbsp}
            onClick={() => {
              setOtherOpen(false);
              void setOilAnswer(cook.id, tbsp);
            }}
          >
            {tbsp === 0 ? (anyMore ? 'No more' : 'None') : tbspText(tbsp)}
          </Option>
        ))}
        <Option buttonRef={otherRef} selected={custom && !pending} expanded={otherOpen} onClick={openOther}>
          {custom ? `Other: ${tbspText(answer)}` : 'Other'}
        </Option>
      </div>
      {otherOpen ? (
        <>
          <form className={styles.inline} onSubmit={submitOther} noValidate>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{anyMore ? 'More oil or ghee, in tablespoons' : 'Oil or ghee, in tablespoons'}</span>
              <input
                ref={inputRef}
                className={styles.input}
                value={text}
                inputMode="decimal"
                enterKeyHint="done"
                autoComplete="off"
                aria-invalid={invalid ? true : undefined}
                aria-describedby={invalid ? `${id}-error` : undefined}
                onChange={(e) => {
                  setText(e.target.value);
                  setInvalid(false);
                }}
              />
            </label>
            <Button type="submit" size="md">
              Use this
            </Button>
          </form>
          {invalid ? (
            <p id={`${id}-error`} className={styles.error} role="alert">
              Enter tablespoons as a number from 0 to 50
            </p>
          ) : null}
        </>
      ) : null}
      <p className={styles.note} aria-live="polite">
        {pending
          ? 'Not counted yet. Tap “Use this”.'
          : added
            ? `Adds ${kcalText(added.macros.kcal)} kcal to the pot.`
            : answer === undefined
              ? 'Needed before the pot photo.'
              : 'Nothing added.'}
      </p>
    </Card>
  );
}

export default function CheckStep({ cook, photos, onBack, onPotPhotoAdded }: CheckStepProps) {
  const id = useId();
  const queue = useCookQueueState();
  const showToast = useUiStore((s) => s.showToast);
  const inFlight = useInFlight();
  const fileInput = useRef<HTMLInputElement>(null);
  const oilHeading = useRef<HTMLHeadingElement>(null);
  const [typing, setTyping] = useState<{ initialText: string; title: string } | null>(null);
  const mounted = useRef(true);
  const [oilPending, setOilPending] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const listed = listedHiddenIngredients(cook.ingredients);
  const water = listedWater(cook.ingredients);
  const sweet =cook.ingredients.filter((row) => listed.santan.includes(row) || listed.sugar.includes(row));
  const repeats = cook.ingredients.flatMap((row) => {
    const other = duplicateOfRow(row, cook.ingredients);
    return other ? [{ row, other }] : [];
  });
  const reasons = blockerReasons(cookBlockers(cook, photos), cook, oilAnswered(cook), queue.blocked);
  if (oilPending) reasons.push(OIL_PENDING_REASON);
  const ready = reasons.length === 0;
  const potPhoto = potPhotoOf(photos);
  const estimated = cook.potEstimate !== undefined;
  const manual = manualServingsAllowed(cook, photos, queue.blocked);
  const saving = inFlight.busy('photo');
  const total = cookTotal(cook).kcal;
  const reasonsId = `${id}-reasons`;
  const describedBy = ready ? undefined : reasonsId;

  const type = (initialText: string, title: string) => setTyping({ initialText, title });

  const answerRepeat = async (row: CookIngredient, answer: DuplicateAnswer) => {
    // The question goes away with the answer: keep keyboard focus on the screen.
    oilHeading.current?.focus({ preventScroll: true });
    const undo = await answerDuplicate(cook.id, row.id, answer);
    if (!undo) return;
    showToast(answer === 'same' ? `Counted ${row.name} once` : `Kept both lots of ${row.name}`, () => {
      void undo();
    });
  };

  const takePhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    void inFlight.run('photo', async () => {
      try {
        const added = await addPhoto(cook.id, file, 'pot');
        if (added !== undefined && mounted.current) onPotPhotoAdded();
      } catch {
        showToast(KEEP_PHOTO_FAILED);
      }
    });
  };

  const photograph = (label: string, variant: 'primary' | 'secondary') => (
    <Button
      variant={variant}
      size={variant === 'primary' ? 'lg' : 'md'}
      icon={<Camera size={20} strokeWidth={2} />}
      disabled={!ready || saving}
      aria-describedby={describedBy}
      onClick={() => fileInput.current?.click()}
    >
      {saving ? 'Saving the photo…' : label}
    </Button>
  );

  const forward = (label: string, variant: 'primary' | 'secondary') => (
    <Button
      variant={variant}
      size={variant === 'primary' ? 'lg' : 'md'}
      disabled={!ready || saving}
      aria-describedby={describedBy}
      onClick={onPotPhotoAdded}
    >
      {label}
    </Button>
  );

  return (
    <div className={styles.screen}>
      <SubScreenHeader title="Before the pot photo" onBack={onBack} backLabel="Back to ingredients" />
      <p className={styles.dish}>{cook.name}</p>

      <div className={styles.stack}>
        {repeats.length > 0 ? (
          <Card radius="card" padding="14px" className={[styles.card, styles.attention].join(' ')}>
            <div className={styles.titleRow}>
              <CircleHelp size={20} strokeWidth={2} aria-hidden="true" className={styles.titleIcon} />
              <h2 className={styles.title}>Same one, or more?</h2>
            </div>
            <p className={styles.note}>Until you answer, both are counted. Same one removes the newer one.</p>
            {repeats.map(({ row, other }) => {
              const labelId = `${id}-repeat-${row.id}`;
              return (
                <div key={row.id} role="group" aria-labelledby={labelId} className={styles.actions}>
                  <p id={labelId} className={styles.text}>
                    {[row.name, amountText(row)].filter(Boolean).join(', ')} looks like{' '}
                    {[other.name, amountText(other)].filter(Boolean).join(', ')}, already added.
                  </p>
                  <div className={styles.pair}>
                    <Button variant="secondary" size="md" aria-label={`Same one: ${row.name}`} onClick={() => void answerRepeat(row, 'same')}>
                      Same one
                    </Button>
                    <Button variant="secondary" size="md" aria-label={`More: ${row.name}`} onClick={() => void answerRepeat(row, 'more')}>
                      More
                    </Button>
                  </div>
                </div>
              );
            })}
          </Card>
        ) : null}

        <OilQuestion cook={cook} listed={listed.oil} headingRef={oilHeading} onPending={setOilPending} />

        <Card radius="card" padding="14px" className={styles.card}>
          <h2 className={styles.title}>Santan, sugar or anything else</h2>
          {sweet.length > 0 ? (
            <>
              <p className={styles.note}>Already in the list:</p>
              <ListedRows rows={sweet} />
              <p className={styles.question}>Any more?</p>
            </>
          ) : (
            <p className={styles.note}>No santan or sugar listed.</p>
          )}
          <div className={styles.pair}>
            <Button variant="secondary" size="md" icon={<Plus size={18} strokeWidth={2} />} onClick={() => type('santan', 'Add santan')}>
              Add santan
            </Button>
            <Button variant="secondary" size="md" icon={<Plus size={18} strokeWidth={2} />} onClick={() => type('sugar', 'Add sugar')}>
              Add sugar
            </Button>
            <Button variant="secondary" size="md" icon={<Plus size={18} strokeWidth={2} />} onClick={() => type('', 'Add something else')}>
              Add something else
            </Button>
          </div>
          <p className={styles.note}>Nothing to add? Carry on.</p>
          <p className={styles.text}>
            {cook.ingredients.length > 0
              ? `In the dish: ${cook.ingredients.map((row) => row.name).join(', ')}. ${kcalText(total)} kcal so far.`
              : 'Nothing in the dish yet.'}
          </p>
        </Card>

        <Card radius="card" padding="14px" className={styles.card}>
          <h2 className={styles.title} id={`${id}-water`}>
            Water added
          </h2>
          {water.length > 0 ? (
            <>
              <p className={styles.note}>Already in the list:</p>
              <ListedRows rows={water} />
              <p id={`${id}-water-more`} className={styles.question}>
                Any more water besides this?
              </p>
            </>
          ) : null}
          <div
            role="group"
            aria-labelledby={water.length > 0 ? `${id}-water ${id}-water-more` : `${id}-water`}
            className={styles.options}
          >
            {WATER_CHOICES.map(({ value, label }) => (
              <Option key={value} selected={cook.water === value} onClick={() => void setWaterAnswer(cook.id, value)}>
                {water.length > 0 ? (EXTRA_WATER_LABEL[value] ?? label) : label}
              </Option>
            ))}
          </div>
          <p className={styles.note}>Water adds no kcal. It only helps check the cooked weight. Don’t count water you drained off.</p>
        </Card>

        <Card radius="card" padding="14px" className={styles.card}>
          <h2 className={styles.title}>The pot photo</h2>
          <p className={styles.text}>{PHOTO_HINT}</p>
          {!estimated && queue.blocked ? (
            <p className={styles.note}>
              {BLOCK_REASON[queue.blocked]}{' '}
              {manual && !potPhoto ? 'You can set the servings yourself, or take the photo now and it waits.' : 'A pot photo waits until it can be read.'}
            </p>
          ) : null}
          {estimated ? <p className={styles.note}>A new photo replaces the servings you have now.</p> : null}
          <div aria-live="polite">
            {ready ? null : (
              <ul id={reasonsId} className={styles.reasons} aria-label="Before you can carry on">
                {reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
          <div className={styles.actions}>
            {estimated ? (
              <>
                {forward('See servings', 'primary')}
                {photograph('Take a new pot photo', 'secondary')}
              </>
            ) : potPhoto ? (
              <>
                {forward('Back to the pot photo', 'primary')}
                {photograph('Take a new pot photo', 'secondary')}
              </>
            ) : (
              <>
                {photograph('Photograph the pot', 'primary')}
                {manual ? forward('Set servings myself', 'secondary') : null}
              </>
            )}
          </div>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            capture="environment"
            className={styles.file}
            tabIndex={-1}
            aria-label="Photo of the pot"
            onChange={takePhoto}
          />
        </Card>
      </div>

      <TypeItSheet
        open={typing !== null}
        cookId={cook.id}
        initialText={typing?.initialText ?? ''}
        title={typing?.title}
        onClose={() => setTyping(null)}
      />
    </div>
  );
}
