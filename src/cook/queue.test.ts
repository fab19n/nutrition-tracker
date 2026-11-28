// @vitest-environment node
import { clearAllTables, createDb, type KiraMakanDb } from '@/db/db';
import type { Profile } from '@/domain/types';
import type { CookReader, IngredientPhotoRequest, IngredientRead, PotPhotoRequest, PotRead, ReadFood } from '@/estimate/cookTypes';
import { EstimateUnavailableError, type EstimateUnavailableReason } from '@/estimate/errors';
import type { SyncLocks, SyncTimers } from '@/sync/engine';
import {
  addPhotoIn,
  addTypedRowsIn,
  createCookIn,
  discardCookIn,
  movePhotoIn,
  removePhotoIn,
  renameCookIn,
  setOilAnswerIn,
  setWaterAnswerIn,
} from './cooks';
import { beginPreparing } from './photos';
import { MAX_UNSTORED_READS, UNREACHABLE_BACKOFF_MS, createCookQueue, type CookQueue, type CookQueueDeps } from './queue';
import type { CookDraft, CookPhoto, CookPhotoKind } from './types';

const START = Date.parse('2026-10-16T11:00:00.000Z');

function food(name: string, patch: Partial<ReadFood> = {}): ReadFood {
  return {
    name,
    gramsSeen: 500,
    packGrams: null,
    gramsFrom: 'scale',
    count: null,
    per100g: { kcal: 200, proteinG: 18, carbsG: 0, fatG: 14 },
    per100From: 'estimate',
    group: 'meat',
    duplicateOf: null,
    confidence: 'high',
    ...patch,
  };
}

function potAnswer(patch: Partial<PotRead> = {}): PotRead {
  return {
    isCookedFood: true,
    dishName: 'Chicken curry',
    cookedGrams: { low: 1800, likely: 2000, high: 2200 },
    servingGrams: 250,
    basis: 'The pan and the ladle.',
    notInList: [],
    confidence: 'medium',
    ...patch,
  };
}

const unavailable = (reason: EstimateUnavailableReason, options: { status?: number; retryAfterSeconds?: number } = {}) =>
  new EstimateUnavailableError(reason, reason, options);

interface Call {
  kind: CookPhotoKind;
  /** The photo's own text, to say which photo was sent. */
  sent: string;
  request: IngredientPhotoRequest | PotPhotoRequest;
  signal: AbortSignal;
  answer: (value: unknown) => void;
  fail: (error: unknown) => void;
}

/** A reader that answers at once from `script` (by default a food named after the photo), or holds every call for the test. */
function fakeReader() {
  const calls: Call[] = [];
  const control = {
    hold: false,
    /** Whether a held call rejects when its signal aborts, as the real client does. */
    honourAbort: true,
    script: [] as ((call: Call) => unknown)[],
    otherwise: (call: Call): unknown => (call.kind === 'pot' ? potAnswer() : { foods: [food(call.sent)] }),
  };
  let inFlight = 0;
  let mostAtOnce = 0;
  async function read(kind: CookPhotoKind, request: IngredientPhotoRequest | PotPhotoRequest, signal: AbortSignal): Promise<unknown> {
    inFlight += 1;
    mostAtOnce = Math.max(mostAtOnce, inFlight);
    try {
      const sent = await request.photo.text();
      return await new Promise((resolve, reject) => {
        const call: Call = { kind, sent, request, signal, answer: resolve, fail: reject };
        calls.push(call);
        if (control.honourAbort) signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (control.hold) return;
        try {
          resolve((control.script.shift() ?? control.otherwise)(call));
        } catch (error) {
          reject(error);
        }
      });
    } finally {
      inFlight -= 1;
    }
  }
  const reader: CookReader = {
    readIngredients: (request, options) => read('ingredient', request, options!.signal!) as Promise<IngredientRead>,
    readPot: (request, options) => read('pot', request, options!.signal!) as Promise<PotRead>,
  };
  return { reader, calls, control, sent: () => calls.map((c) => c.sent), mostAtOnce: () => mostAtOnce };
}

function fakeTimers(now: () => number, advanceClock: (ms: number) => void) {
  let next = 0;
  const waiting = new Map<number, { at: number; run: () => void }>();
  const timers: SyncTimers = {
    setTimeout(run, ms) {
      next += 1;
      waiting.set(next, { at: now() + ms, run });
      return next;
    },
    clearTimeout(handle) {
      waiting.delete(handle as number);
    },
  };
  return {
    timers,
    /** How long until each timer waiting fires. */
    delays: () => [...waiting.values()].map((t) => t.at - now()),
    /** Moves the clock on and fires what's due. */
    advance(ms: number) {
      advanceClock(ms);
      for (const [id, timer] of [...waiting]) {
        if (timer.at > now()) continue;
        waiting.delete(id);
        timer.run();
      }
    },
  };
}

/** Web Locks as far as the queue uses them: one holder at a time, and a waiting request can be aborted. */
function fakeLocks(): SyncLocks {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request(_name, { signal }, work) {
      const turn = tail;
      const result = new Promise<void>((resolve, reject) => {
        let begun = false;
        signal?.addEventListener('abort', () => {
          if (!begun) reject(new DOMException('aborted', 'AbortError'));
        });
        void turn.then(async () => {
          if (signal?.aborted) return;
          begun = true;
          await work().then(resolve, reject);
        });
      });
      tail = Promise.allSettled([turn, result]);
      return result;
    },
  };
}

let db: KiraMakanDb;
let env: { now: number; online: boolean; configured: boolean; signedOut: boolean; session: string };
let clock: ReturnType<typeof fakeTimers>;
let fake: ReturnType<typeof fakeReader>;
let win: EventTarget;
let doc: EventTarget & { visibilityState: DocumentVisibilityState };
let sessionListeners: Set<() => void>;
const queues: CookQueue[] = [];

beforeEach(() => {
  db = createDb(`queue-${crypto.randomUUID()}`);
  env = { now: START, online: true, configured: true, signedOut: false, session: 'signedIn:u1' };
  clock = fakeTimers(
    () => env.now,
    (ms) => (env.now += ms),
  );
  fake = fakeReader();
  win = new EventTarget();
  doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  sessionListeners = new Set();
});

afterEach(async () => {
  await Promise.all(queues.splice(0).map((q) => q.dispose()));
  await db.delete();
});

function makeQueue(patch: Partial<CookQueueDeps> = {}): CookQueue {
  const queue = createCookQueue({
    db,
    reader: fake.reader,
    configured: () => env.configured,
    signedOut: () => env.signedOut,
    session: {
      key: () => env.session,
      watch: (listener) => {
        sessionListeners.add(listener);
        return () => sessionListeners.delete(listener);
      },
    },
    online: () => env.online,
    clock: () => env.now,
    timers: clock.timers,
    locks: null,
    win,
    doc,
    shrink: async (blob) => blob,
    ...patch,
  });
  queues.push(queue);
  return queue;
}

function started(patch: Partial<CookQueueDeps> = {}): CookQueue {
  const queue = makeQueue(patch);
  queue.start();
  return queue;
}

async function newCook(): Promise<CookDraft> {
  const cook = await createCookIn(db);
  // Something in it, so the next createCookIn makes another.
  await setWaterAnswerIn(db, cook.id, 'none');
  return cook;
}

async function snap(cookId: string, name: string, kind: CookPhotoKind = 'ingredient'): Promise<string> {
  const id = await addPhotoIn(db, cookId, new Blob([name], { type: 'image/jpeg' }), kind, {
    prepare: async (file) => ({ blob: file, thumb: file }),
  });
  return id!;
}

const photoOf = (id: string) => db.cookPhotos.get(id);
const cookOf = async (id: string) => (await db.cooks.get(id))!;
const rowNames = async (id: string) => (await cookOf(id)).ingredients.map((r) => r.name);

async function until(check: () => void | Promise<void>): Promise<void> {
  await vi.waitFor(check, { timeout: 3_000, interval: 5 });
}

async function statusIs(id: string, status: CookPhoto['status']): Promise<void> {
  await until(async () => expect((await photoOf(id))?.status).toBe(status));
}

/** Long enough for anything the queue was about to do. */
async function settle(queue: CookQueue): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (!fake.control.hold) await queue.whenIdle();
  }
}

async function blockedIs(queue: CookQueue, blocked: string | undefined): Promise<void> {
  await until(() => expect(queue.getState().blocked).toBe(blocked));
}

describe('an answer the phone won’t save', () => {
  const full = () => {
    throw new DOMException('The phone is full.', 'QuotaExceededError');
  };

  /** Lets `reads` happen, waiting out each hold, and returns the holds. */
  async function readAndWait(queue: CookQueue, reads: number): Promise<number[]> {
    const holds: number[] = [];
    for (let n = 1; n <= reads; n += 1) {
      await until(() => expect(fake.calls).toHaveLength(n));
      await until(() => expect(clock.delays().some((ms) => ms > 0)).toBe(true));
      await queue.whenIdle();
      const hold = Math.max(...clock.delays());
      holds.push(hold);
      clock.advance(hold);
    }
    return holds;
  }

  it('is sent again only a few times, further apart, then fails until you try again', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    db.cooks.hook('updating', full);
    const queue = started();
    expect(await readAndWait(queue, MAX_UNSTORED_READS - 1)).toEqual(UNREACHABLE_BACKOFF_MS.slice(0, MAX_UNSTORED_READS - 1));
    await statusIs(id, 'failed');
    expect((await photoOf(id))?.error).toBe('notSaved');
    for (let i = 0; i < 5; i += 1) {
      clock.advance(UNREACHABLE_BACKOFF_MS.at(-1)!);
      await settle(queue);
    }
    expect(fake.calls).toHaveLength(MAX_UNSTORED_READS);

    db.cooks.hook('updating').unsubscribe(full);
    await queue.retry(id);
    await statusIs(id, 'done');
    expect(await rowNames(cook.id)).toEqual(['a']);
  });

  it('is left alone until you ask when the failure can’t even be noted, and doesn’t hold up the rest', async () => {
    const cook = await newCook();
    const other = await newCook();
    const id = await snap(cook.id, 'a');
    const cantFail = (changes: object) => {
      if ((changes as Partial<CookPhoto>).status === 'failed') full();
    };
    const cantStore = (_changes: object, key: unknown) => {
      if (key === cook.id) full();
    };
    db.cookPhotos.hook('updating', cantFail);
    db.cooks.hook('updating', cantStore);
    const queue = started();
    await readAndWait(queue, MAX_UNSTORED_READS);
    await settle(queue);
    expect(fake.calls).toHaveLength(MAX_UNSTORED_READS);
    expect((await photoOf(id))?.status).toBe('waiting');

    const next = await snap(other.id, 'b');
    await statusIs(next, 'done');
    clock.advance(UNREACHABLE_BACKOFF_MS.at(-1)!);
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle(queue);
    expect(fake.sent().filter((sent) => sent === 'a')).toHaveLength(MAX_UNSTORED_READS);

    db.cookPhotos.hook('updating').unsubscribe(cantFail);
    db.cooks.hook('updating').unsubscribe(cantStore);
    queue.kick();
    await statusIs(id, 'done');
  });
});

describe('an oil photo after the oil answer', () => {
  it('asks about the oil again, so it isn’t counted twice', async () => {
    const cook = await newCook();
    await addTypedRowsIn(db, cook.id, '500 g ayam');
    await setOilAnswerIn(db, cook.id, 2);
    const id = await snap(cook.id, 'oil');
    fake.control.script.push(() => ({ foods: [food('Cooking oil', { group: 'oil', gramsSeen: 27 })] }));
    started();
    await statusIs(id, 'done');
    expect(await cookOf(cook.id)).not.toHaveProperty('oilTbsp');
  });
});

describe('reading', () => {
  it('reads one photo at a time, oldest first, both kinds', async () => {
    const a = await newCook();
    const b = await newCook();
    const ids = [await snap(a.id, 'first'), await snap(b.id, 'second'), await snap(a.id, 'third'), await snap(a.id, 'pot', 'pot')];
    started();
    for (const id of ids) await statusIs(id, 'done');
    expect(fake.sent()).toEqual(['first', 'second', 'third', 'pot']);
    expect(fake.mostAtOnce()).toBe(1);
    expect(await rowNames(a.id)).toEqual(['first', 'third']);
    expect(await rowNames(b.id)).toEqual(['second']);
  });

  it('notices photos added while it runs', async () => {
    const cook = await newCook();
    const queue = started();
    await settle(queue);
    const id = await snap(cook.id, 'later');
    await statusIs(id, 'done');
    expect(await rowNames(cook.id)).toEqual(['later']);
  });

  it('marks a photo "reading" while it is, and says which', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    const second = await snap(cook.id, 'b');
    fake.control.hold = true;
    const queue = makeQueue();
    const seen: (string | undefined)[] = [];
    queue.subscribe(() => seen.push(queue.getState().readingPhotoId));
    queue.start();
    await until(() => expect(fake.calls).toHaveLength(1));
    expect((await photoOf(id))?.status).toBe('reading');
    expect((await photoOf(second))?.status).toBe('waiting');
    expect(queue.getState()).toEqual({ readingPhotoId: id });
    expect(queue.getState()).toBe(queue.getState());
    fake.control.hold = false;
    fake.calls[0]!.answer({ foods: [food('a')] });
    await statusIs(second, 'done');
    await until(() => expect(queue.getState()).toEqual({}));
    expect(seen).toContain(second);
  });

  it('sends the rows already there, and the name only once it has one', async () => {
    const cook = await newCook();
    await snap(cook.id, 'one');
    await snap(cook.id, 'two');
    fake.control.script.push(
      () => ({ foods: [food('Ayam')] }),
      () => ({ foods: [food('Ayam lagi', { duplicateOf: 'r1' }), food('Santan', { duplicateOf: 'r7' })] }),
    );
    const queue = started();
    await until(async () => expect(await rowNames(cook.id)).toHaveLength(3));
    expect(fake.calls[0]!.request).not.toHaveProperty('dishName');
    expect((fake.calls[0]!.request as IngredientPhotoRequest).already).toEqual([]);
    expect((fake.calls[1]!.request as IngredientPhotoRequest).already).toEqual([{ ref: 'r1', name: 'Ayam', grams: 500 }]);
    const [first, second, third] = (await cookOf(cook.id)).ingredients;
    expect(second?.duplicateOf).toBe(first?.id);
    expect(third).not.toHaveProperty('duplicateOf');

    await renameCookIn(db, cook.id, 'Kari');
    await snap(cook.id, 'three');
    await until(() => expect(fake.calls).toHaveLength(3));
    expect(fake.calls[2]!.request.dishName).toBe('Kari');
    await settle(queue);
  });

  it('sends the pot request what went in, the oil and the water answer included', async () => {
    const cook = await newCook();
    await addTypedRowsIn(db, cook.id, '500 g ayam, 3 kentang');
    await setOilAnswerIn(db, cook.id, 2);
    await setWaterAnswerIn(db, cook.id, 'cups');
    const id = await snap(cook.id, 'pot', 'pot');
    started();
    await statusIs(id, 'done');
    const request = fake.calls[0]!.request as PotPhotoRequest;
    expect(request).toMatchObject({
      water: 'cups',
      ingredients: [{ name: 'Ayam', grams: 500 }, { name: 'Kentang', amount: '3 biji' }, { name: 'Cooking oil', grams: 27 }],
    });
    expect(request).not.toHaveProperty('dishName');
  });

  it('doesn’t count a result as a visit', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    const before = (await cookOf(cook.id)).updatedAt;
    started();
    await statusIs(id, 'done');
    expect((await cookOf(cook.id)).updatedAt).toBe(before);
  });

  it('waits for a photo that is still being shrunk', async () => {
    const cook = await newCook();
    const finish = beginPreparing('slow');
    await db.cookPhotos.add({ id: 'slow', cookId: cook.id, kind: 'ingredient', blob: new Blob(['raw']), thumb: new Blob(['raw']), status: 'waiting', createdAt: '2026-10-16T11:00:01.000Z' });
    started();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fake.calls).toHaveLength(0);
    expect((await photoOf('slow'))?.status).toBe('waiting');
    await db.cookPhotos.update('slow', { blob: new Blob(['shrunk']) });
    finish();
    await statusIs('slow', 'done');
    expect(fake.sent()).toEqual(['shrunk']);
  });

  it('shrinks what it sends', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'huge');
    started({ shrink: async () => new Blob(['shrunk']) });
    await statusIs(id, 'done');
    expect(fake.sent()).toEqual(['shrunk']);
  });

  it('drops a photo whose cook is missing', async () => {
    await db.cookPhotos.add({ id: 'orphan', cookId: 'gone', kind: 'ingredient', blob: new Blob(['x']), thumb: new Blob(['x']), status: 'waiting', createdAt: '2026-10-16T11:00:00.000Z' });
    const queue = started();
    await until(async () => expect(await db.cookPhotos.count()).toBe(0));
    await settle(queue);
    expect(fake.calls).toHaveLength(0);
  });

  it('does nothing until started', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    const queue = makeQueue();
    queue.kick();
    await settle(queue);
    expect(fake.calls).toHaveLength(0);
    expect((await photoOf(id))?.status).toBe('waiting');
    queue.start();
    queue.start();
    await statusIs(id, 'done');
    expect(fake.calls).toHaveLength(1);
  });
});

describe('a photo left "reading"', () => {
  it('waits again at the next start, and is read', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    await db.cookPhotos.update(id, { status: 'reading' });
    started();
    await statusIs(id, 'done');
  });

  it('waits again even when nothing can be read', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    await db.cookPhotos.update(id, { status: 'reading' });
    env.online = false;
    started();
    await statusIs(id, 'waiting');
  });

  it('isn’t taken back or read twice by a second tab', async () => {
    const locks = fakeLocks();
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    const second = await snap(cook.id, 'b');
    fake.control.hold = true;
    started({ locks });
    await until(() => expect(fake.calls).toHaveLength(1));
    const other = started({ locks });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await photoOf(id))?.status).toBe('reading');
    expect(fake.calls).toHaveLength(1);
    fake.control.hold = false;
    fake.calls[0]!.answer({ foods: [food('a')] });
    await statusIs(second, 'done');
    await settle(other);
    expect(fake.sent()).toEqual(['a', 'b']);
    expect(await rowNames(cook.id)).toEqual(['a', 'b']);
  });

  it('can be stopped while waiting for the other tab', async () => {
    const locks = fakeLocks();
    const cook = await newCook();
    await snap(cook.id, 'a');
    fake.control.hold = true;
    const first = started({ locks });
    await until(() => expect(fake.calls).toHaveLength(1));
    const other = started({ locks });
    await other.stop();
    expect(fake.calls).toHaveLength(1);
    await first.stop();
  });
});

describe('when the AI can’t be asked', () => {
  async function waitingPhoto(): Promise<string> {
    return snap((await newCook()).id, 'a');
  }

  async function expectUntouched(id: string): Promise<void> {
    expect(fake.calls).toHaveLength(0);
    expect(await photoOf(id)).toMatchObject({ status: 'waiting' });
    expect(await photoOf(id)).not.toHaveProperty('error');
  }

  it('leaves photos waiting offline, and reads them when the connection returns', async () => {
    env.online = false;
    const id = await waitingPhoto();
    const queue = started();
    await blockedIs(queue, 'offline');
    await settle(queue);
    await expectUntouched(id);
    env.online = true;
    win.dispatchEvent(new Event('online'));
    await statusIs(id, 'done');
    await blockedIs(queue, undefined);
  });

  it('says why even with nothing waiting', async () => {
    const queue = started();
    await settle(queue);
    expect(queue.getState()).toEqual({});
    env.online = false;
    win.dispatchEvent(new Event('offline'));
    await blockedIs(queue, 'offline');
  });

  it('asks nothing while AI estimates are off, and starts when they’re back on', async () => {
    await db.profile.put({ id: 'me', aiEstimates: 'off' } as Profile);
    const id = await waitingPhoto();
    const queue = started();
    await blockedIs(queue, 'aiOff');
    queue.kick();
    await settle(queue);
    await expectUntouched(id);
    await db.profile.update('me', { aiEstimates: 'auto' });
    await statusIs(id, 'done');
    await blockedIs(queue, undefined);
  });

  it.each(['auto', 'always', undefined] as const)('reads with the setting "%s"', async (aiEstimates) => {
    await db.profile.put({ id: 'me', aiEstimates } as Profile);
    const id = await waitingPhoto();
    started();
    await statusIs(id, 'done');
  });

  it('sends in demo mode too, as meal estimates do', async () => {
    await db.profile.put({ id: 'me', demoMode: true } as Profile);
    const id = await waitingPhoto();
    started();
    await statusIs(id, 'done');
  });

  it('waits when there’s no endpoint', async () => {
    env.configured = false;
    const id = await waitingPhoto();
    const queue = started();
    await blockedIs(queue, 'notConfigured');
    await settle(queue);
    await expectUntouched(id);
  });

  it('waits while signed out, and reads after the sign-in', async () => {
    env.signedOut = true;
    env.session = 'signedOut:';
    const id = await waitingPhoto();
    const queue = started();
    await blockedIs(queue, 'notSignedIn');
    await settle(queue);
    await expectUntouched(id);
    env.signedOut = false;
    env.session = 'signedIn:u1';
    for (const listener of sessionListeners) listener();
    // Not from inside the auth event itself.
    expect(fake.calls).toHaveLength(0);
    clock.advance(0);
    await statusIs(id, 'done');
  });

  it('reads when you come back to the app', async () => {
    env.online = false;
    const id = await waitingPhoto();
    const queue = started();
    await blockedIs(queue, 'offline');
    // Let the first notifications from the database pass: they'd look again on their own.
    await settle(queue);
    env.online = true;
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle(queue);
    expect(fake.calls).toHaveLength(0);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await statusIs(id, 'done');
  });

  it.each(['offline', 'notSignedIn', 'notConfigured'] as const)('waits, without failing, when the reader says %s', async (reason) => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    const next = await snap(cook.id, 'b');
    fake.control.script.push(() => {
      throw unavailable(reason);
    });
    const queue = started();
    await blockedIs(queue, reason);
    await settle(queue);
    expect(await photoOf(id)).toMatchObject({ status: 'waiting' });
    expect(await photoOf(id)).not.toHaveProperty('error');
    expect(fake.calls).toHaveLength(1);
    // Only looking again lifts nothing.
    queue.kick('jobs');
    await settle(queue);
    expect(fake.calls).toHaveLength(1);
    queue.kick();
    await statusIs(next, 'done');
    expect(fake.sent()).toEqual(['a', 'a', 'b']);
  });

  it('lifts a server’s "sign in" only when who is signed in changes, not on every auth event', async () => {
    const id = await waitingPhoto();
    fake.control.script.push(() => {
      throw unavailable('notSignedIn', { status: 401 });
    });
    const queue = started();
    await blockedIs(queue, 'notSignedIn');
    for (const listener of sessionListeners) listener();
    clock.advance(0);
    await settle(queue);
    expect(fake.calls).toHaveLength(1);
    env.session = 'signedIn:u2';
    for (const listener of sessionListeners) listener();
    clock.advance(0);
    await statusIs(id, 'done');
  });
});

describe('a rate limit', () => {
  async function limited(retryAfterSeconds?: number) {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    const next = await snap(cook.id, 'b');
    fake.control.script.push(() => {
      throw unavailable('rateLimited', { status: 429, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) });
    });
    const queue = started();
    await blockedIs(queue, 'rateLimited');
    await settle(queue);
    return { id, next, queue };
  }

  it('waits out the Retry-After, then carries on by itself', async () => {
    const { id, next, queue } = await limited(90);
    expect(await photoOf(id)).toMatchObject({ status: 'waiting', retryAt: new Date(START + 90_000).toISOString() });
    expect(queue.getState()).toEqual({ blocked: 'rateLimited', retryAt: START + 90_000 });
    expect(clock.delays()).toEqual([90_000]);
    // Nothing but time ends it.
    queue.kick();
    win.dispatchEvent(new Event('online'));
    doc.dispatchEvent(new Event('visibilitychange'));
    await settle(queue);
    clock.advance(89_000);
    await settle(queue);
    expect(fake.calls).toHaveLength(1);
    clock.advance(1_000);
    await statusIs(next, 'done');
    expect(fake.sent()).toEqual(['a', 'a', 'b']);
    expect(await photoOf(id)).not.toHaveProperty('retryAt');
    expect(queue.getState()).toEqual({});
  });

  it('waits a minute when the server doesn’t say', async () => {
    await limited();
    expect(clock.delays()).toEqual([60_000]);
  });

  it('still waits after a restart', async () => {
    const { id, queue } = await limited(600);
    await queue.dispose();
    env.now += 100_000;
    const again = started();
    await blockedIs(again, 'rateLimited');
    await settle(again);
    expect(again.getState().retryAt).toBe(START + 600_000);
    expect(fake.calls).toHaveLength(1);
    clock.advance(500_000);
    await statusIs(id, 'done');
  });

  it('holds even once its photo is removed', async () => {
    const { id, next, queue } = await limited(60);
    await removePhotoIn(db, id);
    await settle(queue);
    expect(fake.calls).toHaveLength(1);
    expect((await photoOf(next))?.status).toBe('waiting');
  });

  it('doesn’t believe a stored time further off than any limit', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    await db.cookPhotos.update(id, { retryAt: new Date(START + 30 * 86_400_000).toISOString() });
    started();
    await statusIs(id, 'done');
  });
});

describe('failures', () => {
  const failWith = (error: unknown) => () => {
    throw error;
  };

  async function three() {
    const cook = await newCook();
    return [await snap(cook.id, 'a'), await snap(cook.id, 'b'), await snap(cook.id, 'c')] as const;
  }

  const statuses = async (ids: readonly string[]) => Promise.all(ids.map(async (id) => (await photoOf(id))?.status));

  it.each<[string, unknown, string]>([
    ['an unreadable answer', unavailable('badResponse'), 'badResponse'],
    ['a refused photo (413)', unavailable('http', { status: 413 }), 'http'],
    ['a refused request (400)', unavailable('http', { status: 400 }), 'http'],
    ['a surprise', new TypeError('boom'), 'badResponse'],
  ])('fails only that photo on %s, and reads the next', async (_what, error, stored) => {
    const ids = await three();
    fake.control.script.push(failWith(error));
    const queue = started();
    await statusIs(ids[2], 'done');
    expect(await photoOf(ids[0])).toMatchObject({ status: 'failed', error: stored });
    expect(await statuses(ids)).toEqual(['failed', 'done', 'done']);
    expect(queue.getState().blocked).toBeUndefined();
  });

  it.each<[string, EstimateUnavailableReason, number | undefined]>([
    ['a timeout', 'timeout', undefined],
    ['no network', 'network', undefined],
    ['a server error', 'http', 503],
  ])('doesn’t let one outage fail every photo (%s)', async (_what, reason, status) => {
    const ids = await three();
    fake.control.otherwise = failWith(unavailable(reason, status === undefined ? {} : { status }));
    const queue = started();
    await blockedIs(queue, 'unreachable');
    await settle(queue);
    expect(await photoOf(ids[0])).toMatchObject({ status: 'failed', error: reason });
    expect(await statuses(ids)).toEqual(['failed', 'waiting', 'waiting']);
    expect(fake.calls).toHaveLength(1);
    expect(clock.delays()).toEqual([30_000]);

    clock.advance(30_000);
    await until(() => expect(clock.delays()).toEqual([120_000]));
    await settle(queue);
    expect(await statuses(ids)).toEqual(['failed', 'waiting', 'waiting']);

    fake.control.otherwise = (call) => ({ foods: [food(call.sent)] });
    clock.advance(120_000);
    await statusIs(ids[2], 'done');
    expect(await statuses(ids)).toEqual(['failed', 'done', 'done']);

    // A success ends the outage: the next error is a first one again.
    fake.control.script.push(failWith(unavailable(reason)));
    const later = await snap((await db.cooks.toArray())[0]!.id, 'd');
    await statusIs(later, 'failed');
    await until(() => expect(clock.delays()).toEqual([30_000]));
  });

  it('backs off up to ten minutes, and in the end fails a photo that never gets through', async () => {
    const ids = await three();
    fake.control.otherwise = failWith(unavailable('timeout'));
    const queue = started();
    await blockedIs(queue, 'unreachable');
    await settle(queue);
    const waits: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const [wait] = clock.delays();
      waits.push(wait!);
      const calls = fake.calls.length;
      clock.advance(wait!);
      await until(() => expect(fake.calls.length).toBe(calls + 1));
      await settle(queue);
    }
    expect(waits).toEqual([30_000, 120_000, 300_000, 600_000, 600_000]);
    // 'b' failed on its third try; 'c' has had two.
    expect(fake.sent()).toEqual(['a', 'b', 'b', 'b', 'c', 'c']);
    expect(await statuses(ids)).toEqual(['failed', 'failed', 'waiting']);
  });

  it.each(['forbidden', 'outdatedServer'] as const)('stops for %s, which waiting won’t fix', async (reason) => {
    const ids = await three();
    fake.control.otherwise = failWith(unavailable(reason));
    const queue = started();
    await blockedIs(queue, reason);
    await settle(queue);
    expect(await statuses(ids)).toEqual(['failed', 'waiting', 'waiting']);
    expect(await photoOf(ids[0])).toMatchObject({ error: reason });
    expect(clock.delays()).toEqual([]);

    doc.dispatchEvent(new Event('visibilitychange'));
    await until(() => expect(fake.calls).toHaveLength(2));
    await settle(queue);
    expect(await statuses(ids)).toEqual(['failed', 'waiting', 'waiting']);

    fake.control.otherwise = (call) => ({ foods: [food(call.sent)] });
    queue.kick();
    await statusIs(ids[2], 'done');
    expect(queue.getState().blocked).toBeUndefined();
  });

  it('answers a Try again even in the middle of an outage', async () => {
    const ids = await three();
    fake.control.otherwise = failWith(unavailable('network'));
    const queue = started();
    await blockedIs(queue, 'unreachable');
    await settle(queue);
    expect(await queue.retry(ids[0])).toBe(true);
    await until(() => expect(fake.calls).toHaveLength(2));
    await settle(queue);
    expect(fake.sent()).toEqual(['a', 'a']);
    expect(await statuses(ids)).toEqual(['failed', 'waiting', 'waiting']);
    expect(await queue.retry(ids[1])).toBe(false);

    fake.control.otherwise = (call) => ({ foods: [food(call.sent)] });
    await queue.retry(ids[0]);
    for (const id of ids) await statusIs(id, 'done');
  });

  it('calls losing the connection mid-read "offline", not a failure', async () => {
    const ids = await three();
    fake.control.script.push(() => {
      env.online = false;
      throw unavailable('network');
    });
    const queue = started();
    await blockedIs(queue, 'offline');
    await settle(queue);
    expect(await statuses(ids)).toEqual(['waiting', 'waiting', 'waiting']);
    env.online = true;
    win.dispatchEvent(new Event('online'));
    await statusIs(ids[2], 'done');
  });

  it('fails a photo with no food in it', async () => {
    const ids = await three();
    fake.control.script.push(() => ({ foods: [] }));
    started();
    await statusIs(ids[2], 'done');
    expect(await photoOf(ids[0])).toMatchObject({ status: 'failed', error: 'noFood' });
  });

  it('puts a photo back when the database won’t take its answer', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    let broken = true;
    const queue = started({
      makeId: () => {
        if (broken) throw new Error('disk full');
        return crypto.randomUUID();
      },
    });
    await until(() => expect(clock.delays()).toEqual([30_000]));
    await settle(queue);
    expect(await photoOf(id)).toMatchObject({ status: 'waiting' });
    expect(fake.calls).toHaveLength(1);
    broken = false;
    clock.advance(30_000);
    await statusIs(id, 'done');
  });
});

describe('the pot photo', () => {
  async function potPhoto(patch: Partial<PotRead> = {}) {
    const cook = await newCook();
    await addTypedRowsIn(db, cook.id, '900 g ayam');
    fake.control.script.push(() => potAnswer(patch));
    const id = await snap(cook.id, 'pot', 'pot');
    return { cook, id };
  }

  it('keeps the reading, sets the servings and names a dish that had no name', async () => {
    const { cook, id } = await potPhoto({ notInList: ['potatoes'] });
    const takenAt = (await photoOf(id))!.createdAt;
    started();
    await statusIs(id, 'done');
    expect(await cookOf(cook.id)).toMatchObject({
      name: 'Chicken curry',
      nameFrom: 'ai',
      servings: 8,
      potEstimate: { ...potAnswer({ notInList: ['potatoes'] }), photoId: id, takenAt },
    });
  });

  it('never replaces your name', async () => {
    const { cook, id } = await potPhoto();
    await renameCookIn(db, cook.id, 'Mum’s curry');
    started();
    await statusIs(id, 'done');
    expect(await cookOf(cook.id)).toMatchObject({ name: 'Mum’s curry', nameFrom: 'user', servings: 8 });
  });

  it('keeps the default name when the answer has none', async () => {
    const { cook, id } = await potPhoto({ dishName: '  ' });
    started();
    await statusIs(id, 'done');
    expect(await cookOf(cook.id)).toMatchObject({ nameFrom: 'default' });
  });

  it('asks for another photo when this one isn’t cooked food', async () => {
    const { cook, id } = await potPhoto({ isCookedFood: false });
    started();
    await statusIs(id, 'failed');
    expect(await photoOf(id)).toMatchObject({ error: 'notCookedFood' });
    const after = await cookOf(cook.id);
    expect(after).not.toHaveProperty('potEstimate');
    expect(after).not.toHaveProperty('servings');
    expect(after.nameFrom).toBe('default');
  });

  it.each<Partial<PotRead>>([{ servingGrams: 0 }, { cookedGrams: { low: 0, likely: 0, high: 0 } }, { servingGrams: Number.NaN }])(
    'makes no servings up from %j',
    async (patch) => {
      const { cook, id } = await potPhoto(patch);
      started();
      await statusIs(id, 'failed');
      expect(await photoOf(id)).toMatchObject({ error: 'badResponse' });
      expect(await cookOf(cook.id)).not.toHaveProperty('potEstimate');
    },
  );

  it.each([true, false])('is replaced by a newer one, whose answer a late old one can’t overwrite (reader stops: %s)', async (honourAbort) => {
    const cook = await newCook();
    const first = await snap(cook.id, 'old', 'pot');
    fake.control.hold = true;
    fake.control.honourAbort = honourAbort;
    const queue = started();
    await until(() => expect(fake.calls).toHaveLength(1));
    fake.control.hold = false;
    const second = await snap(cook.id, 'new', 'pot');
    await until(() => expect(fake.calls[0]!.signal.aborted).toBe(true));
    await statusIs(second, 'done');
    fake.calls[0]!.answer(potAnswer({ dishName: 'Old', servingGrams: 2000 }));
    await settle(queue);
    expect(await cookOf(cook.id)).toMatchObject({ name: 'Chicken curry', servings: 8, potEstimate: { photoId: second } });
    expect(await photoOf(first)).toBeUndefined();
  });

  it('drops an older pot photo should two ever be waiting', async () => {
    const cook = await newCook();
    const blob = new Blob(['x']);
    const base = { cookId: cook.id, kind: 'pot', blob, thumb: blob, status: 'waiting' } as const;
    await db.cookPhotos.bulkAdd([
      { ...base, id: 'older', createdAt: '2026-10-16T11:00:00.000Z' },
      { ...base, id: 'newer', createdAt: '2026-10-16T11:00:05.000Z' },
    ]);
    started();
    await statusIs('newer', 'done');
    expect(await photoOf('older')).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });
});

describe('answers go where the photo is now', () => {
  async function inFlight() {
    const a = await newCook();
    const b = await newCook();
    await addTypedRowsIn(db, a.id, '500 g ayam');
    const id = await snap(a.id, 'photo');
    fake.control.hold = true;
    const queue = started();
    await until(() => expect(fake.calls).toHaveLength(1));
    fake.control.hold = false;
    return { a, b, id, queue, call: fake.calls[0]! };
  }

  it('follows a photo moved while it was being read', async () => {
    const { a, b, id, call } = await inFlight();
    expect(await movePhotoIn(db, id, b.id)).toBe(true);
    // The reference was to a row of the first cook.
    call.answer({ foods: [food('Santan', { duplicateOf: 'r1' })] });
    await statusIs(id, 'done');
    expect(await rowNames(a.id)).toEqual(['Ayam']);
    expect(await rowNames(b.id)).toEqual(['Santan']);
    expect((await cookOf(b.id)).ingredients[0]).not.toHaveProperty('duplicateOf');
    expect((await photoOf(id))?.cookId).toBe(b.id);
  });

  it('keeps both an edit made meanwhile and the answer', async () => {
    const { a, id, call } = await inFlight();
    await addTypedRowsIn(db, a.id, '3 kentang');
    await renameCookIn(db, a.id, 'Kari');
    await setOilAnswerIn(db, a.id, 4);
    call.answer({ foods: [food('Santan')] });
    await statusIs(id, 'done');
    expect(await rowNames(a.id)).toEqual(['Ayam', 'Kentang', 'Santan']);
    expect(await cookOf(a.id)).toMatchObject({ name: 'Kari', oilTbsp: 4 });
  });

  it('drops the answer for a removed photo, cancels it and reads on', async () => {
    const { a, b, id, queue, call } = await inFlight();
    const next = await snap(b.id, 'next');
    await removePhotoIn(db, id);
    await until(() => expect(call.signal.aborted).toBe(true));
    await statusIs(next, 'done');
    await settle(queue);
    expect(await rowNames(a.id)).toEqual(['Ayam']);
    expect(await photoOf(id)).toBeUndefined();
    expect(queue.getState()).toEqual({});
  });

  it('drops the answer for a discarded cook, even one that arrives anyway', async () => {
    fake.control.honourAbort = false;
    const { a, queue, call } = await inFlight();
    await discardCookIn(db, a.id);
    call.answer({ foods: [food('Santan')] });
    await settle(queue);
    expect(await db.cooks.get(a.id)).toBeUndefined();
    expect(await db.cookPhotos.count()).toBe(0);
  });

  it('never gives one cook another’s result', async () => {
    const a = await newCook();
    const b = await newCook();
    const ids = [await snap(a.id, 'a1'), await snap(b.id, 'b1'), await snap(a.id, 'a2'), await snap(b.id, 'b2')];
    started();
    for (const id of ids) await statusIs(id, 'done');
    expect(await rowNames(a.id)).toEqual(['a1', 'a2']);
    expect(await rowNames(b.id)).toEqual(['b1', 'b2']);
  });
});

describe('stop and resume', () => {
  it('cancels the reading, waits, and reads nothing until resumed', async () => {
    const cook = await newCook();
    const id = await snap(cook.id, 'a');
    fake.control.hold = true;
    fake.control.honourAbort = false;
    const queue = started();
    await until(() => expect(fake.calls).toHaveLength(1));
    await queue.stop();
    expect(fake.calls[0]!.signal.aborted).toBe(true);
    expect((await photoOf(id))?.status).toBe('waiting');
    fake.control.hold = false;
    queue.kick();
    await settle(queue);
    expect(fake.calls).toHaveLength(1);
    queue.resume();
    await statusIs(id, 'done');
    queue.resume();
  });

  it('survives everything being deleted, and forgets its pauses', async () => {
    const cook = await newCook();
    await snap(cook.id, 'a');
    fake.control.script.push(() => {
      throw unavailable('rateLimited', { retryAfterSeconds: 3000 });
    });
    const queue = started();
    await blockedIs(queue, 'rateLimited');
    await queue.stop();
    await clearAllTables(db);
    queue.resume();
    await settle(queue);
    expect(queue.getState()).toEqual({});
    expect(clock.delays()).toEqual([]);
    const id = await snap((await newCook()).id, 'fresh');
    await statusIs(id, 'done');
  });

  it('copes with everything deleted under a reading without being told', async () => {
    const cook = await newCook();
    await snap(cook.id, 'a');
    fake.control.hold = true;
    const queue = started();
    await until(() => expect(fake.calls).toHaveLength(1));
    await clearAllTables(db);
    await until(() => expect(fake.calls[0]!.signal.aborted).toBe(true));
    await settle(queue);
    expect(await db.cooks.count()).toBe(0);
    expect(await db.cookPhotos.count()).toBe(0);
  });

  it('stops watching once disposed', async () => {
    const queue = started();
    await settle(queue);
    await queue.dispose();
    const id = await snap((await newCook()).id, 'a');
    win.dispatchEvent(new Event('online'));
    queue.kick();
    await settle(queue);
    expect(sessionListeners.size).toBe(0);
    expect((await photoOf(id))?.status).toBe('waiting');
  });
});
