/**
 * Estimates the saved meals that were logged without the AI (db/mealEstimates.ts), oldest first, once
 * it can be asked: at start-up, when the connection returns, when you come back to the app or sign
 * in, and when a meal joins the queue.
 *
 * - One tab at a time (a Web Lock), one meal at a time. The meal is read again when the answer
 *   arrives and only its items still pending are replaced, in one transaction with the job, so an
 *   edit or a delete made meanwhile stands.
 * - Offline, signed out, AI off or no endpoint: nothing is sent, and the next of the moments above
 *   tries again.
 * - An answer that fails waits: 30 s, then 2, 10 and 60 minutes. After MAX_ATTEMPTS the queue gives
 *   up on the meal, because each try may have been a paid read; the item stays pending and Review
 *   offers Estimate now. Lost connections wait the same way and have a longer limit (MAX_DROPS);
 *   coming back online ends their wait.
 */
import { liveQuery } from 'dexie';
import { createActions, defaultMealName } from '@/db/actions';
import type { KiraMakanDb } from '@/db/db';
import { loadEstimateContext } from '@/db/logging';
import { canEstimateLater, type MealEstimateJob } from '@/db/mealEstimates';
import { getMeal, getPhoto } from '@/db/repo';
import type { MealLog } from '@/domain/types';
import type { DocumentHost, EventHost, SyncLocks, SyncTimers } from '@/sync/engine';
import { hasPendingItems, pendingRequest, withEstimated } from './pending';
import { estimateMeal } from './service';
import type { AiSkipReason } from './types';

export interface PendingQueue {
  /** Starts working through the queue and watching. Safe to call again. */
  start(): void;
  dispose(): Promise<void>;
  /** Resolves when no run is going. */
  whenIdle(): Promise<void>;
}

export interface PendingQueueDeps {
  db: KiraMakanDb;
  /** Default: the app's estimator. Always called with mode 'always'. */
  estimate?: typeof estimateMeal;
  online?: () => boolean;
  /** Sign-in is set up and there's no session (default: no). */
  signedOut?: () => boolean;
  watchSession?: (listener: () => void) => () => void;
  /** The real clock, never the demo's pinned one. */
  clock?: () => number;
  timers?: SyncTimers;
  /** navigator.locks when present; null runs without a lock. */
  locks?: SyncLocks | null;
  win?: EventHost | undefined;
  doc?: DocumentHost | undefined;
  /** A meal got its estimate. */
  onEstimated?: (meal: MealLog) => void;
}

export const ESTIMATE_LOCK_NAME = 'kira-makan-meal-estimates';
export const RETRY_MS = [30_000, 120_000, 600_000, 3_600_000] as const;
export const RATE_LIMIT_WAIT_MS = 600_000;
export const MAX_ATTEMPTS = 5;
export const MAX_DROPS = 12;

/** Nothing can be asked until something changes; waiting doesn't help. */
const STOPS: ReadonlySet<AiSkipReason> = new Set<AiSkipReason>(['off', 'notConfigured', 'offline', 'notSignedIn']);

const noop = (): void => undefined;

const browserTimers: SyncTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export function createPendingQueue(deps: PendingQueueDeps): PendingQueue {
  const { db } = deps;
  const actions = createActions(db);
  const estimate = deps.estimate ?? estimateMeal;
  const online = deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const signedOut = deps.signedOut ?? (() => false);
  const clock = deps.clock ?? (() => Date.now());
  const timers = deps.timers ?? browserTimers;
  const locks = deps.locks !== undefined ? deps.locks : typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
  const win = 'win' in deps ? deps.win : typeof window === 'undefined' ? undefined : window;
  const doc = 'doc' in deps ? deps.doc : typeof document === 'undefined' ? undefined : document;

  const cleanups: (() => void)[] = [];
  let started = false;
  let running: Promise<void> | null = null;
  let again = false;
  let reconnected = false;
  let timer: unknown;
  const stopped = new AbortController();

  function wakeAt(at: number): void {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(run, Math.max(0, at - clock()));
  }

  const patchJob = (job: MealEstimateJob, patch: Partial<MealEstimateJob>) => db.mealEstimates.where('mealId').equals(job.mealId).modify(patch);
  const giveUp = (job: MealEstimateJob) => patchJob(job, { gaveUp: true });

  async function postpone(job: MealEstimateJob, lostConnection: boolean): Promise<void> {
    const attempts = lostConnection ? job.attempts : job.attempts + 1;
    const drops = lostConnection ? (job.drops ?? 0) + 1 : 0;
    const tries = lostConnection ? drops : attempts;
    const wait = RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)] ?? RETRY_MS[0];
    await patchJob(job, { notBefore: clock() + wait, attempts, drops, ...(attempts >= MAX_ATTEMPTS || drops >= MAX_DROPS ? { gaveUp: true } : {}) });
  }

  /** The jobs still to do. One given up on goes when its meal no longer waits. */
  async function openJobs(): Promise<MealEstimateJob[]> {
    const jobs = await db.mealEstimates.toArray();
    for (const job of jobs.filter((j) => j.gaveUp)) {
      const meal = await getMeal(db, job.mealId);
      if (!meal || !hasPendingItems(meal)) await db.mealEstimates.delete(job.mealId);
    }
    return jobs.filter((job) => !job.gaveUp);
  }

  /** The answer goes on the meal as it is now; false when there was nothing left to put it on. */
  function apply(job: MealEstimateJob, items: MealLog['items'], asked: MealLog): Promise<MealLog | undefined> {
    return db.transaction('rw', [db.meals, db.pots, db.driveJobs, db.driveMeta, db.profile, db.mealEstimates], async () => {
      if (!(await db.mealEstimates.get(job.mealId))) return undefined;
      await db.mealEstimates.delete(job.mealId);
      const meal = await getMeal(db, job.mealId);
      if (!meal || !hasPendingItems(meal)) return undefined;
      const next = withEstimated(meal.items, items, asked.items);
      // "Meal from photo" gets its real name; one you gave it, or the words you typed, stay.
      const wasDefault = meal.name === defaultMealName(meal.items) || meal.name === defaultMealName(meal.items.filter((i) => i.pendingEstimate));
      return actions.updateMeal(meal.id, wasDefault ? { items: next, name: defaultMealName(next) } : { items: next });
    });
  }

  /** One meal. False ends the run: the next would meet the same thing. */
  async function runJob(job: MealEstimateJob): Promise<boolean> {
    const meal = await getMeal(db, job.mealId);
    const photo = meal?.photoId ? (await getPhoto(db, meal.photoId))?.blob : undefined;
    const request = meal ? pendingRequest(meal, { photo, label: job.label }) : undefined;
    if (!meal || !hasPendingItems(meal)) {
      await db.mealEstimates.delete(job.mealId);
      return true;
    }
    // Its photo has gone from this phone, say.
    if (!request) {
      await giveUp(job);
      return true;
    }
    const result = await estimate(request, await loadEstimateContext(db, meal.placeId), { mode: 'always', signal: stopped.signal });
    if (result.method === 'ai') {
      // Nothing it could name (not food, a blank photo): the placeholder stays for you to settle.
      if (result.items.length === 0) await giveUp(job);
      else {
        const estimated = await apply(job, result.items, meal);
        if (estimated) deps.onEstimated?.(estimated);
      }
      return true;
    }
    const reason = result.aiSkipped;
    if (reason === undefined || reason === 'notNeeded') {
      await giveUp(job);
      return true;
    }
    if (STOPS.has(reason) || !online()) return false;
    if (reason === 'rateLimited' || reason === 'forbidden' || reason === 'outdatedServer') {
      // About the account or the server, not this meal: every waiting meal stands back, none is dropped.
      await db.mealEstimates.toCollection().modify({ notBefore: clock() + (reason === 'rateLimited' ? RATE_LIMIT_WAIT_MS : (RETRY_MS.at(-1) ?? RATE_LIMIT_WAIT_MS)) });
      return false;
    }
    await postpone(job, reason === 'network');
    return true;
  }

  async function drain(): Promise<void> {
    if (reconnected) {
      reconnected = false;
      await db.mealEstimates.filter((job) => (job.drops ?? 0) > 0).modify({ notBefore: clock() });
    }
    while (!stopped.signal.aborted) {
      const jobs = await openJobs();
      if (jobs.length === 0) return;
      if (!canEstimateLater(await db.profile.get('me')) || !online() || signedOut()) return;
      // A wait longer than any this queue sets means the phone's clock moved: it doesn't count.
      const waits = (job: MealEstimateJob): boolean => job.notBefore > clock() && job.notBefore <= clock() + (RETRY_MS.at(-1) ?? 0);
      const due = jobs.filter((job) => !waits(job)).sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!due) {
        wakeAt(Math.min(...jobs.map((job) => job.notBefore)));
        return;
      }
      if (!(await runJob(due))) {
        const later = (await openJobs()).map((job) => job.notBefore).filter((at) => at > clock());
        if (later.length > 0) wakeAt(Math.min(...later));
        return;
      }
    }
  }

  function run(): void {
    if (!started || stopped.signal.aborted) return;
    if (running) {
      again = true;
      return;
    }
    running = (async () => {
      try {
        do {
          again = false;
          if (locks) await locks.request(ESTIMATE_LOCK_NAME, { signal: stopped.signal }, drain);
          else await drain();
        } while (again && !stopped.signal.aborted);
      } catch {
        // Stopped, or the database failed: look again a little later.
        if (!stopped.signal.aborted) wakeAt(clock() + RETRY_MS[0]);
      } finally {
        running = null;
      }
    })();
  }

  function listen(target: EventHost | undefined, type: string, listener: () => void): void {
    if (!target) return;
    target.addEventListener(type, listener);
    cleanups.push(() => target.removeEventListener(type, listener));
  }

  return {
    start() {
      if (started) return;
      started = true;
      // A meal joining the queue, or AI estimates switched back on. It also starts the first run.
      const subscription = liveQuery(async () => {
        const [ids, profile] = await Promise.all([db.mealEstimates.toCollection().primaryKeys(), db.profile.get('me')]);
        return `${profile?.aiEstimates ?? ''}:${ids.join(' ')}`;
      }).subscribe({ next: run, error: noop });
      cleanups.push(() => subscription.unsubscribe());
      listen(win, 'online', () => {
        reconnected = true;
        run();
      });
      listen(doc, 'visibilitychange', () => {
        if (doc?.visibilityState === 'visible') run();
      });
      if (deps.watchSession) {
        // It can fire inside supabase-js's own auth event: asking for a token there would wait on itself.
        cleanups.push(deps.watchSession(() => void timers.setTimeout(run, 0)));
      }
    },
    async dispose() {
      stopped.abort();
      timers.clearTimeout(timer);
      for (const cleanup of cleanups.splice(0)) cleanup();
      await running;
    },
    async whenIdle() {
      while (running) await running;
    },
  };
}
