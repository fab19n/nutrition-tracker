// @vitest-environment node
import { createActions } from '@/db/actions';
import { clearAllTables, createDb, type KiraMakanDb } from '@/db/db';
import type { MealItem, MealLog, Profile } from '@/domain/types';
import type { ReviewDraft } from '@/state/ui';
import { MAX_ATTEMPTS, MAX_DROPS, RATE_LIMIT_WAIT_MS, RETRY_MS, createPendingQueue, type PendingQueue } from './pendingQueue';
import type { AiSkipReason, EstimateRequest, EstimateResult } from './types';

function item(name: string, patch: Partial<MealItem> = {}): MealItem {
  return { id: `${name}-${crypto.randomUUID()}`, name, unitMacros: { kcal: 400, proteinG: 30, carbsG: 40, fatG: 12 }, quantity: 1, uncertainty: 0.2, source: 'aiGuess', ...patch };
}
const ai = (...items: MealItem[]): EstimateResult => ({ items, questions: [], unmatched: [], method: 'ai' });
const skipped = (aiSkipped: AiSkipReason): EstimateResult => ({ items: [], questions: [], unmatched: [], method: 'local', aiSkipped });

let db: KiraMakanDb;
let queue: PendingQueue;
let online: boolean;
let time: number;
let timers: { callback: () => void; at: number }[];
let asked: EstimateRequest[];
let answer: (req: EstimateRequest) => Promise<EstimateResult>;
let win: EventTarget;
const estimated: MealLog[] = [];

beforeEach(async () => {
  vi.stubEnv('VITE_ESTIMATE_URL', 'https://estimate.test');
  db = createDb(`pending-${crypto.randomUUID()}`);
  await db.profile.put({ id: 'me', timeZone: 'Asia/Kuala_Lumpur', rolloverHour: 4 } as Profile);
  await db.photos.put({ id: 'photo1', blob: new Blob(['full']), thumb: new Blob(['t']), createdAt: '2026-10-16T11:00:00.000Z' });
  online = false;
  // A little ahead of the saves below, which stamp their jobs with the real clock.
  time = Date.now() + 5_000;
  timers = [];
  asked = [];
  estimated.length = 0;
  answer = async () => ai(item('Nasi kandar'), item('Ayam goreng'));
  win = new EventTarget();
  queue = createPendingQueue({
    db,
    estimate: (req) => {
      asked.push(req);
      return answer(req);
    },
    online: () => online,
    clock: () => time,
    timers: { setTimeout: (callback, ms) => timers.push({ callback, at: time + ms }), clearTimeout: () => undefined },
    locks: null,
    win: win as unknown as Window,
    doc: undefined,
    onEstimated: (meal) => estimated.push(meal),
  });
});
afterEach(async () => {
  await queue.dispose();
  vi.unstubAllEnvs();
  await db.delete();
});

function draft(items: MealItem[], patch: Partial<ReviewDraft['meta']> = {}, labelPhoto?: Blob): ReviewDraft {
  return { flow: 'photo', title: '', items, meta: { method: 'photo', photoId: 'photo1', ...patch }, ...(labelPhoto ? { labelPhoto } : {}) };
}
const placeholder = (patch: Partial<MealItem> = {}) => item('Meal from photo', { pendingEstimate: true, ...patch });
const save = async (d: ReviewDraft) => createActions(db).saveMeal(d);

/** Fires the event a browser would and waits for the run it starts. */
async function goOnline(): Promise<void> {
  online = true;
  win.dispatchEvent(new Event('online'));
  await queue.whenIdle();
}
/** Starts the queue; the event makes its first run start now, not when the live query gets round to it. */
async function startIdle(): Promise<void> {
  queue.start();
  win.dispatchEvent(new Event('online'));
  await queue.whenIdle();
}

describe('meals logged without their estimate', () => {
  it('estimates a photo saved offline once the connection returns', async () => {
    const { meal } = await save(draft([placeholder()], { finished: 'half' }));
    await startIdle();
    expect(asked).toEqual([]);

    await goOnline();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.photo).toBeDefined();
    const stored = await db.meals.get(meal.id);
    expect(stored?.items.map((i) => [i.name, i.pendingEstimate])).toEqual([['Nasi kandar', undefined], ['Ayam goreng', undefined]]);
    expect(stored).toMatchObject({ name: 'Nasi kandar + ayam goreng', finished: 'half', eatenAt: meal.eatenAt, photoId: 'photo1' });
    expect(await db.mealEstimates.count()).toBe(0);
    expect(estimated.map((m) => m.id)).toEqual([meal.id]);
  });

  it('keeps a name you typed', async () => {
    const { meal } = await save(draft([placeholder()], { name: 'Lunch with Ali' }));
    online = true;
    await startIdle();
    expect((await db.meals.get(meal.id))).toMatchObject({ name: 'Lunch with Ali', items: [{ name: 'Nasi kandar' }, { name: 'Ayam goreng' }] });
  });

  it('sends the label photo, which nothing else keeps, and drops it after', async () => {
    const d = draft([placeholder()], {}, new Blob(['label']));
    delete d.meta.photoId;
    await save(d);
    online = true;
    await startIdle();
    expect(asked[0]?.label).toBeDefined();
    expect(await db.mealEstimates.count()).toBe(0);
  });

  it('leaves an edit made while it was being read, and a meal deleted meanwhile', async () => {
    const { meal } = await save(draft([placeholder()]));
    answer = async () => {
      await createActions(db).updateMeal(meal.id, { items: [item('Swapped by hand')] });
      return ai(item('Nasi kandar'));
    };
    online = true;
    await startIdle();
    expect((await db.meals.get(meal.id))?.items.map((i) => i.name)).toEqual(['Swapped by hand']);

    const second = await save(draft([placeholder()]));
    answer = async () => {
      await second.undo();
      return ai(item('Nasi kandar'));
    };
    await goOnline();
    expect(await db.meals.get(second.meal.id)).toBeUndefined();
    expect(await db.mealEstimates.count()).toBe(0);
  });

  it('tries again later after a failure, and gives up after the last try', async () => {
    const { meal } = await save(draft([placeholder()]));
    answer = async () => skipped('timeout');
    online = true;
    await startIdle();
    expect(asked).toHaveLength(1);
    expect(timers.at(-1)?.at).toBe(time + RETRY_MS[0]);
    // Coming back to the app doesn't jump the wait.
    await goOnline();
    expect(asked).toHaveLength(1);

    for (let n = 1; n < MAX_ATTEMPTS; n += 1) {
      time += RETRY_MS[3];
      timers.at(-1)?.callback();
      await queue.whenIdle();
    }
    expect(asked).toHaveLength(MAX_ATTEMPTS);
    expect((await db.meals.get(meal.id))?.items[0]?.pendingEstimate).toBe(true);
    // Changing the price later doesn't start five more tries.
    await save(draft([placeholder()], { editingMealId: meal.id, priceRm: 9 }));
    time += RETRY_MS[3];
    await goOnline();
    expect(asked).toHaveLength(MAX_ATTEMPTS);
    expect((await db.mealEstimates.get(meal.id))?.gaveUp).toBe(true);
  });

  it('spaces out lost connections, tries at once on reconnecting, and stops in the end', async () => {
    await save(draft([placeholder()]));
    answer = async () => skipped('network');
    online = true;
    await startIdle();
    expect(timers.at(-1)?.at).toBe(time + RETRY_MS[0]);
    await goOnline();
    expect(asked).toHaveLength(2);
    expect(timers.at(-1)?.at).toBe(time + RETRY_MS[1]);
    for (let n = 0; n < MAX_DROPS + 3; n += 1) await goOnline();
    expect(asked).toHaveLength(MAX_DROPS);
  });

  it("doesn't ask twice about a photo with no food in it", async () => {
    const { meal } = await save(draft([placeholder()]));
    answer = async () => ai();
    online = true;
    await startIdle();
    await save(draft([placeholder()], { editingMealId: meal.id }));
    await goOnline();
    expect(asked).toHaveLength(1);
  });

  it('keeps the estimate when an edit opened before it is saved after, or undone', async () => {
    const first = placeholder();
    const { meal } = await save(draft([first]));
    const open = { ...draft([first], { editingMealId: meal.id, priceRm: 12 }), openedItems: [first] };
    online = true;
    await startIdle();
    const saved = await save(open);
    expect(saved.meal).toMatchObject({ name: 'Nasi kandar + ayam goreng', priceRm: 12, items: [{ name: 'Nasi kandar' }, { name: 'Ayam goreng' }] });
    expect(asked).toHaveLength(1);
  });

  it("doesn't bring back a dish swapped in an edit that was open", async () => {
    const [crepe, kuih] = [placeholder({ name: 'Durian crepe' }), placeholder({ name: 'Kuih zzqx' })];
    const { meal } = await save(draft([crepe, kuih]));
    answer = async () => ai(item('Durian Crepe Cake'), item('Kuih Zzqx'));
    online = true;
    await startIdle();
    const saved = await save({ ...draft([item('Pancake'), kuih], { editingMealId: meal.id }), openedItems: [crepe, kuih] });
    expect(saved.meal.items.map((i) => i.name)).toEqual(['Pancake', 'Kuih Zzqx']);
  });

  it('an undo keeps waiting for the dish the edit had settled', async () => {
    const [crepe, kuih] = [placeholder({ name: 'Durian crepe' }), placeholder({ name: 'Kuih zzqx' })];
    const { meal } = await save(draft([crepe, kuih]));
    const edit = await save(draft([item('Pancake'), kuih], { editingMealId: meal.id }));
    answer = async () => ai(item('Kuih Zzqx'));
    online = true;
    await startIdle();
    await edit.undo();
    expect((await db.meals.get(meal.id))?.items.map((i) => [i.name, i.pendingEstimate ?? false])).toEqual([['Durian crepe', true], ['Kuih Zzqx', false]]);
    expect(await db.mealEstimates.count()).toBe(1);
  });

  it('keeps an estimate that came between an edit and its undo', async () => {
    const first = placeholder();
    const { meal } = await save(draft([first]));
    const edit = await save(draft([first], { editingMealId: meal.id, priceRm: 12 }));
    online = true;
    await startIdle();
    await edit.undo();
    const stored = await db.meals.get(meal.id);
    expect(stored).toMatchObject({ name: 'Nasi kandar + ayam goreng', items: [{ name: 'Nasi kandar' }, { name: 'Ayam goreng' }] });
    expect(stored?.priceRm).toBeUndefined();
    expect(await db.mealEstimates.count()).toBe(0);
  });

  it('holds every meal back on the hourly limit, dropping none', async () => {
    await save(draft([placeholder()]));
    await save(draft([placeholder()]));
    answer = async () => skipped('rateLimited');
    online = true;
    await startIdle();
    expect(asked).toHaveLength(1);
    expect((await db.mealEstimates.toArray()).map((j) => [j.notBefore, j.attempts])).toEqual([
      [time + RATE_LIMIT_WAIT_MS, 0],
      [time + RATE_LIMIT_WAIT_MS, 0],
    ]);
  });
});

describe('what joins the queue', () => {
  it('nothing when AI estimates are off, or when nothing is pending', async () => {
    await save(draft([item('Rice')]));
    await db.profile.update('me', { aiEstimates: 'off' });
    await save(draft([placeholder()]));
    expect(await db.mealEstimates.count()).toBe(0);
  });

  it('follows the meal through delete, its undo and an edit that settles it', async () => {
    const actions = createActions(db);
    const { meal } = await save(draft([placeholder()]));
    const undo = await actions.deleteMeal(meal.id);
    expect(await db.mealEstimates.count()).toBe(0);
    await undo();
    expect(await db.mealEstimates.count()).toBe(1);

    const edited = await save(draft([item('Rice')], { editingMealId: meal.id }));
    expect(await db.mealEstimates.count()).toBe(0);
    await edited.undo();
    expect(await db.mealEstimates.count()).toBe(1);
  });

  it("not a copy, nor a meal whose photo is on another phone: a caption isn't the plate", async () => {
    const { meal } = await save(draft([placeholder()], { text: 'extra spicy' }));
    await createActions(db).duplicateMeal(meal.id);
    await save(draft([placeholder()], { photoId: 'elsewhere', text: 'extra spicy' }));
    const captioned = await save(draft([placeholder({ name: 'Sambal' })], { text: 'sambal' }));
    await createActions(db).duplicateMeal(captioned.meal.id);
    expect((await db.mealEstimates.toArray()).map((j) => j.mealId).sort()).toEqual([meal.id, captioned.meal.id].sort());
  });

  it('is cleared by a wipe', async () => {
    await save(draft([placeholder()]));
    await clearAllTables(db);
    expect(await db.mealEstimates.count()).toBe(0);
  });
});
