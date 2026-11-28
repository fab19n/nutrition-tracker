/**
 * The cook photo queue (design/cook-a-meal-spec.md §3, §5): reads the waiting photos, both kinds,
 * one at a time and oldest first, while the app is open and the AI can be asked. The queue is the
 * cookPhotos table itself, so it survives restarts.
 *
 * - One reader at a time: a run holds the 'kira-makan-cook' Web Lock when the browser has one, so
 *   a second tab neither reads a photo twice nor takes back one the first is reading. Under the
 *   lock, any photo still 'reading' was left by a run that ended (the app closed): it waits again.
 *   Without Web Locks that happens once, when this tab starts.
 * - A photo is claimed 'waiting' → 'reading' in a transaction, and its answer is applied in
 *   another that reads the photo and the cook again: dropped when either is gone, and given to the
 *   cook the photo is in now (it may have been moved), never the one it was sent from.
 * - Nothing is asked of the AI while it can't answer (`blocked`): switched off in Settings, not
 *   set up, offline or signed out. Photos then stay waiting, not failed. The demo is no exception,
 *   just as it isn't for meal estimates (estimate/service.ts).
 * - What a failure does:
 *   offline, notSignedIn, notConfigured: the photo waits, and so does the queue.
 *   rateLimited: the photo waits until the server's Retry-After (retryAt), and so does the queue.
 *   badResponse, and an HTTP refusal of this one request (400, 413, 415, 422): the photo fails and
 *   the next is read.
 *   timeout, network, other HTTP errors, forbidden, outdatedServer: these would likely meet every
 *   photo, so one outage mustn't fail them all. The first photo to meet one fails with its reason
 *   and the queue pauses. Until a reading succeeds, later photos meeting one stay waiting, unless
 *   you asked to try that photo again (you get an answer) or it has failed three times (a photo
 *   that always times out mustn't hold up the rest for good). A timeout, network or HTTP pause
 *   ('unreachable') ends by itself after 30 s, then 2, 5 and 10 minutes. Forbidden and an old
 *   server can't be waited out: they pause until something changes. Any of these pauses also ends
 *   when the connection returns, you come back to the app, sign in, or kick the queue. Only time
 *   ends a rate limit.
 * - A reading in flight is cancelled when its photo is removed, and by stop().
 * - An answer the database won't take has been paid for, so sending the photo again is bounded:
 *   it waits (30 s, then longer), and the third time it fails ('notSaved') until you ask. If even
 *   that can't be written, the queue skips the photo until you kick it or try it again.
 *
 * Everything outside the database comes in through CookQueueDeps, so tests drive it with a fake
 * reader, clock, timers and online state. appQueue.ts builds the app's queue.
 */
import { liveQuery } from 'dexie';
import { newId, type KiraMakanDb } from '@/db/db';
import type { Id } from '@/domain/types';
import type { CookReader, IngredientRead, PotRead } from '@/estimate/cookTypes';
import { EstimateUnavailableError, type EstimateUnavailableReason } from '@/estimate/errors';
import type { DocumentHost, EventHost, SyncLocks, SyncTimers } from '@/sync/engine';
import { retryPhotoIn } from './cooks';
import { MAX_ROW_NAME, askOilAgain, askWaterAgain, effectiveIngredients, ingredientRequestRows, potRequestIngredients, rowsFromRead } from './ingredients';
import { servingsFromWeight } from './maths';
import { photoPrepared, shrinkForSending } from './photos';
import { givenName } from './state';
import type { CookDraft, CookPhoto, CookPhotoError } from './types';

/** Why nothing is being read right now. */
export type CookQueueBlock =
  /** AI estimates are switched off in Settings. */
  | 'aiOff'
  | 'notConfigured'
  | 'offline'
  | 'notSignedIn'
  | 'rateLimited'
  /** The estimator didn't answer: the queue tries again soon. */
  | 'unreachable'
  /** This account isn't allowed to use AI estimates. */
  | 'forbidden'
  /** The deployed estimate function is older than the app. */
  | 'outdatedServer';

export interface CookQueueState {
  /** Set while the AI can't be asked: "Set servings myself" may show. */
  blocked?: CookQueueBlock;
  /** 'rateLimited' and 'unreachable': when the queue tries again by itself (ms since 1970, real time). */
  retryAt?: number;
  readingPhotoId?: Id;
}

export interface CookQueue {
  /** Starts reading and watching. Safe to call again. */
  start(): void;
  /**
   * Looks again. By default as you asking: a pause after an error is lifted (a rate limit isn't).
   * 'jobs' only looks, lifting nothing.
   */
  kick(trigger?: 'user' | 'jobs'): void;
  /** Try again on a failed photo: it waits again, and its answer is reported even mid-outage. */
  retry(photoId: Id): Promise<boolean>;
  /** Cancels the reading in flight and waits; nothing is read until resume() (Delete everything). */
  stop(): Promise<void>;
  /** After stop(): forgets pauses and failure counts, and reads again. */
  resume(): void;
  dispose(): Promise<void>;
  /** Resolves when no run is going. */
  whenIdle(): Promise<void>;
  /** The same object until something changes (for useSyncExternalStore). */
  getState(): CookQueueState;
  subscribe(listener: () => void): () => void;
}

export interface CookQueueDeps {
  db: KiraMakanDb;
  reader: CookReader;
  /** There is an estimate endpoint (default: yes). */
  configured?: () => boolean;
  /** Sign-in is set up and there's no session (default: no). */
  signedOut?: () => boolean;
  /** `key` changes when who is signed in changes; `watch` calls on every session event. */
  session?: { key: () => string; watch: (listener: () => void) => () => void };
  /** navigator.onLine */
  online?: () => boolean;
  /** Date.now: the real clock, never the demo's pinned one. */
  clock?: () => number;
  timers?: SyncTimers;
  /** navigator.locks when present; null runs without a lock. */
  locks?: SyncLocks | null;
  win?: EventHost | undefined;
  doc?: DocumentHost | undefined;
  /** Resolves once a new photo has been shrunk. */
  prepared?: (photoId: Id) => Promise<void>;
  /** Shrinks a photo that never was. */
  shrink?: (blob: Blob) => Promise<Blob>;
  makeId?: () => Id;
}

export const COOK_LOCK_NAME = 'kira-makan-cook';
/** How long an 'unreachable' pause lasts: the first, second, third, then every later one. */
export const UNREACHABLE_BACKOFF_MS = [30_000, 120_000, 300_000, 600_000] as const;
/** A rate limit without a Retry-After waits this long. */
export const RATE_LIMIT_DEFAULT_SECONDS = 60;
/** No Retry-After is believed beyond this (the limit is per hour). */
export const RATE_LIMIT_MAX_SECONDS = 2 * 60 * 60;
/** Mid-outage, a photo fails after this many tries of its own. */
export const MAX_TRIES_IN_OUTAGE = 3;
/** A photo fails after this many answers the database wouldn't take: each one was a paid read. */
export const MAX_UNSTORED_READS = 3;

/** HTTP answers that are about this one request, not the service. */
const REFUSED_REQUEST_STATUSES: ReadonlySet<number> = new Set([400, 413, 415, 422]);

interface Pause {
  reason: CookQueueBlock;
  /** When it ends by itself; undefined = when something changes. */
  until?: number;
}

type Trigger = 'start' | 'jobs' | 'online' | 'visible' | 'session' | 'user' | 'timer';

/** Triggers that mean things may be different now. */
const LIFTS_PAUSE: ReadonlySet<Trigger> = new Set<Trigger>(['online', 'visible', 'session', 'user']);

interface Job {
  photo: CookPhoto;
  /** The cook as it was when the photo was claimed: what the request is built from. */
  cook: CookDraft;
}

const noop = (): void => undefined;

const browserTimers: SyncTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

function browserLocks(): SyncLocks | null {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
}

function abortedError(): DOMException {
  return new DOMException('The cook queue stopped.', 'AbortError');
}

/** The promise, or a rejection as soon as the signal fires (whatever the promise then does). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function byAge(a: CookPhoto, b: CookPhoto): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function settled(photo: CookPhoto, status: 'waiting' | 'done'): CookPhoto {
  const next: CookPhoto = { ...photo, status };
  delete next.error;
  delete next.retryAt;
  return next;
}

export function createCookQueue(deps: CookQueueDeps): CookQueue {
  const { db, reader } = deps;
  const configured = deps.configured ?? (() => true);
  const signedOut = deps.signedOut ?? (() => false);
  const online = deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const clock = deps.clock ?? (() => Date.now());
  const timers = deps.timers ?? browserTimers;
  const locks = deps.locks === undefined ? browserLocks() : deps.locks;
  const win = 'win' in deps ? deps.win : typeof window === 'undefined' ? undefined : window;
  const doc = 'doc' in deps ? deps.doc : typeof document === 'undefined' ? undefined : document;
  const prepared = deps.prepared ?? photoPrepared;
  const shrink = deps.shrink ?? shrinkForSending;
  const makeId = deps.makeId ?? newId;

  let state: CookQueueState = {};
  const listeners = new Set<() => void>();
  const cleanups: (() => void)[] = [];

  let started = false;
  let disposed = false;
  let stopDepth = 0;
  let runPromise: Promise<void> | null = null;
  let rerun = false;
  let run: AbortController | null = null;
  let reading: { photoId: Id; controller: AbortController } | null = null;
  /** Without Web Locks, left-over 'reading' photos are taken back only once. */
  let tookBack = false;

  // Pauses and failure counts: in memory, so a restart tries again.
  let pause: Pause | null = null;
  let rateLimitedUntil = 0;
  /** After a database failure: no run before this, or putting the photo back would start one at once, round and round. */
  let holdUntil = 0;
  /** Errors in a row that would meet every photo. */
  let outage = 0;
  const tries = new Map<Id, number>();
  const askedAgain = new Set<Id>();
  /** Per photo: reads in a row whose outcome couldn't be stored. */
  const unstored = new Map<Id, number>();
  /** Photos that couldn't even be marked as failed: not read again until you ask. */
  const stuck = new Set<Id>();
  /** How long the next hold after a database failure lasts. */
  let holdMs: number = UNREACHABLE_BACKOFF_MS[0];

  // -------------------------------------------------------------------------
  // State and timer
  // -------------------------------------------------------------------------

  function setState(next: CookQueueState): void {
    if (next.blocked === state.blocked && next.retryAt === state.retryAt && next.readingPhotoId === state.readingPhotoId) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  let timer: { handle: unknown; at: number } | null = null;

  function clearTimer(): void {
    if (timer) timers.clearTimeout(timer.handle);
    timer = null;
  }

  function wakeAt(at: number): void {
    if (timer?.at === at) return;
    clearTimer();
    const handle = timers.setTimeout(() => {
      timer = null;
      request('timer');
    }, Math.max(0, at - clock()));
    timer = { handle, at };
  }

  // -------------------------------------------------------------------------
  // Can the AI be asked?
  // -------------------------------------------------------------------------

  /** The latest rate limit still running: this run's, or one stored on a waiting photo. */
  async function rateLimitEnd(): Promise<number> {
    const waiting = await db.cookPhotos.where('status').equals('waiting').toArray();
    const longest = clock() + RATE_LIMIT_MAX_SECONDS * 1000;
    let until = rateLimitedUntil;
    for (const photo of waiting) {
      const stored = photo.retryAt === undefined ? NaN : Date.parse(photo.retryAt);
      // A time further off than any limit means the phone's clock moved: it doesn't count.
      if (stored > until && stored <= longest) until = stored;
    }
    return until;
  }

  async function currentBlock(): Promise<Pause | null> {
    const profile = await db.profile.get('me');
    if (profile?.aiEstimates === 'off') return { reason: 'aiOff' };
    if (!configured()) return { reason: 'notConfigured' };
    if (!online()) return { reason: 'offline' };
    if (signedOut()) return { reason: 'notSignedIn' };
    const limit = await rateLimitEnd();
    if (limit > clock()) return { reason: 'rateLimited', until: limit };
    if (pause?.until !== undefined && pause.until <= clock()) pause = null;
    return pause;
  }

  function showBlock(block: Pause | null): void {
    if (disposed || stopDepth > 0) return;
    const wake = block ? block.until : holdUntil > clock() ? holdUntil : undefined;
    if (wake !== undefined) wakeAt(wake);
    else clearTimer();
    const next: CookQueueState = {};
    if (block) next.blocked = block.reason;
    if (block?.until !== undefined) next.retryAt = block.until;
    // A reading already on its way carries on, whatever changed since.
    if (reading) next.readingPhotoId = reading.photoId;
    setState(next);
  }

  // -------------------------------------------------------------------------
  // The queue in the database
  // -------------------------------------------------------------------------

  function inCooks<T>(work: () => Promise<T>): Promise<T> {
    return db.transaction('rw', [db.cooks, db.cookPhotos], work);
  }

  async function takeBackLeftOvers(): Promise<void> {
    await db.cookPhotos.where('status').equals('reading').modify({ status: 'waiting' });
  }

  async function oldestWaiting(): Promise<CookPhoto | undefined> {
    return (await db.cookPhotos.where('status').equals('waiting').toArray()).filter((photo) => !stuck.has(photo.id)).sort(byAge)[0];
  }

  /** Whether a newer pot photo than this one is in the same cook. Call it inside a transaction. */
  async function superseded(photo: CookPhoto): Promise<boolean> {
    if (photo.kind !== 'pot') return false;
    const others = await db.cookPhotos.where('cookId').equals(photo.cookId).toArray();
    return others.some((other) => other.kind === 'pot' && other.id !== photo.id && byAge(other, photo) > 0);
  }

  function claim(photoId: Id): Promise<Job | undefined> {
    return inCooks(async () => {
      const photo = await db.cookPhotos.get(photoId);
      if (!photo || photo.status !== 'waiting') return undefined;
      const cook = await db.cooks.get(photo.cookId);
      if (!cook || (await superseded(photo))) {
        await db.cookPhotos.delete(photoId);
        return undefined;
      }
      const claimed: CookPhoto = { ...settled(photo, 'waiting'), status: 'reading' };
      await db.cookPhotos.put(claimed);
      return { photo: claimed, cook };
    });
  }

  /** Puts a photo we were reading back in the queue (if it's still there to put back). */
  function release(photoId: Id, retryAt?: number): Promise<void> {
    return inCooks(async () => {
      const photo = await db.cookPhotos.get(photoId);
      if (!photo || photo.status !== 'reading') return;
      const next = settled(photo, 'waiting');
      if (retryAt !== undefined) next.retryAt = new Date(retryAt).toISOString();
      await db.cookPhotos.put(next);
    });
  }

  function markFailed(photoId: Id, error: CookPhotoError): Promise<void> {
    return inCooks(async () => {
      const photo = await db.cookPhotos.get(photoId);
      if (!photo || photo.status !== 'reading') return;
      await db.cookPhotos.put({ ...settled(photo, 'waiting'), status: 'failed', error });
    });
  }

  /**
   * Gives an answer to the photo's cook as both are now. `apply` returns the photo's error, or
   * undefined for done after storing what it learnt on the cook.
   */
  function applyAnswer(photoId: Id, apply: (cook: CookDraft, photo: CookPhoto) => CookPhotoError | undefined): Promise<void> {
    return inCooks(async () => {
      const photo = await db.cookPhotos.get(photoId);
      if (!photo || photo.status !== 'reading') return;
      const cook = await db.cooks.get(photo.cookId);
      if (!cook || (await superseded(photo))) {
        await db.cookPhotos.delete(photoId);
        return;
      }
      const error = apply(cook, photo);
      if (error) {
        await db.cookPhotos.put({ ...settled(photo, 'waiting'), status: 'failed', error });
        return;
      }
      // updatedAt stays: an answer arriving isn't you visiting the cook.
      await db.cooks.put(cook);
      await db.cookPhotos.put(settled(photo, 'done'));
    });
  }

  function applyIngredients(photoId: Id, read: IngredientRead, refs: ReadonlyMap<string, Id>): Promise<void> {
    return applyAnswer(photoId, (cook) => {
      if (read.foods.length === 0) return 'noFood';
      const rows = rowsFromRead(read.foods, { photoId, refs, rows: cook.ingredients, makeId });
      cook.ingredients.push(...rows);
      askOilAgain(cook, rows);
      askWaterAgain(cook, rows);
      return undefined;
    });
  }

  function applyPot(photoId: Id, read: PotRead): Promise<void> {
    return applyAnswer(photoId, (cook, photo) => {
      if (!read.isCookedFood) return 'notCookedFood';
      const servings = servingsFromWeight(read.cookedGrams.likely, read.servingGrams);
      if (servings === undefined) return 'badResponse';
      cook.potEstimate = {
        ...read,
        cookedGrams: { ...read.cookedGrams },
        notInList: [...read.notInList],
        photoId,
        takenAt: photo.createdAt,
      };
      cook.servings = servings;
      delete cook.weightChoice;
      const dishName = read.dishName.trim().slice(0, MAX_ROW_NAME).trim();
      if (cook.nameFrom === 'default' && dishName) {
        cook.name = dishName;
        cook.nameFrom = 'ai';
      }
      return undefined;
    });
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /** Asks the reader about one photo; returns how to apply its answer. */
  async function ask({ photo, cook }: Job, signal: AbortSignal): Promise<() => Promise<void>> {
    const blob = await shrink(photo.blob);
    const dishName = givenName(cook);
    const named = dishName === undefined ? {} : { dishName };
    if (photo.kind === 'ingredient') {
      const { already, refs } = ingredientRequestRows(cook.ingredients);
      const read = await reader.readIngredients({ photo: blob, ...named, already }, { signal });
      return () => applyIngredients(photo.id, read, refs);
    }
    const ingredients = potRequestIngredients(effectiveIngredients(cook));
    const read = await reader.readPot({ photo: blob, ...named, ingredients, ...(cook.water ? { water: cook.water } : {}) }, { signal });
    return () => applyPot(photo.id, read);
  }

  async function failed(photoId: Id, error: EstimateUnavailableError, asked: boolean): Promise<void> {
    const reason: EstimateUnavailableReason = error.reason;
    switch (reason) {
      case 'offline':
      case 'notSignedIn':
      case 'notConfigured':
        pause = { reason };
        await release(photoId);
        return;
      case 'rateLimited': {
        const given = error.retryAfterSeconds;
        const seconds =
          given !== undefined && Number.isFinite(given) && given > 0 ? Math.min(given, RATE_LIMIT_MAX_SECONDS) : RATE_LIMIT_DEFAULT_SECONDS;
        rateLimitedUntil = clock() + Math.max(1, seconds) * 1000;
        await release(photoId, rateLimitedUntil);
        return;
      }
      case 'badResponse':
        await markFailed(photoId, reason);
        return;
      case 'timeout':
      case 'network':
      case 'http':
      case 'forbidden':
      case 'outdatedServer': {
        if (reason === 'http' && error.status !== undefined && REFUSED_REQUEST_STATUSES.has(error.status)) {
          await markFailed(photoId, reason);
          return;
        }
        // The connection went while we waited: that's being offline, not a failure.
        if ((reason === 'network' || reason === 'timeout') && !online()) {
          await release(photoId);
          return;
        }
        const count = (tries.get(photoId) ?? 0) + 1;
        tries.set(photoId, count);
        const report = asked || outage === 0 || count >= MAX_TRIES_IN_OUTAGE;
        outage += 1;
        if (reason === 'forbidden' || reason === 'outdatedServer') {
          pause = { reason };
        } else {
          const wait = UNREACHABLE_BACKOFF_MS[Math.min(outage, UNREACHABLE_BACKOFF_MS.length) - 1] ?? UNREACHABLE_BACKOFF_MS[0];
          pause = { reason: 'unreachable', until: clock() + wait };
        }
        if (report) {
          tries.delete(photoId);
          await markFailed(photoId, reason);
        } else {
          await release(photoId);
        }
      }
    }
  }

  /** The photo was read (or refused) but nothing could be written: see MAX_UNSTORED_READS. */
  async function notStored(photoId: Id): Promise<void> {
    const count = (unstored.get(photoId) ?? 0) + 1;
    unstored.set(photoId, count);
    holdMs = UNREACHABLE_BACKOFF_MS[Math.min(count, UNREACHABLE_BACKOFF_MS.length) - 1] ?? UNREACHABLE_BACKOFF_MS[0];
    if (count < MAX_UNSTORED_READS) {
      await release(photoId).catch(noop);
      return;
    }
    await markFailed(photoId, 'notSaved').catch(() => {
      stuck.add(photoId);
      return release(photoId).catch(noop);
    });
  }

  async function readOne(job: Job, signal: AbortSignal): Promise<void> {
    const { id } = job.photo;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    reading = { photoId: id, controller };
    setState({ readingPhotoId: id });
    const asked = askedAgain.delete(id);
    try {
      let apply: () => Promise<void>;
      try {
        apply = await untilAborted(ask(job, controller.signal), controller.signal);
      } catch (error) {
        if (controller.signal.aborted) {
          // Stopped, or the photo was removed: nothing to say about it.
          await release(id);
          if (asked) askedAgain.add(id);
          return;
        }
        try {
          if (error instanceof EstimateUnavailableError) await failed(id, error, asked);
          else await markFailed(id, 'badResponse');
        } catch (writeError) {
          await notStored(id);
          throw writeError;
        }
        return;
      }
      outage = 0;
      tries.delete(id);
      try {
        await apply();
      } catch (error) {
        // The database wouldn't take it: the photo waits for another go, but not for ever.
        await notStored(id);
        throw error;
      }
      unstored.delete(id);
    } finally {
      signal.removeEventListener('abort', cancel);
      reading = null;
      const next = { ...state };
      delete next.readingPhotoId;
      setState(next);
    }
  }

  async function drain(signal: AbortSignal): Promise<void> {
    if (locks || !tookBack) {
      await takeBackLeftOvers();
      tookBack = true;
    }
    for (;;) {
      if (signal.aborted) return;
      const block = await currentBlock();
      showBlock(block);
      if (block || holdUntil > clock()) return;
      const next = await oldestWaiting();
      if (!next) return;
      await untilAborted(prepared(next.id), signal);
      const job = await claim(next.id);
      if (!job) continue;
      if (signal.aborted) {
        await release(job.photo.id);
        return;
      }
      await readOne(job, signal);
    }
  }

  async function runOnce(): Promise<void> {
    const controller = new AbortController();
    run = controller;
    try {
      if (locks) await locks.request(COOK_LOCK_NAME, { signal: controller.signal }, () => drain(controller.signal));
      else await drain(controller.signal);
    } catch {
      // Stopped (the wait for the lock included), or the database failed: look again later.
      if (!controller.signal.aborted && !disposed) {
        holdUntil = clock() + holdMs;
        holdMs = UNREACHABLE_BACKOFF_MS[0];
        wakeAt(holdUntil);
      }
    } finally {
      if (run === controller) run = null;
    }
  }

  function schedule(): void {
    if (!started || disposed || stopDepth > 0) return;
    if (runPromise) {
      rerun = true;
      return;
    }
    runPromise = (async () => {
      try {
        do {
          rerun = false;
          await runOnce();
        } while (rerun && !disposed && stopDepth === 0);
      } finally {
        runPromise = null;
      }
    })();
  }

  function request(trigger: Trigger): void {
    if (!started || disposed || stopDepth > 0) return;
    if (LIFTS_PAUSE.has(trigger)) {
      pause = null;
      holdUntil = 0;
    }
    // Only you asking brings back a photo whose outcome can't be written.
    if (trigger === 'user') stuck.clear();
    // Say at once what has changed: the run may be busy reading, or waiting for the lock.
    void currentBlock().then(showBlock).catch(noop);
    schedule();
  }

  // -------------------------------------------------------------------------
  // Watching
  // -------------------------------------------------------------------------

  function listen(target: EventHost | undefined, type: string, listener: () => void): void {
    if (!target) return;
    target.addEventListener(type, listener);
    cleanups.push(() => target.removeEventListener(type, listener));
  }

  function watch<T>(query: () => Promise<T>, next: (value: T) => void): void {
    const subscription = liveQuery(query).subscribe({ next, error: noop });
    cleanups.push(() => subscription.unsubscribe());
  }

  function watchEverything(): void {
    let knownWaiting: string | undefined;
    watch(
      async () => {
        const [waiting, all] = await Promise.all([
          db.cookPhotos.where('status').equals('waiting').primaryKeys(),
          db.cookPhotos.toCollection().primaryKeys(),
        ]);
        return { waiting: waiting.join(' '), all };
      },
      ({ waiting, all }) => {
        // Removed while being read (its cook discarded or saved, or everything deleted).
        if (reading && !all.includes(reading.photoId)) reading.controller.abort();
        if (waiting !== knownWaiting) {
          knownWaiting = waiting;
          request('jobs');
        }
      },
    );
    watch(
      async () => (await db.profile.get('me'))?.aiEstimates ?? 'auto',
      () => request('jobs'),
    );

    listen(win, 'online', () => request('online'));
    listen(win, 'offline', () => request('jobs'));
    listen(doc, 'visibilitychange', () => {
      if (doc?.visibilityState === 'visible') request('visible');
    });

    if (deps.session) {
      const { key, watch: watchSession } = deps.session;
      let known = key();
      let deferred: unknown;
      cleanups.push(
        watchSession(() => {
          // This can run inside supabase-js's own auth event: reading waits until it's over.
          timers.clearTimeout(deferred);
          deferred = timers.setTimeout(() => {
            const next = key();
            const changed = next !== known;
            known = next;
            request(changed ? 'session' : 'jobs');
          }, 0);
        }),
      );
      cleanups.push(() => timers.clearTimeout(deferred));
    }
  }

  async function stop(): Promise<void> {
    stopDepth += 1;
    clearTimer();
    run?.abort();
    await runPromise;
  }

  function forget(): void {
    pause = null;
    rateLimitedUntil = 0;
    holdUntil = 0;
    outage = 0;
    tries.clear();
    askedAgain.clear();
    unstored.clear();
    stuck.clear();
  }

  return {
    start() {
      if (started || disposed) return;
      started = true;
      watchEverything();
      request('start');
    },

    kick(trigger = 'user') {
      request(trigger);
    },

    async retry(photoId) {
      askedAgain.add(photoId);
      unstored.delete(photoId);
      const waiting = await retryPhotoIn(db, photoId);
      if (waiting) request('user');
      else askedAgain.delete(photoId);
      return waiting;
    },

    stop,

    resume() {
      if (stopDepth === 0) return;
      stopDepth -= 1;
      if (stopDepth > 0 || disposed) return;
      forget();
      setState({});
      request('start');
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const cleanup of cleanups.splice(0)) cleanup();
      clearTimer();
      run?.abort();
      await runPromise;
    },

    async whenIdle() {
      while (runPromise) await runPromise;
    },

    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
