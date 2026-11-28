// @vitest-environment node
// A whole cook through the real pieces, with only Claude faked: the cook store, the photo queue, the
// app's cook reader, the endpoint's handler and cook.ts, and back to the rows, the saved pot and the
// plate. Node's fetch classes, so each request's multipart body is really encoded and decoded.
import type Anthropic from '@anthropic-ai/sdk';
import { createActions } from '@/db/actions';
import { createDb, type KiraMakanDb } from '@/db/db';
import { someoneElseHadIn } from '@/db/pots';
import { createCookReader } from '@/estimate/cookClient';
import { createRateLimiter } from '../../supabase/functions/estimate/auth';
import { runEstimate } from '../../supabase/functions/estimate/cook';
import { createEstimateHandler } from '../../supabase/functions/estimate/handler';
import {
  addPhotoIn,
  addTypedRowsIn,
  answerDuplicateIn,
  createCookIn,
  readCookIn,
  saveCookAsPotIn,
  setOilAnswerIn,
  setRowGramsIn,
  setWaterAnswerIn,
} from './cooks';
import { cookTotal } from './ingredients';
import { cookedWeightCheck } from './maths';
import { createCookQueue, type CookQueue } from './queue';
import { cookBlockers, cookSaveProblem, manualServingsAllowed, pendingNotInList } from './state';
import type { CookPhoto, CookPhotoKind } from './types';

/** What Claude "says" next: its parsed output, or a way of not giving one. */
type Reply = { parsed: unknown; stop?: 'end_turn' | 'refusal' };

interface Asked {
  system: string;
  messages: { content: { type: string; text?: string }[] }[];
}

function food(name: string, patch: Record<string, unknown> = {}) {
  return {
    seen: 'On the counter.',
    name,
    group: 'meat',
    count: null,
    packGrams: null,
    gramsFrom: 'scale',
    gramsSeen: 900,
    per100From: 'estimate',
    per100g: { kcal: 200, proteinG: 18, carbsG: 0, fatG: 14 },
    duplicateOf: null,
    confidence: 'high',
    ...patch,
  };
}

function potReply(patch: Record<string, unknown> = {}): Reply {
  return {
    parsed: {
      isCookedFood: true,
      seen: 'A pot with a ladle.',
      dishName: 'Chicken curry',
      servingGrams: 200,
      cookedGrams: { low: 700, likely: 800, high: 900 },
      basis: 'Judged from the ladle.',
      notInList: ['Potatoes', 'Daging ayam'],
      confidence: 'medium',
      ...patch,
    },
  };
}

let db: KiraMakanDb;
let queue: CookQueue | undefined;

beforeEach(() => {
  db = createDb(`cook-endpoint-${crypto.randomUUID()}`);
});

afterEach(async () => {
  await queue?.dispose();
  queue = undefined;
  await db.delete();
});

function connect(replies: Reply[], opts: { limit?: number; respond?: (request: Request) => Promise<Response> } = {}) {
  const asked: Asked[] = [];
  const client = {
    beta: {
      messages: {
        parse: async (args: Asked) => {
          asked.push(args);
          const reply = replies.shift();
          if (!reply) throw new Error('Claude was asked more often than the test expects');
          return { stop_reason: reply.stop ?? 'end_turn', parsed_output: reply.parsed, model: 'claude-sonnet-5-5', usage: { input_tokens: 1, output_tokens: 1 } };
        },
      },
    },
  } as unknown as Anthropic;
  const handle = createEstimateHandler({
    verify: async () => ({ email: 'me@example.com' }),
    estimate: (input) => runEstimate(input, { client, catalogue: [] }),
    limiter: createRateLimiter({ limit: opts.limit ?? 60, windowMs: 90_000, now: () => 0 }),
    settings: () => ({ allowedEmails: 'me@example.com', allowedOrigins: '' }),
  });
  const reader = createCookReader({
    url: 'http://estimate.test/functions/v1/estimate',
    isOnline: () => true,
    auth: { getAccessToken: async () => 'jwt' },
    fetch: (input, init) => (opts.respond ?? handle)(new Request(input, init)),
  });
  queue = createCookQueue({ db, reader, online: () => true, locks: null, win: undefined, doc: undefined });
  queue.start();
  return { queue, asked, userText: (n: number) => asked[n]?.messages[0]?.content[1]?.text ?? '' };
}

/** Adds a photo and waits for the queue to be done with it, whichever way. */
async function snap(cookId: string, kind: CookPhotoKind): Promise<CookPhoto> {
  const id = await addPhotoIn(db, cookId, new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), kind);
  return vi.waitFor(async () => {
    const photo = await db.cookPhotos.get(id as string);
    expect(photo?.status).toMatch(/^(done|failed)$/);
    return photo as CookPhoto;
  });
}

async function cookOf(id: string) {
  const found = await readCookIn(db, id);
  if (!found) throw new Error('The cook has gone');
  return found;
}

describe('a cook against the endpoint', () => {
  it('goes from ingredient photos to a saved pot and a plate', async () => {
    const link = connect([
      { parsed: { foods: [food('Daging ayam')] } },
      {
        parsed: {
          foods: [
            // A choice the model spelt its own way is cleaned by the server, not refused.
            food('Daging ayam', { gramsSeen: 300, duplicateOf: 'r1', group: 'Meat', gramsFrom: 'guess', confidence: 'certain' }),
            food('Cooking oil', { group: 'oil', gramsSeen: null, packGrams: 920, gramsFrom: 'label', per100From: 'label', per100g: { kcal: 900, proteinG: 0, carbsG: 0, fatG: 100 } }),
          ],
        },
      },
      potReply(),
    ]);
    const cook = await createCookIn(db);

    expect(await snap(cook.id, 'ingredient')).toMatchObject({ status: 'done' });
    expect(await snap(cook.id, 'ingredient')).toMatchObject({ status: 'done' });
    // A cook with no name of its own sends none, and the second photo is told what is there.
    expect(link.userText(0)).not.toContain('Dish name');
    expect(link.userText(1)).toContain('{"ref":"r1","name":"Daging ayam","grams":900}');

    let { cook: draft, photos } = await cookOf(cook.id);
    const [chicken, more, oil] = draft.ingredients;
    expect(chicken).toMatchObject({ name: 'Daging ayam', grams: 900, gramsFrom: 'scale', source: 'aiGuess', group: 'meat', macros: { kcal: 1800 } });
    expect(more).toMatchObject({ grams: 300, duplicateOf: chicken?.id, group: 'meat', gramsFrom: 'eye', confidence: 'low' });
    expect(oil).toMatchObject({ name: 'Cooking oil', packGrams: 920, source: 'label', group: 'oil', macros: { kcal: 0 } });
    expect(oil).not.toHaveProperty('grams');
    expect(cookBlockers(draft, photos)).toEqual([{ kind: 'needsAmount', rowId: oil?.id }]);

    await answerDuplicateIn(db, cook.id, more!.id, 'same');
    await setRowGramsIn(db, cook.id, oil!.id, 30);
    await addTypedRowsIn(db, cook.id, '2 biji bawang');
    await setOilAnswerIn(db, cook.id, 1);
    await setWaterAnswerIn(db, cook.id, 'cups');
    ({ cook: draft, photos } = await cookOf(cook.id));
    expect(cookBlockers(draft, photos)).toEqual([]);
    const total = cookTotal(draft);

    expect(await snap(cook.id, 'pot')).toMatchObject({ status: 'done' });
    const potText = link.userText(2);
    expect(potText).toContain('{"name":"Daging ayam","grams":900}');
    expect(potText).toContain('{"name":"Cooking oil","grams":30}');
    expect(potText).toContain('{"name":"Cooking oil","grams":13.5}');
    expect(potText).toContain('Water added: 1–2 cups');

    ({ cook: draft, photos } = await cookOf(cook.id));
    expect(draft).toMatchObject({ name: 'Chicken curry', nameFrom: 'ai', servings: 4, potEstimate: { servingGrams: 200, basis: 'Judged from the ladle.' } });
    // The pot photo never changes the total.
    expect(cookTotal(draft)).toEqual(total);
    expect(pendingNotInList(draft)).toEqual(['Potatoes']);
    expect(cookedWeightCheck(draft).photoServings).toBe(4);
    expect(manualServingsAllowed(draft, photos, link.queue.getState().blocked)).toBe(false);
    expect(cookSaveProblem(draft, photos)).toBeNull();

    const pot = await saveCookAsPotIn(db, cook.id, { servings: 4 });
    expect(pot).toMatchObject({ name: 'Chicken curry', servings: 4, servingsLeft: 4, cookedGrams: 800 });
    expect(pot?.ingredients[0]).toMatchObject({ name: 'Daging ayam', grams: 900, per100g: { kcal: 200 }, gramsFrom: 'scale', group: 'meat' });
    expect(await db.pots.get(pot!.id)).toEqual(pot);
    expect([await db.cooks.count(), await db.cookPhotos.count()]).toEqual([0, 0]);

    const { meal } = await createActions(db).logPlate({ pots: [{ potId: pot!.id, servings: 1.5 }] });
    expect(meal.items).toMatchObject([{ name: 'Chicken curry', quantity: 1.5, fromPot: { potId: pot!.id, servings: 1.5 } }]);
    expect((await someoneElseHadIn(db, pot!.id, 1)).pot.servingsLeft).toBe(1.5);
  });

  it('marks a photo with no food, and one that isn’t of cooked food', async () => {
    connect([
      { parsed: { foods: [] } },
      potReply({ isCookedFood: false, servingGrams: 0, cookedGrams: { low: 0, likely: 0, high: 0 }, notInList: [], basis: 'Raw chicken on a board.' }),
    ]);
    const cook = await createCookIn(db);
    expect(await snap(cook.id, 'ingredient')).toMatchObject({ status: 'failed', error: 'noFood' });
    await addTypedRowsIn(db, cook.id, '500 g ayam');
    expect(await snap(cook.id, 'pot')).toMatchObject({ status: 'failed', error: 'notCookedFood' });
    const { cook: draft, photos } = await cookOf(cook.id);
    expect(draft.potEstimate).toBeUndefined();
    expect(draft.servings).toBeUndefined();
    expect(manualServingsAllowed(draft, photos, undefined)).toBe(false);
  });

  it('fails only the photo Claude declines, and reads the next', async () => {
    const link = connect([{ parsed: null, stop: 'refusal' }, { parsed: { foods: [food('Ikan')] } }]);
    const cook = await createCookIn(db);
    expect(await snap(cook.id, 'ingredient')).toMatchObject({ status: 'failed', error: 'http' });
    expect(await snap(cook.id, 'ingredient')).toMatchObject({ status: 'done' });
    expect(link.queue.getState().blocked).toBeUndefined();
  });

  it('lets you set the servings yourself when a cooked pot comes back without a weight', async () => {
    const link = connect([potReply({ cookedGrams: { low: 0, likely: 0, high: 0 } })]);
    const cook = await createCookIn(db);
    await addTypedRowsIn(db, cook.id, '500 g ayam');
    expect(await snap(cook.id, 'pot')).toMatchObject({ status: 'failed', error: 'http' });
    const { cook: draft, photos } = await cookOf(cook.id);
    expect(manualServingsAllowed(draft, photos, link.queue.getState().blocked)).toBe(true);
  });

  it('waits out the endpoint’s rate limit, keeping the photo', async () => {
    const link = connect([{ parsed: { foods: [food('Ayam')] } }], { limit: 1 });
    const cook = await createCookIn(db);
    await snap(cook.id, 'ingredient');
    const before = Date.now();
    const id = await addPhotoIn(db, cook.id, new Blob([new Uint8Array([4])], { type: 'image/jpeg' }), 'ingredient');
    await vi.waitFor(() => expect(link.queue.getState().blocked).toBe('rateLimited'));
    await link.queue.whenIdle();
    const photo = await db.cookPhotos.get(id as string);
    expect(photo).toMatchObject({ status: 'waiting' });
    // The limiter's clock stands still, so its Retry-After is the whole 90 s window.
    expect(Date.parse(photo!.retryAt as string) - before).toBeGreaterThanOrEqual(90_000);
    expect(Date.parse(photo!.retryAt as string) - Date.now()).toBeLessThanOrEqual(90_000);
  });

  it('stops at a function from before cooking, which answers as a meal', async () => {
    const meal = () => Promise.resolve(Response.json({ items: [], confidence: 'low', model: 'claude-sonnet-5-5', usage: { inputTokens: 1, outputTokens: 1 } }));
    const link = connect([], { respond: meal });
    const cook = await createCookIn(db);
    expect(await snap(cook.id, 'ingredient')).toMatchObject({ status: 'failed', error: 'outdatedServer' });
    expect(link.queue.getState().blocked).toBe('outdatedServer');
  });
});
