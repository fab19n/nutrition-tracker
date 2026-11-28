import { useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ChefHat, CookingPot, Minus, Plus, Trash2 } from 'lucide-react';
import { goBack } from '@/app/history';
import { PATHS } from '@/app/paths';
import { EmptyState } from '@/components/EmptyState/EmptyState';
import { servingsLeftText } from '@/components/PotCard/PotCard';
import { RangeTotal } from '@/components/RangeTotal/RangeTotal';
import { SkeletonList } from '@/components/Skeleton/Skeleton';
import { SLOT_LABEL } from '@/components/SlotPicker/slots';
import { SomeoneElseHad } from '@/components/SomeoneElseHad/SomeoneElseHad';
import { SubScreenHeader } from '@/components/TopBar/TopBar';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SectionHeading } from '@/components/ui/SectionHeading';
import { useOpenCooks } from '@/cook/hooks';
import { logPlate, type PlateInput } from '@/db/actions';
import { usePersonalItems, usePots, useProfile, useToday, useUsuals } from '@/db/hooks';
import { potServingKcal } from '@/db/pots';
import { todayFor } from '@/db/selectors';
import { fmtApprox, fmtKcal, fmtQuantity, fmtRange, fmtRelativeDay, fmtTime, roundTo10 } from '@/domain/format';
import { itemsRange, mealMacros, setQuantity } from '@/domain/meal';
import type { Id, MealItem, Pot } from '@/domain/types';
import { useOnline, useRecentPlaces } from '@/screens/Log/hooks';
import { ItemSearchSheet } from '@/screens/Log/ItemSearchSheet';
import { itemDisplayName, itemsKcal, newItemId } from '@/screens/Log/library';
import { timeSettings } from '@/screens/Log/mealTime';
import { SAVED_OFFLINE_TOAST } from '@/screens/Log/ReviewScreen';
import { cookedText, kcalText } from '@/screens/Pots/potModel';
import { useUiStore } from '@/state/ui';
import { logPotsState } from './navState';
import { MAX_EXTRA_QUANTITY, halfStepDown, halfStepUp, plateAmount, platePreviewItem, plateServingsText } from './plateModel';
import styles from './LogPots.module.css';

interface AmountStepperProps {
  /** Names the group and its buttons: "Kari ayam". */
  name: string;
  value: number;
  valueText: string;
  /** Under the amount: "~500 kcal", or that it isn't on the plate. */
  detail: string;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}

/** − amount + in ½ steps, the buttons at the two edges and big enough for a wet thumb. */
function AmountStepper({ name, value, valueText, detail, min, max, disabled, onChange }: AmountStepperProps) {
  return (
    <div className={styles.stepper} role="group" aria-label={`${name} on your plate`}>
      <button
        type="button"
        className={styles.step}
        aria-label={`Less ${name}`}
        disabled={disabled || value <= min}
        onClick={() => onChange(halfStepDown(value, min))}
      >
        <Minus size={20} strokeWidth={2} aria-hidden="true" />
      </button>
      <div className={styles.middle}>
        <output className={styles.amount} aria-live="polite">
          {valueText}
        </output>
        <span className={styles.kcal}>{detail}</span>
      </div>
      <button
        type="button"
        className={styles.step}
        aria-label={`More ${name}`}
        disabled={disabled || value >= max}
        onClick={() => onChange(halfStepUp(value, max))}
      >
        <Plus size={20} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Make my plate: one meal from several pots, plus anything else on the plate. Each pot with
 * servings left has − and + in ½ steps; Save meal logs it all as one meal at Home.
 */
export default function LogPotsScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const passed = logPotsState(location.state);
  const showToast = useUiStore((s) => s.showToast);
  const online = useOnline();
  const today = useToday();
  const profile = useProfile();
  const livePots = usePots();
  const recent = useRecentPlaces();
  const personal = usePersonalItems();
  const usuals = useUsuals();
  const cooks = useOpenCooks();
  // Just after saving a dish, the others still on the stove are one tap away.
  const stillCooking = passed.savedPotId ? (cooks ?? []) : [];

  const [chosen, setChosen] = useState<Readonly<Record<Id, number>>>({});
  const [extras, setExtras] = useState<readonly MealItem[]>([]);
  const [searching, setSearching] = useState(false);
  // The pots as they were when Save was tapped: saving takes their servings out before this screen
  // has left, and the list mustn't change (or empty) under your thumb meanwhile.
  const [saving, setSaving] = useState<readonly Pot[] | null>(null);
  const busy = useRef(false);
  const addRow = useRef<HTMLDivElement>(null);

  const hasHistory = location.key !== 'default';
  const back = () => (hasHistory ? goBack(navigate) : navigate(PATHS.today, { replace: true }));

  const home = recent?.places.find((p) => p.type === 'home');
  const library = useMemo(
    () => ({ ...(home ? { place: home } : {}), personal: personal ?? [], usuals: usuals ?? [] }),
    [home, personal, usuals],
  );

  const pots = saving ?? livePots;
  const mealDay = passed.eatenAt ? todayFor(profile, new Date(passed.eatenAt)) : today;
  const rows = (pots ?? []).map((pot) => ({ pot, amount: plateAmount(pot, chosen, today, passed.savedPotId, mealDay) }));
  const onPlate = rows.filter((row) => row.amount > 0);
  const items = [...onPlate.map((row) => platePreviewItem(row.pot, row.amount)), ...extras];
  const nothing = items.length === 0;

  const addExtras = (picked: MealItem[]) => {
    setSearching(false);
    // A size question belongs to the review screen; here the amount is set with − and +.
    const added = picked.map((item) => {
      const { question: _question, ...rest } = item;
      return { ...rest, id: newItemId() };
    });
    setExtras((list) => [...list, ...added]);
  };

  const removeExtra = (item: MealItem) => {
    const index = extras.findIndex((e) => e.id === item.id);
    setExtras((list) => list.filter((e) => e.id !== item.id));
    // The row and its button are going: focus moves to the button under the list.
    addRow.current?.querySelector('button')?.focus();
    showToast(`Removed ${item.name}`, () => {
      setExtras((list) => {
        if (list.some((e) => e.id === item.id)) return list;
        const next = [...list];
        next.splice(Math.max(0, Math.min(index, next.length)), 0, item);
        return next;
      });
    });
  };

  const save = async () => {
    // One meal per plate: a double tap lands here twice before the button has gone grey.
    if (busy.current || nothing || !pots) return;
    busy.current = true;
    setSaving(pots);
    const input: PlateInput = {
      pots: onPlate.map((row) => ({ potId: row.pot.id, servings: row.amount })),
      extras,
    };
    if (passed.eatenAt) input.eatenAt = passed.eatenAt;
    if (passed.slot) input.slot = passed.slot;
    if (passed.placeId) input.placeId = passed.placeId;
    try {
      const { meal, undo } = await logPlate(input);
      // Offline the save is still local and safe; the toast says it syncs later (as Review does).
      const message = online ? `Saved · ${fmtApprox(roundTo10(mealMacros(meal).kcal))} kcal` : SAVED_OFFLINE_TOAST;
      showToast(message, () => void undo());
      navigate(PATHS.today, { replace: true });
    } catch (error) {
      busy.current = false;
      setSaving(null);
      showToast(
        error instanceof RangeError ? 'Those pots are finished or cleared. Nothing was saved.' : "Couldn't save this meal. Try again.",
      );
    }
  };

  // A time picked in the Log sheet ("last night") is said here, so it's never applied unseen.
  const when = passed.eatenAt
    ? [
        passed.slot ? SLOT_LABEL[passed.slot] : undefined,
        `${fmtRelativeDay(mealDay, today)} ${fmtTime(passed.eatenAt, timeSettings(profile).tz)}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  const loading = pots === undefined;
  const empty = !loading && pots.length === 0;

  return (
    <div className={[styles.screen, !loading && !empty ? styles.withFooter : ''].filter(Boolean).join(' ')}>
      <SubScreenHeader title="Make my plate" onBack={back} backLabel={hasHistory ? 'Back' : 'Back to Today'} />

      {stillCooking.length > 0 ? (
        <nav className={styles.stillCooking} aria-label="Dishes still cooking">
          {stillCooking.map((cook) => (
            <Button
              key={cook.id}
              variant="secondary"
              size="md"
              className={styles.continue}
              icon={<ChefHat size={18} strokeWidth={2} />}
              disabled={saving !== null}
              onClick={() => navigate(PATHS.cook(cook.id), { replace: true })}
            >
              <span className={styles.continueLabel}>Continue cooking · {cook.name}</span>
            </Button>
          ))}
        </nav>
      ) : null}

      {loading ? (
        <div className={styles.block}>
          <SkeletonList count={3} label="Loading your pots" />
        </div>
      ) : empty ? (
        <div className={styles.block}>
          <EmptyState
            icon={<CookingPot />}
            headline="No pots with servings left"
            body="Cook a meal and save it to the fridge. Then plate it up here."
            actionLabel="Cook a meal"
            onAction={() => navigate(PATHS.cookNew)}
          />
        </div>
      ) : (
        <>
          <p className={styles.intro}>
            One meal from your pots. Set how much of each you had.
            {when ? <span className={styles.when}>{when}</span> : null}
          </p>

          <SectionHeading>From your pots</SectionHeading>
          <ul className={styles.cards}>
            {rows.map(({ pot, amount }) => (
              <li key={pot.id}>
                <Card radius="card" padding="14px 16px">
                  <div className={styles.head}>
                    {pot.thumb ? <img className={styles.thumb} src={pot.thumb} alt="" /> : null}
                    <div className={styles.text}>
                      <h3 className={styles.name}>{pot.name}</h3>
                      <p className={styles.detail}>
                        {servingsLeftText(pot.servingsLeft, pot.servings)} · {cookedText(pot.cookedOn, today)}
                      </p>
                      <p className={styles.detail}>{kcalText(potServingKcal(pot))} kcal a serving</p>
                    </div>
                  </div>
                  <AmountStepper
                    name={pot.name}
                    value={amount}
                    valueText={plateServingsText(amount)}
                    detail={amount > 0 ? `${kcalText(potServingKcal(pot) * amount)} kcal` : 'Not on your plate'}
                    min={0}
                    max={pot.servingsLeft}
                    disabled={saving !== null}
                    onChange={(next) => setChosen((all) => ({ ...all, [pot.id]: next }))}
                  />
                  <SomeoneElseHad pot={pot} disabled={saving !== null} className={styles.shared} />
                </Card>
              </li>
            ))}
          </ul>

          <SectionHeading>Anything else</SectionHeading>
          {extras.length > 0 ? (
            <ul className={styles.cards}>
              {extras.map((item) => {
                const name = itemDisplayName(item);
                return (
                  <li key={item.id}>
                    <Card radius="card" padding="12px 16px">
                      <div className={styles.head}>
                        <div className={styles.text}>
                          <h3 className={styles.name}>{name}</h3>
                        </div>
                        <button
                          type="button"
                          className={styles.remove}
                          aria-label={`Remove ${name}`}
                          disabled={saving !== null}
                          onClick={() => removeExtra(item)}
                        >
                          <Trash2 size={18} strokeWidth={2} aria-hidden="true" />
                        </button>
                      </div>
                      <AmountStepper
                        name={name}
                        value={item.quantity}
                        valueText={fmtQuantity(item.quantity)}
                        detail={`${kcalText(itemsKcal([item]))} kcal`}
                        // − stops at half: Remove takes it off the plate.
                        min={Math.min(0.5, item.quantity)}
                        max={Math.max(MAX_EXTRA_QUANTITY, item.quantity)}
                        disabled={saving !== null}
                        onChange={(next) => setExtras((list) => list.map((e) => (e.id === item.id ? setQuantity(e, next) : e)))}
                      />
                    </Card>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div ref={addRow} className={styles.add}>
            <Button
              variant="secondary"
              size="md"
              icon={<Plus size={18} strokeWidth={2} />}
              disabled={saving !== null}
              onClick={() => setSearching(true)}
            >
              Add something else
            </Button>
            <p className={styles.hint}>A fried egg, tofu, keropok.</p>
          </div>
          {nothing ? <p className={styles.nothing}>Nothing on your plate yet. Tap + on a pot.</p> : null}

          <RangeTotal
            totalKcalLabel={fmtKcal(roundTo10(itemsKcal(items)))}
            rangeLabel={fmtRange(itemsRange(items))}
            actionLabel="Save meal"
            actionSize="plate"
            onAction={() => void save()}
            disabled={nothing || saving !== null}
          />
        </>
      )}

      <ItemSearchSheet open={searching} onClose={() => setSearching(false)} title="Add something else" ctx={library} onPick={addExtras} />
    </div>
  );
}
