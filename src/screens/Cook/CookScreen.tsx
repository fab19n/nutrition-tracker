/**
 * Cook a meal (/cook/:cookId, and /cook/new): the shell around one dish in progress. The step is
 * in the address, so a reload comes back to the same place: no query = collecting ingredients,
 * ?step=check = the check before the pot photo, ?step=serve = the pot photo and its servings.
 * Collecting has this screen's header (the name can be changed) and the tabs; the two later steps
 * bring their own headers, and their Back comes back here.
 *
 * A step opened from the ingredients is a history entry of its own, so the phone's back button
 * returns to them. Saving pops that entry first and then replaces the ingredients' one, so no Back
 * ever lands on the dish that has just gone.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams, type Location } from 'react-router';
import { goBack } from '@/app/history';
import { PATHS } from '@/app/paths';
import { EmptyState } from '@/components/EmptyState/EmptyState';
import { servingsText } from '@/components/PotCard/PotCard';
import { SkeletonList } from '@/components/Skeleton/Skeleton';
import { createCook, createCookFromRecipe, discardCook, renameCook, touchCook } from '@/cook/actions';
import { kickCookQueue } from '@/cook/appQueue';
import { useCook, useOpenCooks, type CookLookup } from '@/cook/hooks';
import type { CookDraft } from '@/cook/types';
import { useToday } from '@/db/hooks';
import { potServingKcal, potState } from '@/db/pots';
import { fmtApprox, roundTo10 } from '@/domain/format';
import type { Id, Pot } from '@/domain/types';
import { useUiStore } from '@/state/ui';
import { useInFlight } from '@/screens/inFlight';
import type { LogPotsNavState } from '@/screens/LogPots/navState';
import CheckStep from './CheckStep';
import { CollectStep } from './CollectStep';
import { MissingDish, SavedPanel, type SavedDish } from './CookEnds';
import { CookHeader } from './CookHeader';
import { CookTabs } from './CookTabs';
import ServeStep from './ServeStep';
import { SAVE_FAILED } from './TypeItSheet';
import styles from './Cook.module.css';

const STILL_EMPTY = 'This dish is still empty. Add something to it first.';

/** The id in /cook/new: there's no such cook yet. */
const NEW_COOK_ID = 'new';

export type CookStep = 'collect' | 'check' | 'serve';

/** What the cooking screen keeps in its history entries (they survive a reload). */
interface CookHistoryState {
  /** This step was opened from the ingredients: Back pops to them. */
  fromCollect?: boolean;
  /** Nothing of the app is behind this entry, though replacing it gave it a key. */
  noBack?: boolean;
  saved?: SavedDish;
}

function historyState(location: Location): CookHistoryState {
  return (location.state as CookHistoryState | null) ?? {};
}

function hasHistory(location: Location): boolean {
  return location.key !== 'default' && !historyState(location).noBack;
}

/** For a replacing navigation: carries on whether there's anything behind. */
function carried(location: Location): CookHistoryState {
  return hasHistory(location) ? {} : { noBack: true };
}

function stepOf(value: string | null): CookStep {
  return value === 'check' || value === 'serve' ? value : 'collect';
}

/** Back from the first screen: where you came from, or Today (which offers "Continue cooking"). */
function useLeave() {
  const navigate = useNavigate();
  const location = useLocation();
  const canGoBack = hasHistory(location);
  return {
    canGoBack,
    leave: () => (canGoBack ? goBack(navigate) : void navigate(PATHS.today, { replace: true })),
  };
}

type StartError = 'recipeMissing' | 'failed';

/**
 * /cook/new: makes a cook (or picks up an empty one; ?recipe= cooks a saved pot again) and moves
 * on to its own address, replacing this one. The cook is made once, whatever React runs twice.
 */
function NewCook({ recipeId }: { recipeId: Id | undefined }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { canGoBack, leave } = useLeave();
  const creating = useRef<Promise<CookDraft> | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<StartError | null>(null);

  useEffect(() => {
    let current = true;
    creating.current ??= recipeId === undefined ? createCook() : createCookFromRecipe(recipeId);
    creating.current.then(
      (cook) => {
        if (current) void navigate(PATHS.cook(cook.id), { replace: true, state: carried(location) });
      },
      (reason: unknown) => {
        if (!current) return;
        setError(reason instanceof Error && reason.message.startsWith('Recipe not found') ? 'recipeMissing' : 'failed');
      },
    );
    return () => {
      current = false;
    };
    // Only another attempt starts again; the address and navigate change as it moves on.
  }, [attempt]);

  const retry = () => {
    creating.current = undefined;
    setError(null);
    setAttempt((n) => n + 1);
  };

  return (
    <div className={[styles.screen, styles.plain].join(' ')}>
      <CookHeader title="Cook a meal" onBack={leave} backLabel={canGoBack ? 'Back' : 'Back to Today'} />
      <div className={styles.block}>
        {error === 'recipeMissing' ? (
          <EmptyState
            headline="That recipe isn't here any more"
            body="Start a new dish and add what you're cooking."
            actionLabel="Start a new dish"
            // The same screen without ?recipe=: it's keyed by the recipe, so it starts afresh.
            onAction={() => void navigate(PATHS.cookNew, { replace: true, state: carried(location) })}
          />
        ) : error === 'failed' ? (
          <EmptyState headline="Couldn't start the dish" body="Nothing was lost. Try again." actionLabel="Try again" onAction={retry} />
        ) : (
          <SkeletonList count={3} label="Starting the dish" />
        )}
      </div>
    </div>
  );
}

type ReadyCook = Extract<CookLookup, { status: 'ready' }>;

function CookView({ cookId }: { cookId: Id }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const showToast = useUiStore((s) => s.showToast);
  const { canGoBack, leave } = useLeave();
  const today = useToday();
  const lookup = useCook(cookId);
  const openCooks = useOpenCooks();
  const inFlight = useInFlight();
  const step = stepOf(params.get('step'));
  /** The cook being saved or discarded: it goes from the database before this screen moves on. */
  const [leavingId, setLeavingId] = useState<Id | null>(null);
  const leaving = leavingId === cookId;
  const lastSeen = useRef<ReadyCook | undefined>(undefined);
  if (lookup.status === 'ready') lastSeen.current = lookup;
  /** Where a save goes once the step's own history entry has been popped. */
  const afterPop = useRef<((collect: Location) => void) | null>(null);
  const [finishingId, setFinishingId] = useState<Id | null>(null);

  const stored = historyState(location).saved;
  const saved = stored?.cookId === cookId ? stored : undefined;
  // While it's leaving, the screen carries on showing it as it last was.
  const view: CookLookup = lookup.status !== 'ready' && leaving && lastSeen.current?.cook.id === cookId ? lastSeen.current : lookup;
  const ready = view.status === 'ready' ? view : undefined;

  // Coming to the screen looks at the queue again: a pause after an error is lifted.
  useEffect(() => {
    kickCookQueue();
  }, []);

  // A visit (or a tab switch) makes this the dish "Continue cooking" opens.
  useEffect(() => {
    void touchCook(cookId).catch(() => undefined);
  }, [cookId]);

  // Back on the ingredients' entry after a save: it's replaced with where the save leads.
  useEffect(() => {
    const go = afterPop.current;
    if (!go || step !== 'collect') return;
    afterPop.current = null;
    setFinishingId(null);
    go(location);
  }, [step, location]);

  const others = (openCooks ?? []).filter((cook) => cook.id !== cookId);
  // Tabs stay put: in the order the dishes were started.
  const byStart = (a: CookDraft, b: CookDraft) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id);
  const otherTabs = [...others].sort(byStart);
  // A blank dish isn't listed among the open ones, but it is the tab you're on.
  const current = ready?.cook ?? openCooks?.find((cook) => cook.id === cookId);
  const tabs = current ? [...otherTabs, current].sort(byStart) : otherTabs;

  const openCook = (id: Id) => void navigate(PATHS.cook(id), { replace: true, state: carried(location) });

  const newDish = () =>
    void inFlight.run('new', async () => {
      try {
        // The blank dish you're on is picked up again, so there's nowhere to go: say why.
        const cook = await createCook();
        if (cook.id !== cookId) openCook(cook.id);
        else showToast(STILL_EMPTY);
      } catch {
        showToast(SAVE_FAILED);
      }
    });

  const toStep = (next: CookStep, replace: boolean) => {
    const to = next === 'collect' ? PATHS.cook(cookId) : `${PATHS.cook(cookId)}?step=${next}`;
    const state: CookHistoryState = replace ? historyState(location) : { fromCollect: true };
    void navigate(to, { replace, state });
  };

  /** Back from the check or the servings: to the ingredients. */
  const backToIngredients = () => {
    if (leaving) return;
    if (historyState(location).fromCollect) goBack(navigate);
    else void navigate(PATHS.cook(cookId), { replace: true, state: carried(location) });
  };

  const discard = async () => {
    setLeavingId(cookId);
    const name = ready?.cook.name ?? 'Dish';
    try {
      await discardCook(cookId);
    } catch {
      setLeavingId(null);
      showToast(SAVE_FAILED);
      return;
    }
    showToast(`Discarded ${name}`);
    const [next] = others;
    if (next) openCook(next.id);
    else leave();
  };

  /** Make my plate, starting the pot just saved at a serving. */
  const toPlate = (potId: Id) => {
    const state: LogPotsNavState = { savedPotId: potId };
    void navigate(PATHS.logPots, { replace: true, state });
  };

  /**
   * Leaves a saved dish: `go` replaces the ingredients' history entry. From a step opened above
   * it, that step's entry is popped first, so Back can't walk onto a dish that no longer exists.
   */
  const leaveSaved = (go: (from: Location) => void) => {
    if (step === 'collect' || !historyState(location).fromCollect) {
      go(location);
      return;
    }
    afterPop.current = go;
    setFinishingId(cookId);
    goBack(navigate);
  };

  const onSaved = (pot: Pot, intent: 'fridge' | 'plate') => {
    setLeavingId(cookId);
    // A pot dated by an old photo is saved already cleared: it isn't in the fridge, or on a plate.
    const cleared = potState(pot, today) === 'cleared';
    if (intent === 'plate' && !cleared) {
      showToast('Saved to the fridge');
      leaveSaved(() => toPlate(pot.id));
      return;
    }
    const stillCooking = (openCooks ?? []).some((cook) => cook.id !== cookId);
    const each = `${fmtApprox(roundTo10(potServingKcal(pot)))} kcal a serving`;
    if (!stillCooking) {
      showToast(cleared ? `Saved ${pot.name} as a cleared pot` : `Pot saved · ${each}`);
      leaveSaved(() => void navigate(PATHS.pot(pot.id), { replace: true }));
      return;
    }
    const done: SavedDish = {
      cookId,
      potId: pot.id,
      name: pot.name,
      detail: `About ${servingsText(pot.servings)} ${pot.servings === 1 ? 'serving' : 'servings'} · ${each}`,
      ...(cleared ? { cleared } : {}),
    };
    leaveSaved((from) => {
      void navigate(PATHS.cook(cookId), { replace: true, state: { ...carried(from), saved: done } satisfies CookHistoryState });
    });
  };

  const onStep = step !== 'collect';
  const gone = !ready && view.status === 'missing';

  let body;
  // A saved dish is gone for good, even while the database's news of it is still on the way.
  if (saved) {
    body = (
      <SavedPanel
        saved={saved}
        others={others}
        onContinue={openCook}
        onSeePot={() => void navigate(PATHS.pot(saved.potId), { replace: true })}
        onPlate={() => toPlate(saved.potId)}
      />
    );
  } else if (finishingId === cookId) {
    body = (
      <div className={styles.block}>
        <SkeletonList count={3} label="Saving the dish" />
      </div>
    );
  } else if (ready) {
    const { cook, photos } = ready;
    if (step === 'check') {
      body = (
        <CheckStep key={cook.id} cook={cook} photos={photos} onBack={backToIngredients} onPotPhotoAdded={() => toStep('serve', true)} />
      );
    } else if (step === 'serve') {
      body = (
        <ServeStep
          key={cook.id}
          cook={cook}
          photos={photos}
          onBack={backToIngredients}
          onRetakePhoto={() => toStep('check', true)}
          onSaving={(saving) => setLeavingId(saving ? cook.id : null)}
          onSaved={onSaved}
        />
      );
    } else {
      body = (
        <CollectStep
          key={cook.id}
          cook={cook}
          photos={photos}
          otherCooks={otherTabs}
          onDone={() => toStep('check', false)}
          onSeeServings={() => toStep('serve', false)}
          onDiscard={() => void discard()}
        />
      );
    }
  } else if (gone && openCooks !== undefined) {
    body = (
      <MissingDish
        others={others}
        onContinue={openCook}
        onNew={() => void navigate(PATHS.cookNew, { replace: true, state: carried(location) })}
        onPots={() => void navigate(PATHS.pots, { replace: true })}
      />
    );
  } else {
    body = (
      <div className={styles.block}>
        <SkeletonList count={3} label="Loading the dish" />
      </div>
    );
  }

  const showSaved = saved !== undefined;
  if (onStep && ready && !showSaved) return <>{body}</>;

  const collecting = ready !== undefined && !showSaved && finishingId !== cookId;
  // The tabs stay while the next dish loads, so the tab you tapped keeps the focus.
  const showTabs = !onStep && !showSaved && !gone && finishingId !== cookId && tabs.length > 0;

  return (
    <div className={[styles.screen, collecting ? '' : styles.plain].filter(Boolean).join(' ')}>
      <CookHeader
        // A dish's own header, so a half-typed name doesn't follow to another. Its key mustn't match the step's.
        key={`header:${cookId}`}
        title={showSaved ? 'Saved' : (current?.name ?? 'Cook a meal')}
        onBack={onStep && !showSaved && !gone ? backToIngredients : leave}
        backLabel={onStep && !showSaved && !gone ? 'Back to ingredients' : canGoBack ? 'Back' : 'Back to Today'}
        {...(collecting && !leaving
          ? {
              onRename: (name: string) => void renameCook(cookId, name).catch(() => showToast(SAVE_FAILED)),
              unnamed: ready.cook.nameFrom === 'default',
            }
          : {})}
      />
      {showTabs ? <CookTabs cooks={tabs} currentId={cookId} onSelect={openCook} onNew={newDish} /> : null}
      {body}
    </div>
  );
}

/** Cook a meal (/cook/:cookId, and /cook/new). */
export default function CookScreen() {
  const { cookId = NEW_COOK_ID } = useParams();
  const [params] = useSearchParams();
  if (cookId !== NEW_COOK_ID) return <CookView cookId={cookId} />;
  const recipeId = params.get('recipe') ?? undefined;
  return <NewCook key={recipeId ?? ''} recipeId={recipeId} />;
}
