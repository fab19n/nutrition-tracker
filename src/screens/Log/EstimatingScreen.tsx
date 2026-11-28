import { useEffect, useId, useMemo, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { PATHS } from '@/app/paths';
import { BottomSheet, SheetTitle } from '@/components/BottomSheet/BottomSheet';
import { SkeletonList } from '@/components/Skeleton/Skeleton';
import { SubScreenHeader } from '@/components/TopBar/TopBar';
import { Button } from '@/components/ui/Button';
import { db } from '@/db/db';
import { usePersonalItems, usePlace, useUsuals } from '@/db/hooks';
import { discardPhoto, loadEstimateContext } from '@/db/logging';
import { getPhoto, getProfile } from '@/db/repo';
import { clipText } from '@/domain/text';
import type { MealItem } from '@/domain/types';
import { estimateMeal, needsAi } from '@/estimate/service';
import type { AiSkipReason, EstimateRequest, EstimateResult } from '@/estimate/types';
import { useUiStore, type LogResume, type ReviewDraft } from '@/state/ui';
import { useBlobUrl, usePhotoUrl } from './hooks';
import { ItemSearchSheet } from './ItemSearchSheet';
import { manualItem } from './library';
import styles from './EstimatingScreen.module.css';

/** "Still working…" after this long (README › Loading). */
export const SLOW_AFTER_MS = 6000;

/** Shown on Review when a meal needed the AI but nobody is signed in (once per app session). */
export const SIGN_IN_HINT = 'Sign in under Settings to use AI estimates.';

let signInHintShown = false;

/** Tests: lets the sign-in hint show again. */
export function resetSignInHint(): void {
  signInHintShown = false;
}

/** The AI was skipped for want of a session, and the meal had something only the AI could read. */
function wantsSignIn(req: EstimateRequest, result: EstimateResult): boolean {
  return result.aiSkipped === 'notSignedIn' && needsAi(req, result);
}

/**
 * The AI was there to ask but gave no answer, so asking again can work (unlike offline or signed
 * out): now, or for the hourly limit and a function awaiting deployment, a little later.
 */
const RETRYABLE: ReadonlySet<AiSkipReason> = new Set<AiSkipReason>([
  'timeout',
  'network',
  'http',
  'badResponse',
  'rateLimited',
  'outdatedServer',
]);

/**
 * A photo only the AI can read, whose call failed: a "Meal from photo" placeholder would look like
 * the AI couldn't tell what it was, so the screen offers Try again instead.
 */
function photoCallFailed(req: EstimateRequest, result: EstimateResult): boolean {
  if (!req.photo && !req.label) return false;
  return result.aiSkipped !== undefined && RETRYABLE.has(result.aiSkipped) && result.items.every((item) => item.pendingEstimate);
}

/**
 * A photo only the AI can read, and nobody is signed in (or the session ran out): nothing was
 * sent. A "Meal from photo" at a fixed 600 kcal looked like the AI couldn't tell what it was, so
 * the screen says what's missing and where to fix it.
 */
function photoNeedsSignIn(req: EstimateRequest, result: EstimateResult): boolean {
  return Boolean(req.photo || req.label) && result.aiSkipped === 'notSignedIn';
}

/** Why a photo's call failed, in a few words, so "Try again" isn't a mystery. */
const FAIL_NOTE: Partial<Record<AiSkipReason, string>> = {
  timeout: 'The estimate took too long to come back.',
  network: "Couldn't reach the estimator.",
  http: 'The estimator had a problem.',
  badResponse: "The estimator's answer couldn't be read.",
  rateLimited: "You've reached the hourly limit for AI estimates. It works again a little later.",
  outdatedServer: 'The estimator needs updating before it can read this.',
};

function showSignInHint(): void {
  if (signInHintShown) return;
  signInHintShown = true;
  // CONTRACT: the ui store's toast only offers Undo. Once it takes an action label and handler
  // (C05 Toast already has actionLabel), add "Settings" → navigate(PATHS.settings) here.
  useUiStore.getState().showToast(SIGN_IN_HINT);
}

type Phase = 'working' | 'slow' | 'failed' | 'signIn';

/** S10 Estimating: the typed text (or photo) while the estimator reads it; S47 in place when it can't. */
export default function EstimatingScreen() {
  const draft = useUiStore((s) => s.reviewDraft);
  if (!draft || draft.items.length > 0 || (draft.flow !== 'text' && draft.flow !== 'photo')) {
    return <Navigate to={draft && draft.items.length > 0 ? PATHS.review : PATHS.today} replace />;
  }
  return <Estimating draft={draft} />;
}

function requestFor(draft: ReviewDraft, photo: Blob | undefined): EstimateRequest {
  const req: EstimateRequest = {};
  if (photo) req.photo = photo;
  if (draft.labelPhoto) req.label = draft.labelPhoto;
  if (photo || draft.labelPhoto) {
    if (draft.meta.text) req.caption = draft.meta.text;
  } else if (draft.meta.text) {
    req.text = draft.meta.text;
  }
  if (draft.meta.placeId) req.placeId = draft.meta.placeId;
  if (draft.meta.slot) req.slot = draft.meta.slot;
  return req;
}

function Estimating({ draft }: { draft: ReviewDraft }) {
  const navigate = useNavigate();
  const setReviewDraft = useUiStore((s) => s.setReviewDraft);
  const setLogResume = useUiStore((s) => s.setLogResume);
  const [phase, setPhase] = useState<Phase>('working');
  const [attempt, setAttempt] = useState(0);
  const [fallback, setFallback] = useState<'library' | 'manual' | null>(null);
  const [failNote, setFailNote] = useState<string | undefined>(undefined);
  const mealPhotoUrl = usePhotoUrl(draft.meta.photoId, 'blob');
  // A label on its own is the only picture there is.
  const labelUrl = useBlobUrl(draft.meta.photoId ? undefined : draft.labelPhoto);
  const photoUrl = mealPhotoUrl ?? labelUrl;
  const statusId = useId();
  const text = draft.meta.text ?? '';
  const isPhoto = draft.flow === 'photo';

  const toReview = (items: MealItem[]) => {
    const latest = useUiStore.getState().reviewDraft ?? draft;
    setReviewDraft({ ...latest, items });
    navigate(PATHS.review, { replace: true });
  };

  useEffect(() => {
    const controller = new AbortController();
    setPhase('working');
    setFailNote(undefined);
    const slow = setTimeout(() => setPhase((p) => (p === 'working' ? 'slow' : p)), SLOW_AFTER_MS);
    void (async () => {
      try {
        const current = useUiStore.getState().reviewDraft ?? draft;
        // The profile is read here rather than through useProfile(), so the saved AI setting
        // ('off' included) applies even before the live query has loaded.
        const [ctx, stored, profile] = await Promise.all([
          loadEstimateContext(db, current.meta.placeId),
          current.meta.photoId ? getPhoto(db, current.meta.photoId) : Promise.resolve(undefined),
          getProfile(db),
        ]);
        const req = requestFor(current, stored?.blob);
        // A photo the AI can't read yet comes back as a pending "Meal from photo".
        const result = await estimateMeal(req, ctx, { signal: controller.signal, mode: profile?.aiEstimates });
        if (controller.signal.aborted) return;
        if (photoNeedsSignIn(req, result)) {
          setPhase('signIn');
          return;
        }
        if (result.items.length === 0 || photoCallFailed(req, result)) {
          setFailNote(result.aiSkipped ? FAIL_NOTE[result.aiSkipped] : undefined);
          setPhase('failed');
          return;
        }
        if (wantsSignIn(req, result)) showSignInHint();
        toReview(result.items);
      } catch {
        if (!controller.signal.aborted) setPhase('failed');
      } finally {
        clearTimeout(slow);
      }
    })();
    return () => {
      controller.abort();
      clearTimeout(slow);
    };
    // A new attempt (Try again) restarts the estimate; the draft is read fresh from the store.
  }, [attempt]);

  const cancel = () => {
    if (isPhoto && draft.meta.photoId && !draft.meta.editingMealId) void discardPhoto(db, draft.meta.photoId);
    // Back to the Log sheet with the text still there, and the Place, time and slot it had (the
    // check-in's "last night" time included), so a new estimate still lands on that day.
    const { placeId, placeName, eatenAt, slot, timeFromSlot } = (useUiStore.getState().reviewDraft ?? draft).meta;
    const resume: LogResume = {};
    if (placeId) resume.placeId = placeId;
    else if (placeName) resume.placeName = placeName;
    if (eatenAt) resume.eatenAt = eatenAt;
    if (eatenAt && timeFromSlot) resume.timeFromSlot = true;
    if (slot) resume.slot = slot;
    setLogResume(resume);
    // A time the slot chip set is today's and stays a slot time; only a picked time is a preset.
    const at = eatenAt && !timeFromSlot ? `&at=${encodeURIComponent(eatenAt)}` : '';
    navigate(`${draft.backTo ?? PATHS.today}?sheet=log${at}`, { replace: true });
  };

  const failed = phase === 'failed';
  return (
    <div className={styles.screen}>
      <SubScreenHeader title="Reading your meal" onBack={cancel} />

      {isPhoto ? (
        <div className={styles.photoCard}>
          {photoUrl ? <img className={styles.photo} src={photoUrl} alt={mealPhotoUrl ? 'Your meal' : 'Nutrition label'} /> : <div className={styles.photoPlaceholder} aria-hidden="true" />}
          {text ? <p className={styles.caption}>“{text}”</p> : null}
        </div>
      ) : (
        <blockquote className={styles.quote}>“{text}”</blockquote>
      )}

      {phase === 'signIn' ? (
        // Settings is a screen of its own: coming back here reads the photo again with the new session.
        <SignInState onSettings={() => navigate(PATHS.settings)} onLibrary={() => setFallback('library')} onManual={() => setFallback('manual')} />
      ) : failed ? (
        <FailedState
          {...(failNote ? { note: failNote } : {})}
          onRetry={() => setAttempt((n) => n + 1)}
          onLibrary={() => setFallback('library')}
          onManual={() => setFallback('manual')}
        />
      ) : (
        <>
          <div className={styles.skeleton}>
            <SkeletonList count={4} label="Estimating your meal" />
          </div>
          <p id={statusId} className={styles.status} aria-live="polite">
            {phase === 'slow' ? 'Still working…' : 'Estimating… this takes a few seconds'}
          </p>
          <div className={styles.cancelRow}>
            <button type="button" className={styles.cancel} onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      )}

      <LibraryFallback open={fallback === 'library'} onClose={() => setFallback(null)} draft={draft} onPick={toReview} />
      <ManualFallback open={fallback === 'manual'} onClose={() => setFallback(null)} defaultName={text} onAdd={(item) => toReview([item])} />
    </div>
  );
}

function FailedState({ note, onRetry, onLibrary, onManual }: { note?: string; onRetry: () => void; onLibrary: () => void; onManual: () => void }) {
  const titleId = useId();
  return (
    <section className={styles.failed} role="alert" aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.failedTitle}>
        Couldn't estimate this right now.
      </h2>
      {note ? <p className={styles.failedBody}>{note}</p> : null}
      <p className={styles.failedBody}>Try again, or pick from your library. What you typed is kept.</p>
      <div className={styles.failedActions}>
        <Button onClick={onRetry}>Try again</Button>
        <Button variant="secondary" size="md" onClick={onLibrary}>
          Pick from your library
        </Button>
        <Button variant="ghost" size="md" onClick={onManual}>
          Enter kcal yourself
        </Button>
      </div>
    </section>
  );
}

function SignInState({ onSettings, onLibrary, onManual }: { onSettings: () => void; onLibrary: () => void; onManual: () => void }) {
  const titleId = useId();
  return (
    <section className={styles.failed} role="alert" aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.failedTitle}>
        Sign in to read your photo
      </h2>
      <p className={styles.failedBody}>
        Photos are read by the AI, which needs you signed in. Sign in under Settings, then come back here and it reads this photo. Your photo is kept.
      </p>
      <div className={styles.failedActions}>
        <Button onClick={onSettings}>Open Settings</Button>
        <Button variant="secondary" size="md" onClick={onLibrary}>
          Pick from your library
        </Button>
        <Button variant="ghost" size="md" onClick={onManual}>
          Enter kcal yourself
        </Button>
      </div>
    </section>
  );
}

function LibraryFallback({ open, onClose, draft, onPick }: { open: boolean; onClose: () => void; draft: ReviewDraft; onPick: (items: MealItem[]) => void }) {
  const personal = usePersonalItems();
  const usuals = useUsuals();
  const place = usePlace(draft.meta.placeId);
  const ctx = useMemo(
    () => ({ ...(place ? { place } : {}), personal: personal ?? [], usuals: usuals ?? [] }),
    [place, personal, usuals],
  );
  return (
    <ItemSearchSheet
      open={open}
      onClose={onClose}
      title="Pick from your library"
      ctx={ctx}
      initialQuery={draft.meta.text?.split(',')[0]?.trim() ?? ''}
      onPick={onPick}
    />
  );
}

function ManualFallback({ open, onClose, defaultName, onAdd }: { open: boolean; onClose: () => void; defaultName: string; onAdd: (item: MealItem) => void }) {
  return (
    <BottomSheet open={open} onClose={onClose} title="Enter kcal yourself">
      <SheetTitle>Enter kcal yourself</SheetTitle>
      {open ? <ManualForm defaultName={defaultName} onAdd={onAdd} /> : null}
    </BottomSheet>
  );
}

function ManualForm({ defaultName, onAdd }: { defaultName: string; onAdd: (item: MealItem) => void }) {
  const nameId = useId();
  const kcalId = useId();
  const [name, setName] = useState(() => clipText(defaultName, 60));
  const [kcal, setKcal] = useState('');
  const value = Number(kcal);
  const valid = kcal.trim() !== '' && Number.isFinite(value) && value > 0 && value < 10000;
  return (
    <form
      className={styles.manual}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onAdd(manualItem(name, value));
      }}
    >
      <label htmlFor={nameId} className={styles.fieldLabel}>
        What was it?
      </label>
      <input id={nameId} className={styles.field} value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      <label htmlFor={kcalId} className={styles.fieldLabel}>
        kcal
      </label>
      <input
        id={kcalId}
        className={styles.field}
        value={kcal}
        inputMode="numeric"
        placeholder="e.g. 650"
        autoComplete="off"
        onChange={(e) => setKcal(e.target.value.replace(/[^\d]/g, ''))}
      />
      <div className={styles.manualAction}>
        <Button type="submit" disabled={!valid}>
          Add to review
        </Button>
      </div>
    </form>
  );
}
