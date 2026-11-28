import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActions } from '@/db/actions';
import { createDb, type KiraMakanDb } from '@/db/db';
import { listActivePots } from '@/db/repo';
import { DEMO_EXPECTED, DEMO_IDS } from '@/db/seed/demo';
import { setDemoClock } from '@/domain/clock';
import { mealMacros } from '@/domain/meal';
import type { PotIngredient } from '@/domain/types';
import { splitRecipe } from '@/estimate/recipe';
import {
  POT_THUMB_MAX_CHARS,
  SHARED_SERVING_CHOICES,
  cookAgainIn,
  createPotIn,
  deletePotIn,
  listSavedRecipesIn,
  logPotServingsIn,
  lookupPot,
  potServingKcal,
  potState,
  someoneElseHadIn,
  type NewPotInput,
} from './pots';

const KARI_AYAM = DEMO_IDS.pots.kariAyam;
/** The demo clock: Fri 16 Oct 2026. */
const TODAY = '2026-10-16';
const RECIPE = '1 ekor ayam, 1 tin santan, 3 kentang, 4 sudu minyak, rempah kari, bawang';

let db: KiraMakanDb;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  db = createDb(`pots-test-${seq}`);
  await createActions(db).loadDemoData();
});

afterEach(async () => {
  db.close();
  await db.delete();
});

describe('createPot', () => {
  it('cooks a pot today with every serving left, clearing in 4 days', async () => {
    const pot = await createPotIn(db, { name: '  Kari ayam ', recipeText: RECIPE, ingredients: splitRecipe(RECIPE), servings: 8 });
    expect(pot).toMatchObject({ name: 'Kari ayam', servings: 8, servingsLeft: 8, cookedOn: TODAY, expiresOn: '2026-10-20' });
    expect(Math.round(potServingKcal(pot) / 10) * 10).toBe(500);
    expect(await db.pots.get(pot.id)).toEqual(pot);
    expect((await listActivePots(db, TODAY)).map((p) => p.id)).toContain(pot.id);
  });

  it('keeps ingredient ids unique and rounds servings', async () => {
    const [a, b] = splitRecipe('ayam, santan');
    const pot = await createPotIn(db, { name: 'Test', recipeText: '', ingredients: [a!, { ...b!, id: a!.id }], servings: 6.4 });
    expect(pot.servings).toBe(6);
    expect(new Set(pot.ingredients.map((i) => i.id)).size).toBe(2);
  });

  it('needs a name, an ingredient and 1–30 servings', async () => {
    const ingredients = splitRecipe('ayam');
    await expect(createPotIn(db, { name: ' ', recipeText: '', ingredients, servings: 8 })).rejects.toThrow(RangeError);
    await expect(createPotIn(db, { name: 'Pot', recipeText: '', ingredients: [], servings: 8 })).rejects.toThrow(RangeError);
    await expect(createPotIn(db, { name: 'Pot', recipeText: '', ingredients, servings: 0 })).rejects.toThrow(RangeError);
    await expect(createPotIn(db, { name: 'Pot', recipeText: '', ingredients, servings: 31 })).rejects.toThrow(RangeError);
    await expect(createPotIn(db, { name: 'Pot', recipeText: '', ingredients, servings: Number.NaN })).rejects.toThrow(RangeError);
  });
});

describe('saved recipes and cook again', () => {
  it('lists the demo kari ayam as a recipe', async () => {
    const recipes = await listSavedRecipesIn(db);
    expect(recipes).toHaveLength(1);
    expect(recipes[0]).toMatchObject({ potId: KARI_AYAM, name: 'Kari ayam', servings: 8, cookedOn: '2026-10-14' });
    expect(recipes[0]?.totalKcal).toBe(DEMO_EXPECTED.pot.totalKcal);
    expect(Math.round((recipes[0]?.kcalPerServing ?? 0) / 10) * 10).toBe(DEMO_EXPECTED.pot.kcalPerServing);
  });

  it('keeps one recipe per name, newest first', async () => {
    await db.pots.put({
      id: 'pot-old-lodeh',
      name: 'Sayur lodeh',
      recipeText: 'santan, sayur',
      ingredients: splitRecipe('santan, sayur'),
      servings: 6,
      servingsLeft: 0,
      cookedOn: '2026-10-01',
      expiresOn: '2026-10-05',
      createdAt: '2026-10-01T10:00:00.000Z',
    });
    const again = await cookAgainIn(db, KARI_AYAM);
    const recipes = await listSavedRecipesIn(db);
    expect(recipes.map((r) => [r.name, r.potId])).toEqual([
      ['Kari ayam', again.id],
      ['Sayur lodeh', 'pot-old-lodeh'],
    ]);
  });

  it('cooks a recipe again as a new pot with fresh ingredient ids', async () => {
    const source = await db.pots.get(KARI_AYAM);
    const pot = await cookAgainIn(db, KARI_AYAM, { servings: 10 });
    expect(pot.id).not.toBe(KARI_AYAM);
    expect(pot).toMatchObject({ name: 'Kari ayam', servings: 10, servingsLeft: 10, cookedOn: TODAY, expiresOn: '2026-10-20' });
    expect(pot.recipeText).toBe(source?.recipeText);
    expect(pot.ingredients.map((i) => i.name)).toEqual(source?.ingredients.map((i) => i.name));
    expect(pot.ingredients.some((i) => source?.ingredients.some((s) => s.id === i.id))).toBe(false);
    // The old pot is untouched.
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(3);
    await expect(cookAgainIn(db, 'pot-missing')).rejects.toThrow(/not found/);
  });
});

describe('weights, cooked weight and picture', () => {
  const weighed: PotIngredient = {
    id: 'w1',
    name: 'Ayam',
    amount: '900 g',
    macros: { kcal: 1800, proteinG: 162, carbsG: 0, fatG: 126 },
    source: 'aiGuess',
    grams: 900,
    per100g: { kcal: 200, proteinG: 18, carbsG: 0, fatG: 14 },
    gramsFrom: 'scale',
    group: 'meat',
  };
  /** A row that asks "How much went in?" has per-100 g values and no weight yet. */
  const unanswered: PotIngredient = {
    id: 'w2',
    name: 'Minyak masak',
    amount: '',
    macros: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
    source: 'label',
    isOil: true,
    per100g: { kcal: 884, proteinG: 0, carbsG: 0, fatG: 100 },
    gramsFrom: 'label',
    group: 'oil',
  };
  const input = (extra: Partial<NewPotInput> = {}): NewPotInput => ({
    name: 'Ayam masak merah',
    recipeText: '',
    ingredients: [weighed, unanswered],
    servings: 5,
    ...extra,
  });
  const jpeg = (length: number) => 'data:image/jpeg;base64,'.padEnd(length, 'A');

  it('keeps each ingredient’s weight, per-100 g values and group, as copies', async () => {
    const pot = await createPotIn(db, input());
    expect(pot.ingredients).toEqual([weighed, unanswered]);
    expect(pot.ingredients[0]?.per100g).not.toBe(weighed.per100g);
    expect(pot.ingredients[1]).not.toHaveProperty('grams');
    expect((await db.pots.get(pot.id))?.ingredients).toEqual([weighed, unanswered]);
  });

  it('keeps a weight of zero, and adds no weight fields to a typed row', async () => {
    const [typed] = splitRecipe('ayam');
    const pot = await createPotIn(db, input({ ingredients: [{ ...weighed, grams: 0 }, typed!] }));
    expect(pot.ingredients[0]?.grams).toBe(0);
    for (const key of ['grams', 'per100g', 'gramsFrom', 'group']) expect(pot.ingredients[1]).not.toHaveProperty(key);
  });

  it('keeps them all when a recipe is cooked again, without the old pot’s weight or picture', async () => {
    const first = await createPotIn(db, input({ cookedGrams: 1400, thumb: jpeg(200) }));
    const again = await cookAgainIn(db, first.id);
    expect(again.ingredients.map(({ id: _id, ...rest }) => rest)).toEqual(first.ingredients.map(({ id: _id, ...rest }) => rest));
    expect(again.ingredients[0]?.id).not.toBe(first.ingredients[0]?.id);
    expect(again).not.toHaveProperty('cookedGrams');
    expect(again).not.toHaveProperty('thumb');
    // By name: under the demo clock both pots have the same time, so either can stand for the recipe.
    expect((await listSavedRecipesIn(db)).find((r) => r.name === first.name)?.ingredients[0]?.per100g).toEqual(weighed.per100g);
  });

  it('saves the cooked weight and the picture', async () => {
    const pot = await createPotIn(db, input({ cookedGrams: 1400, thumb: jpeg(POT_THUMB_MAX_CHARS) }));
    expect(await db.pots.get(pot.id)).toMatchObject({ cookedGrams: 1400, thumb: jpeg(POT_THUMB_MAX_CHARS) });
  });

  it('leaves off a picture that’s too long or not an image, and still saves the pot', async () => {
    expect(POT_THUMB_MAX_CHARS).toBe(16_000);
    for (const thumb of [jpeg(POT_THUMB_MAX_CHARS + 1), 'data:text/html;base64,AAAA', 'https://example.test/pot.jpg', '']) {
      const pot = await createPotIn(db, input({ thumb }));
      expect(pot).not.toHaveProperty('thumb');
      expect(await db.pots.get(pot.id)).toEqual(pot);
    }
  });

  it('leaves off a cooked weight that can’t be one', async () => {
    for (const cookedGrams of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await createPotIn(db, input({ cookedGrams }))).not.toHaveProperty('cookedGrams');
    }
  });

  it('counts the 4 days from the day it was cooked', async () => {
    const pot = await createPotIn(db, input({ cookedOn: '2026-10-14' }));
    expect(pot).toMatchObject({ cookedOn: '2026-10-14', expiresOn: '2026-10-18' });
    // Over a month end.
    expect((await createPotIn(db, input({ cookedOn: '2026-10-30' }))).expiresOn).toBe('2026-11-03');
    await expect(createPotIn(db, input({ cookedOn: '2026-02-30' }))).rejects.toThrow(RangeError);
    await expect(createPotIn(db, input({ cookedOn: 'yesterday' }))).rejects.toThrow(RangeError);
  });
});

describe('createPotIn inside a caller’s transaction', () => {
  const input: NewPotInput = { name: 'Sup', recipeText: '', ingredients: splitRecipe('ayam, kentang'), servings: 4 };
  const draft = { id: 'cook-1', name: 'Sup', nameFrom: 'user' as const, startedAt: TODAY, updatedAt: TODAY, ingredients: [] };

  describe.each([
    ['with sync capture off', false],
    ['with sync capture on', true],
  ])('%s', (_label, capture) => {
    let own: KiraMakanDb;

    beforeEach(async () => {
      // No demo data here: nothing is captured while the demo clock is on.
      setDemoClock(false);
      own = createDb(`pots-outer-${crypto.randomUUID()}`, { capture: () => capture });
      await own.cooks.put(draft);
    });

    afterEach(async () => {
      await own.delete();
    });

    const queued = async () => (await own.syncOutbox.toArray()).map((e) => `${e.table}/${e.key}`);

    it.each([undefined, '2026-10-14'])('saves the pot and drops the draft together (cookedOn %s)', async (cookedOn) => {
      const pot = await own.transaction('rw', [own.pots, own.profile, own.cooks, own.cookPhotos], async () => {
        const saved = await createPotIn(own, cookedOn ? { ...input, cookedOn } : input);
        await own.cooks.delete(draft.id);
        return saved;
      });
      expect(await own.pots.get(pot.id)).toEqual(pot);
      expect(await own.cooks.count()).toBe(0);
      expect(await queued()).toEqual(capture ? [`pots/${pot.id}`] : []);
    });

    it('saves nothing when the caller’s transaction fails afterwards', async () => {
      await expect(
        own.transaction('rw', [own.pots, own.profile, own.cooks, own.cookPhotos], async () => {
          await createPotIn(own, input);
          await own.cooks.delete(draft.id);
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      expect(await own.pots.count()).toBe(0);
      expect(await own.cooks.count()).toBe(1);
      expect(await queued()).toEqual([]);
    });
  });
});

describe('someone else had some', () => {
  const left = async () => (await db.pots.get(KARI_AYAM))?.servingsLeft;

  it('lowers the pot without logging a meal, and undo gives it back', async () => {
    const meals = await db.meals.toArray();
    for (const servings of SHARED_SERVING_CHOICES) {
      const result = await someoneElseHadIn(db, KARI_AYAM, servings);
      expect(result.taken).toBe(servings);
      expect(result.pot.servingsLeft).toBe(3 - servings);
      expect(await left()).toBe(3 - servings);
      await result.undo();
      expect(await left()).toBe(3);
    }
    expect(await db.meals.toArray()).toEqual(meals);
  });

  it('takes only what’s left, and gives back exactly that', async () => {
    await db.pots.update(KARI_AYAM, { servingsLeft: 0.5 });
    const result = await someoneElseHadIn(db, KARI_AYAM, 1);
    expect(result.taken).toBe(0.5);
    expect(await left()).toBe(0);
    await result.undo();
    expect(await left()).toBe(0.5);
  });

  it('undoes once', async () => {
    const result = await someoneElseHadIn(db, KARI_AYAM, 1);
    await Promise.all([result.undo(), result.undo()]);
    await result.undo();
    expect(await left()).toBe(3);
  });

  it('never gives back more than the pot holds, and survives a deleted pot', async () => {
    const first = await someoneElseHadIn(db, KARI_AYAM, 1);
    await db.pots.update(KARI_AYAM, { servingsLeft: 7.5 });
    await first.undo();
    expect(await left()).toBe(8);

    const second = await someoneElseHadIn(db, KARI_AYAM, 1);
    await db.pots.delete(KARI_AYAM);
    await second.undo();
    expect(await db.pots.get(KARI_AYAM)).toBeUndefined();
  });

  it('works on the pot’s last day', async () => {
    await db.pots.update(KARI_AYAM, { expiresOn: TODAY });
    expect((await someoneElseHadIn(db, KARI_AYAM, 1)).taken).toBe(1);
  });

  it('refuses a finished, cleared or missing pot, and odd amounts', async () => {
    await db.pots.update(KARI_AYAM, { servingsLeft: 0 });
    await expect(someoneElseHadIn(db, KARI_AYAM, 1)).rejects.toThrow(/finished/);
    await db.pots.update(KARI_AYAM, { servingsLeft: 3, expiresOn: '2026-10-15' });
    await expect(someoneElseHadIn(db, KARI_AYAM, 1)).rejects.toThrow(/cleared/);
    expect(await left()).toBe(3);
    await expect(someoneElseHadIn(db, 'pot-missing', 1)).rejects.toThrow(/not found/);
    for (const servings of [0, -1, Number.NaN]) await expect(someoneElseHadIn(db, KARI_AYAM, servings)).rejects.toThrow(RangeError);
  });
});

describe('logPotServings', () => {
  it('logs 1 serving at Home and undo puts it back', async () => {
    const result = await logPotServingsIn(db, KARI_AYAM, 1);
    expect(result.pot.servingsLeft).toBe(2);
    expect(result.meal).toMatchObject({ method: 'pot', name: 'Kari ayam', logicalDay: TODAY, placeId: DEMO_IDS.places.home });
    expect(Math.round(mealMacros(result.meal).kcal / 10) * 10).toBe(500);

    await result.undo();
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(3);
    expect(await db.meals.get(result.meal.id)).toBeUndefined();
  });

  it('logs half a serving', async () => {
    const result = await logPotServingsIn(db, KARI_AYAM, 0.5);
    expect(result.pot.servingsLeft).toBe(2.5);
    expect(result.meal.items[0]?.quantity).toBe(0.5);
    expect(Math.round(mealMacros(result.meal).kcal / 10) * 10).toBe(250);
  });

  it('logs 2 servings, and never more than is left', async () => {
    const two = await logPotServingsIn(db, KARI_AYAM, 2);
    expect(two.pot.servingsLeft).toBe(1);
    await logPotServingsIn(db, KARI_AYAM, 0.5);
    const last = await logPotServingsIn(db, KARI_AYAM, 2);
    expect(last.meal.items[0]?.quantity).toBe(0.5);
    expect(last.pot.servingsLeft).toBe(0);
    expect(potState(last.pot, TODAY)).toBe('cleared');
    await expect(logPotServingsIn(db, KARI_AYAM, 1)).rejects.toThrow(/finished/);
  });

  it('refuses a pot past its clear day, but logs on its last day', async () => {
    const meals = await db.meals.count();
    await db.pots.update(KARI_AYAM, { expiresOn: '2026-10-15' });
    await expect(logPotServingsIn(db, KARI_AYAM, 1)).rejects.toThrow(/cleared/);
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(3);
    expect(await db.meals.count()).toBe(meals);

    await db.pots.update(KARI_AYAM, { expiresOn: TODAY });
    const result = await logPotServingsIn(db, KARI_AYAM, 1);
    expect(result.pot.servingsLeft).toBe(2);
  });

  it('logs without a Place when there is no Home', async () => {
    await db.places.delete(DEMO_IDS.places.home);
    const result = await logPotServingsIn(db, KARI_AYAM, 1);
    expect(result.meal.placeId).toBeUndefined();
  });

  it('rejects odd amounts and missing pots', async () => {
    await expect(logPotServingsIn(db, KARI_AYAM, 0)).rejects.toThrow(RangeError);
    await expect(logPotServingsIn(db, KARI_AYAM, Number.NaN)).rejects.toThrow(RangeError);
    await expect(logPotServingsIn(db, 'pot-missing', 1)).rejects.toThrow(/not found/);
  });
});

describe('deletePot', () => {
  it('deletes with undo and leaves logged meals alone', async () => {
    const logged = await logPotServingsIn(db, KARI_AYAM, 1);
    const before = await db.pots.get(KARI_AYAM);
    const undo = await deletePotIn(db, KARI_AYAM);
    expect(await lookupPot(db, KARI_AYAM)).toEqual({ pot: null });
    expect(await db.meals.get(logged.meal.id)).toBeDefined();
    await undo();
    expect(await db.pots.get(KARI_AYAM)).toEqual(before);
  });

  it('does nothing for a pot that is already gone', async () => {
    const undo = await deletePotIn(db, 'pot-missing');
    await undo();
    expect(await db.pots.count()).toBe(1);
  });
});

describe('potState', () => {
  it('tells active, clears today and cleared apart', () => {
    expect(potState({ servingsLeft: 3, expiresOn: '2026-10-18' }, TODAY)).toBe('active');
    expect(potState({ servingsLeft: 3, expiresOn: TODAY }, TODAY)).toBe('clearsToday');
    expect(potState({ servingsLeft: 3, expiresOn: '2026-10-15' }, TODAY)).toBe('cleared');
    expect(potState({ servingsLeft: 0, expiresOn: '2026-10-18' }, TODAY)).toBe('cleared');
  });

  it('works out a serving from the ingredients', () => {
    expect(potServingKcal({ ingredients: [], servings: 0 })).toBe(0);
    expect(potServingKcal({ ingredients: splitRecipe(RECIPE), servings: 8 })).toBeCloseTo(4025 / 8, 5);
  });
});
