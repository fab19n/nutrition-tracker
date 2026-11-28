// @vitest-environment node
/** Pot links on meal items (design/cook-a-meal-spec.md §6.3): reading them, and what each meal action does to the pots. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createActions, type Actions } from '@/db/actions';
import { createDb, type KiraMakanDb } from '@/db/db';
import { saveMealAsUsualIn } from '@/db/diary';
import { listPlaceOrders, saveUsualFromMeal } from '@/db/logging';
import { potLinksOf, withItemLinks, withoutPotLink } from '@/db/potLinks';
import { createUsualFromMealIn, createUsualIn, editUsualIn, saveSuggestedUsualIn } from '@/db/usuals';
import { DEMO_IDS } from '@/db/seed/demo';
import { setDemoClock } from '@/domain/clock';
import { mealMacros } from '@/domain/meal';
import type { MealItem, MealLog, Pot } from '@/domain/types';
import { freshItems } from '@/screens/Log/library';
import type { ReviewDraft } from '@/state/ui';

/** The demo clock: Fri 16 Oct 2026. */
const TODAY = '2026-10-16';
/** 8:30pm MYT on the demo Friday. */
const DINNER_AT = '2026-10-16T12:30:00.000Z';
/** The same time two days before and five days after. */
const WEDNESDAY_AT = '2026-10-14T12:30:00.000Z';
const NEXT_WEDNESDAY_AT = '2026-10-21T12:30:00.000Z';
/** The demo's own pot: 8 servings, 3 left, cooked Wed, clears Sun. */
const KARI = DEMO_IDS.pots.kariAyam;
const NASI = 'pot-nasi';
const SAYUR = 'pot-sayur';

let db: KiraMakanDb;
let actions: Actions;

function pot(id: string, name: string, kcal: number, extra: Partial<Pot> = {}): Pot {
  return {
    id,
    name,
    recipeText: '',
    ingredients: [{ id: `${id}-1`, name, amount: '1', macros: { kcal, proteinG: 40, carbsG: 100, fatG: 20 }, source: 'myfcd' }],
    servings: 4,
    servingsLeft: 4,
    cookedOn: TODAY,
    expiresOn: '2026-10-20',
    createdAt: '2026-10-16T08:00:00.000Z',
    ...extra,
  };
}

beforeEach(async () => {
  db = createDb(`pot-links-${crypto.randomUUID()}`);
  actions = createActions(db);
  await actions.loadDemoData();
  await db.pots.bulkPut([pot(NASI, 'Nasi putih', 1200), pot(SAYUR, 'Sayur lodeh', 800)]);
});

afterEach(async () => {
  setDemoClock(false);
  await db.delete();
});

async function left(id: string): Promise<number | undefined> {
  return (await db.pots.get(id))?.servingsLeft;
}

/** Kari, nasi and sayur, in that order. */
async function fridge(): Promise<(number | undefined)[]> {
  return Promise.all([left(KARI), left(NASI), left(SAYUR)]);
}

async function stored(id: string): Promise<MealLog> {
  const meal = await db.meals.get(id);
  if (!meal) throw new Error(`No meal ${id}`);
  return meal;
}

function links(meal: MealLog) {
  return potLinksOf(meal).map(({ potId, servings }) => [potId, servings]);
}

function egg(extra: Partial<MealItem> = {}): MealItem {
  return {
    id: 'egg',
    name: 'Telur goreng',
    unitMacros: { kcal: 110, proteinG: 7, carbsG: 1, fatG: 9 },
    quantity: 1,
    uncertainty: 0.15,
    source: 'catalogue',
    ...extra,
  };
}

function editOf(meal: MealLog, items: MealItem[], meta: Partial<ReviewDraft['meta']> = {}): ReviewDraft {
  return { flow: 'edit', title: 'Edit entry', items, meta: { method: meal.method, editingMealId: meal.id, ...meta } };
}

/** 1 kari, 2 nasi, 1 sayur and an egg: leaves kari 2, nasi 2, sayur 3. */
async function plate(): Promise<MealLog> {
  const result = await actions.logPlate({
    pots: [
      { potId: KARI, servings: 1 },
      { potId: NASI, servings: 2 },
      { potId: SAYUR, servings: 1 },
    ],
    extras: [egg()],
    eatenAt: DINNER_AT,
  });
  return result.meal;
}

/** The meal's items with one of them changed. */
function changed(meal: MealLog, index: number, patch: Partial<MealItem>): MealItem[] {
  return meal.items.map((item, i) => (i === index ? { ...item, ...patch } : item));
}

function itemAt(meal: MealLog, index: number): MealItem {
  const item = meal.items[index];
  if (!item) throw new Error(`No item ${index}`);
  return item;
}

/** A pot meal as it was saved before items carried links. */
async function legacyMeal(servings = 1): Promise<MealLog> {
  const { meal } = await actions.logPotServing(KARI, servings, { eatenAt: DINNER_AT });
  const old: MealLog = {
    ...meal,
    items: meal.items.map(withoutPotLink),
    fromPot: { potId: KARI, servings },
  };
  await db.meals.put(old);
  return old;
}

describe('reading pot links', () => {
  const base: MealLog = {
    id: 'm',
    eatenAt: DINNER_AT,
    logicalDay: TODAY,
    slot: 'dinner',
    name: 'Kari ayam',
    items: [egg({ id: 'a', name: 'Kari ayam' })],
    method: 'pot',
    finished: 'all',
    createdAt: DINNER_AT,
    updatedAt: DINNER_AT,
    syncState: 'local',
  };

  it('reads item links in item order, and leaves such a meal as it is', () => {
    const meal: MealLog = {
      ...base,
      items: [egg({ id: 'a', fromPot: { potId: 'p1', servings: 1 } }), egg({ id: 'b' }), egg({ id: 'c', fromPot: { potId: 'p2', servings: 0.5 } })],
    };
    expect(potLinksOf(meal)).toEqual([
      { itemId: 'a', potId: 'p1', servings: 1 },
      { itemId: 'c', potId: 'p2', servings: 0.5 },
    ]);
    expect(withItemLinks(meal)).toBe(meal);
  });

  it('puts an old meal-level link on the only item', () => {
    const meal: MealLog = { ...base, fromPot: { potId: 'p1', servings: 0.5 } };
    expect(potLinksOf(meal)).toEqual([{ itemId: 'a', potId: 'p1', servings: 0.5 }]);
    const moved = withItemLinks(meal);
    expect(moved).not.toHaveProperty('fromPot');
    expect(moved.items[0]?.fromPot).toEqual({ potId: 'p1', servings: 0.5 });
    // The row passed in is untouched.
    expect(meal.fromPot).toBeDefined();
    expect(meal.items[0]?.fromPot).toBeUndefined();
  });

  it('picks the item still named like the meal when an older version added others, else the first', () => {
    const meal: MealLog = { ...base, items: [egg(), egg({ id: 'kari', name: 'Kari ayam' })], fromPot: { potId: 'p1', servings: 1 } };
    expect(potLinksOf(meal).map((l) => l.itemId)).toEqual(['kari']);
    expect(potLinksOf({ ...meal, name: 'Renamed' }).map((l) => l.itemId)).toEqual(['egg']);
  });

  it('believes item links over a meal-level one', () => {
    const meal: MealLog = { ...base, items: [egg({ id: 'a', fromPot: { potId: 'p2', servings: 1 } })], fromPot: { potId: 'p1', servings: 1 } };
    expect(potLinksOf(meal)).toEqual([{ itemId: 'a', potId: 'p2', servings: 1 }]);
    expect(withItemLinks(meal)).not.toHaveProperty('fromPot');
  });

  it('ignores broken links', () => {
    const bad = [{ potId: 'p', servings: 0 }, { potId: 'p', servings: -1 }, { potId: 'p', servings: Number.NaN }, { potId: '', servings: 1 }, null];
    for (const link of bad) {
      const value = link as unknown as MealLog['fromPot'];
      expect(potLinksOf({ ...base, items: [egg({ fromPot: value })] })).toEqual([]);
      expect(potLinksOf({ ...base, fromPot: value })).toEqual([]);
    }
    expect(potLinksOf(base)).toEqual([]);
  });

  it('copies an item without its link, leaving the original alone', () => {
    const item = egg({ fromPot: { potId: 'p', servings: 1 } });
    expect(withoutPotLink(item)).toEqual(egg());
    expect(item.fromPot).toBeDefined();
  });
});

describe('make my plate (logPlate)', () => {
  it('saves one meal at Home with a linked item per pot, plus the extras', async () => {
    const before = await db.meals.count();
    const result = await actions.logPlate({
      pots: [
        { potId: KARI, servings: 1 },
        { potId: NASI, servings: 2 },
        { potId: SAYUR, servings: 0.5 },
      ],
      extras: [egg({ fromPot: { potId: NASI, servings: 1 } })],
      eatenAt: DINNER_AT,
      slot: 'dinner',
    });
    const { meal } = result;

    expect(await db.meals.count()).toBe(before + 1);
    expect(await stored(meal.id)).toEqual(meal);
    expect(meal).toMatchObject({ method: 'pot', logicalDay: TODAY, slot: 'dinner', placeId: DEMO_IDS.places.home, finished: 'all', syncState: 'local' });
    expect(meal.name).toBe('Kari ayam, nasi putih, sayur lodeh + 1 more');
    expect(meal).not.toHaveProperty('fromPot');
    expect(meal.items.map((i) => [i.name, i.quantity, i.fromPot])).toEqual([
      ['Kari ayam', 1, { potId: KARI, servings: 1 }],
      ['Nasi putih', 2, { potId: NASI, servings: 2 }],
      ['Sayur lodeh', 0.5, { potId: SAYUR, servings: 0.5 }],
      // The extra came in with a link; it never came out of a pot.
      ['Telur goreng', 1, undefined],
    ]);
    expect(meal.items[1]?.unitMacros.kcal).toBe(300);
    expect(meal.items[1]?.original?.quantity).toBe(2);
    expect(meal.items[3]?.id).not.toBe('egg');
    expect(meal.items[3]?.original).toBeDefined();
    expect(Math.round(mealMacros(meal).kcal)).toBe(Math.round(4030 / 8 + 600 + 100 + 110));
    expect(await fridge()).toEqual([2, 2, 3.5]);
    expect(result.pots.map((p) => [p.id, p.servingsLeft])).toEqual([
      [KARI, 2],
      [NASI, 2],
      [SAYUR, 3.5],
    ]);
  });

  it('takes only what each pot has, and skips finished, cleared and deleted pots', async () => {
    await db.pots.update(KARI, { servingsLeft: 0.5 });
    await db.pots.update(NASI, { servingsLeft: 0 });
    await db.pots.put(pot('pot-old', 'Rendang', 900, { cookedOn: '2026-10-10', expiresOn: '2026-10-15' }));
    const result = await actions.logPlate({
      pots: [
        { potId: KARI, servings: 2 },
        { potId: NASI, servings: 1 },
        { potId: 'pot-old', servings: 1 },
        { potId: 'pot-missing', servings: 1 },
        { potId: SAYUR, servings: 0 },
      ],
      eatenAt: DINNER_AT,
    });
    expect(result.meal.items.map((i) => [i.name, i.quantity, i.fromPot?.servings])).toEqual([['Kari ayam', 0.5, 0.5]]);
    expect(result.meal.name).toBe('Kari ayam');
    expect(result.pots.map((p) => p.id)).toEqual([KARI]);
    expect(await fridge()).toEqual([0, 0, 4]);
    expect(await left('pot-old')).toBe(4);
  });

  it('adds up a pot listed twice into one item', async () => {
    const { meal } = await actions.logPlate({
      pots: [
        { potId: KARI, servings: 2 },
        { potId: KARI, servings: 2 },
      ],
    });
    expect(meal.items).toHaveLength(1);
    expect(meal.items[0]?.fromPot).toEqual({ potId: KARI, servings: 3 });
    expect(await left(KARI)).toBe(0);
  });

  it('keeps a given Place, and has none without a Home', async () => {
    const there = await actions.logPlate({ pots: [{ potId: KARI, servings: 0.5 }], placeId: DEMO_IDS.places.nasiKandar });
    expect(there.meal.placeId).toBe(DEMO_IDS.places.nasiKandar);
    await db.places.delete(DEMO_IDS.places.home);
    const nowhere = await actions.logPlate({ pots: [{ potId: KARI, servings: 0.5 }] });
    expect(nowhere.meal).not.toHaveProperty('placeId');
  });

  it('saves the extras alone when every pot has run out', async () => {
    await db.pots.update(KARI, { servingsLeft: 0 });
    const result = await actions.logPlate({ pots: [{ potId: KARI, servings: 1 }], extras: [egg(), egg()] });
    expect(result.meal.items.map((i) => i.name)).toEqual(['Telur goreng', 'Telur goreng']);
    expect(new Set(result.meal.items.map((i) => i.id)).size).toBe(2);
    expect(result.pots).toEqual([]);
  });

  it('throws when nothing is left to log, and writes nothing', async () => {
    await db.pots.update(KARI, { servingsLeft: 0 });
    const meals = await db.meals.count();
    await expect(actions.logPlate({ pots: [{ potId: KARI, servings: 1 }] })).rejects.toThrow(RangeError);
    await expect(actions.logPlate({ pots: [] })).rejects.toThrow(RangeError);
    await expect(actions.logPlate({ pots: [{ potId: NASI, servings: 0 }], extras: [] })).rejects.toThrow(RangeError);
    expect(await db.meals.count()).toBe(meals);
    expect(await fridge()).toEqual([0, 4, 4]);
  });

  it('refuses amounts that make no sense before touching any pot', async () => {
    for (const servings of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        actions.logPlate({
          pots: [
            { potId: NASI, servings: 1 },
            { potId: KARI, servings },
          ],
        }),
      ).rejects.toThrow(RangeError);
    }
    expect(await fridge()).toEqual([3, 4, 4]);
  });

  it('undo removes the meal and returns every pot’s servings', async () => {
    const result = await actions.logPlate({
      pots: [
        { potId: KARI, servings: 1 },
        { potId: NASI, servings: 2 },
      ],
      extras: [egg()],
    });
    await result.undo();
    expect(await db.meals.get(result.meal.id)).toBeUndefined();
    expect(await fridge()).toEqual([3, 4, 4]);
    // A second tap returns nothing more.
    await result.undo();
    expect(await fridge()).toEqual([3, 4, 4]);
  });

  it('undo does nothing once the meal was deleted from the diary', async () => {
    await db.pots.update(NASI, { servingsLeft: 3 });
    const result = await actions.logPlate({ pots: [{ potId: NASI, servings: 1 }] });
    await actions.deleteMeal(result.meal.id);
    expect(await left(NASI)).toBe(3);
    await result.undo();
    expect(await left(NASI)).toBe(3);
    expect(await db.meals.get(result.meal.id)).toBeUndefined();
  });
});

describe('delete', () => {
  it('returns every item’s servings, and the undo takes them again', async () => {
    const meal = await plate();
    expect(await fridge()).toEqual([2, 2, 3]);
    const undo = await actions.deleteMeal(meal.id);
    expect(await fridge()).toEqual([3, 4, 4]);
    await undo();
    expect(await stored(meal.id)).toEqual(meal);
    expect(await fridge()).toEqual([2, 2, 3]);
  });

  it('undo takes back only what really went back', async () => {
    const meal = await plate();
    // Nasi has room for 1 more only, and the sayur pot is gone.
    await db.pots.update(NASI, { servingsLeft: 3 });
    await db.pots.delete(SAYUR);
    const undo = await actions.deleteMeal(meal.id);
    expect(await fridge()).toEqual([3, 4, undefined]);
    await undo();
    expect(await fridge()).toEqual([2, 3, undefined]);
  });

  it('returns two lines from the same pot', async () => {
    const meal = await plate();
    await db.meals.put({ ...meal, items: [...meal.items, { ...itemAt(meal, 1), id: 'second-nasi' }] });
    await db.pots.update(NASI, { servingsLeft: 0 });
    const undo = await actions.deleteMeal(meal.id);
    expect(await left(NASI)).toBe(4);
    await undo();
    expect(await left(NASI)).toBe(0);
  });

  it('still returns an old meal-level link’s servings, and undo restores the row as it was', async () => {
    const old = await legacyMeal(1);
    expect(await left(KARI)).toBe(2);
    const undo = await actions.deleteMeal(old.id);
    expect(await left(KARI)).toBe(3);
    await undo();
    expect(await stored(old.id)).toEqual(old);
    expect(await left(KARI)).toBe(2);
  });
});

describe('log again', () => {
  it('takes each item’s servings again, with links only where the pot gave something', async () => {
    const meal = await plate();
    await db.pots.update(NASI, { servingsLeft: 0.5 });
    await db.pots.update(SAYUR, { servingsLeft: 0 });
    const copy = await actions.duplicateMeal(meal.id);
    if (!copy) throw new Error('No copy');
    expect(copy.items.map((i) => i.fromPot)).toEqual([{ potId: KARI, servings: 1 }, { potId: NASI, servings: 0.5 }, undefined, undefined]);
    // What was eaten is unchanged; only the pot gave less.
    expect(copy.items.map((i) => i.quantity)).toEqual([1, 2, 1, 1]);
    expect(copy.items.some((i) => meal.items.some((m) => m.id === i.id))).toBe(false);
    expect(await fridge()).toEqual([1, 0, 0]);
    expect(await stored(meal.id)).toEqual(meal);

    // Deleting the copy returns what the copy took, no more.
    await actions.deleteMeal(copy.id);
    expect(await fridge()).toEqual([2, 0.5, 0]);
  });

  it('takes only from pots in the fridge on the copy’s day', async () => {
    const meal = await plate();
    // Nasi and sayur were cooked on Friday, after the copy's Wednesday.
    const early = await actions.duplicateMeal(meal.id, WEDNESDAY_AT);
    expect(links(early as MealLog)).toEqual([[KARI, 1]]);
    expect(await fridge()).toEqual([1, 2, 3]);
    // Next Wednesday every pot has cleared; deleted pots are skipped too.
    const late = await actions.duplicateMeal(meal.id, NEXT_WEDNESDAY_AT);
    expect(links(late as MealLog)).toEqual([]);
    expect(await fridge()).toEqual([1, 2, 3]);
    await db.pots.delete(NASI);
    const today = await actions.duplicateMeal(meal.id);
    expect(links(today as MealLog)).toEqual([
      [KARI, 1],
      [SAYUR, 1],
    ]);
  });

  it('copies an old meal-level link as an item link, never as a meal-level one', async () => {
    const old = await legacyMeal(1);
    const copy = await actions.duplicateMeal(old.id);
    expect(copy).not.toHaveProperty('fromPot');
    expect(copy?.items[0]?.fromPot).toEqual({ potId: KARI, servings: 1 });
    expect(await left(KARI)).toBe(1);

    await db.pots.update(KARI, { servingsLeft: 0 });
    const empty = await actions.duplicateMeal(old.id);
    expect(empty).not.toHaveProperty('fromPot');
    expect(links(empty as MealLog)).toEqual([]);
    // The source keeps its old shape.
    expect(await stored(old.id)).toEqual(old);
  });
});

describe.each(['saveMeal', 'updateMeal'] as const)('editing with %s', (how) => {
  async function edit(meal: MealLog, items: MealItem[]): Promise<MealLog> {
    if (how === 'saveMeal') return (await actions.saveMeal(editOf(meal, items))).meal;
    const next = await actions.updateMeal(meal.id, { items });
    if (!next) throw new Error('No meal');
    return next;
  }

  it('returns a removed item’s servings', async () => {
    const meal = await plate();
    const next = await edit(
      meal,
      meal.items.filter((i) => i.name !== 'Nasi putih'),
    );
    expect(await fridge()).toEqual([2, 4, 3]);
    expect(links(next)).toEqual([
      [KARI, 1],
      [SAYUR, 1],
    ]);
    expect(await stored(meal.id)).toEqual(next);
  });

  it('returns a swapped item’s servings and gives the new item no link, whatever it carries', async () => {
    const meal = await plate();
    const swapped = egg({ id: 'swapped-in', fromPot: { potId: SAYUR, servings: 1 } });
    const next = await edit(meal, [swapped, ...meal.items.slice(1)]);
    expect(await fridge()).toEqual([3, 2, 3]);
    expect(next.items[0]?.fromPot).toBeUndefined();
  });

  it('moves a changed quantity’s difference, both ways', async () => {
    const meal = await plate();
    const less = await edit(meal, changed(meal, 1, { quantity: 0.5 }));
    expect(less.items[1]?.fromPot).toEqual({ potId: NASI, servings: 0.5 });
    expect(await left(NASI)).toBe(3.5);
    const more = await edit(less, changed(less, 1, { quantity: 3 }));
    expect(more.items[1]?.fromPot).toEqual({ potId: NASI, servings: 3 });
    expect(await left(NASI)).toBe(1);
  });

  it('takes no more than the pot has left', async () => {
    const meal = await plate();
    const next = await edit(meal, changed(meal, 0, { quantity: 6 }));
    expect(next.items[0]?.quantity).toBe(6);
    expect(next.items[0]?.fromPot).toEqual({ potId: KARI, servings: 3 });
    expect(await left(KARI)).toBe(0);
  });

  it('takes nothing more from a pot that isn’t in the fridge on the meal’s day, but still returns to it', async () => {
    const meal = await plate();
    await db.pots.update(NASI, { expiresOn: '2026-10-15' });
    const more = await edit(meal, changed(meal, 1, { quantity: 3 }));
    expect(more.items[1]?.fromPot).toEqual({ potId: NASI, servings: 2 });
    expect(await left(NASI)).toBe(2);
    const less = await edit(more, changed(more, 1, { quantity: 1 }));
    // 3 → 1 takes 2 off the link of 2: nothing of this line is the pot's any more.
    expect(less.items[1]?.fromPot).toBeUndefined();
    expect(await left(NASI)).toBe(4);
  });

  it('moves the difference on a link that’s less than the quantity', async () => {
    const meal = await plate();
    // Logged again from a low pot: 2 eaten, 1.5 from the pot.
    const partial: MealLog = { ...meal, items: changed(meal, 1, { fromPot: { potId: NASI, servings: 1.5 } }) };
    await db.meals.put(partial);
    const same = await edit(partial, changed(partial, 3, { quantity: 2 }));
    expect(same.items[1]?.fromPot).toEqual({ potId: NASI, servings: 1.5 });
    expect(await left(NASI)).toBe(2);
    const less = await edit(same, changed(same, 1, { quantity: 1 }));
    expect(less.items[1]?.fromPot).toEqual({ potId: NASI, servings: 0.5 });
    expect(await left(NASI)).toBe(3);
    const gone = await edit(less, changed(less, 1, { quantity: 0.25 }));
    expect(gone.items[1]?.fromPot).toBeUndefined();
    expect(await left(NASI)).toBe(3.5);
  });

  it('trusts the stored links, not the ones the edit brings', async () => {
    const meal = await plate();
    const forged = [
      { ...itemAt(meal, 0), fromPot: { potId: NASI, servings: 4 } },
      withoutPotLink(itemAt(meal, 1)),
      { ...itemAt(meal, 2), fromPot: { potId: SAYUR, servings: 99 } },
      { ...itemAt(meal, 3), fromPot: { potId: KARI, servings: 1 } },
    ];
    const next = await edit(meal, forged);
    expect(next.items.map((i) => i.fromPot)).toEqual(meal.items.map((i) => i.fromPot));
    expect(await fridge()).toEqual([2, 2, 3]);
  });

  it('gives a second item with the same id no link', async () => {
    const meal = await plate();
    const next = await edit(meal, [...meal.items, itemAt(meal, 1)]);
    expect(next.items.at(-1)?.fromPot).toBeUndefined();
    expect(links(next)).toEqual(links(meal));
    expect(await fridge()).toEqual([2, 2, 3]);
  });

  it('lets one line hand servings to another from the same pot', async () => {
    const meal = await plate();
    const two: MealLog = {
      ...meal,
      items: [...meal.items, { ...itemAt(meal, 1), id: 'second-nasi', quantity: 1, fromPot: { potId: NASI, servings: 1 } }],
    };
    await db.meals.put(two);
    await db.pots.update(NASI, { servingsLeft: 0 });
    // The first line asks for more and is listed before the one that gives it up.
    const next = await edit(two, [{ ...itemAt(two, 1), quantity: 3 }]);
    expect(next.items[0]?.fromPot).toEqual({ potId: NASI, servings: 3 });
    expect(await left(NASI)).toBe(0);
  });

  it('ignores a deleted pot', async () => {
    const meal = await plate();
    await db.pots.delete(NASI);
    await db.pots.delete(SAYUR);
    const next = await edit(meal, changed(meal, 1, { quantity: 3 }).filter((i) => i.name !== 'Sayur lodeh'));
    expect(next.items[1]?.fromPot).toEqual({ potId: NASI, servings: 2 });
    expect(await db.pots.get(NASI)).toBeUndefined();
    expect(await db.pots.get(SAYUR)).toBeUndefined();
    expect(await left(KARI)).toBe(2);
  });

  it('doesn’t leave float dust in a pot', async () => {
    const meal = await plate();
    const a = await edit(meal, changed(meal, 1, { quantity: 2.1 }));
    const b = await edit(a, changed(a, 1, { quantity: 2.4 }));
    const c = await edit(b, changed(b, 1, { quantity: 4 }));
    expect(c.items[1]?.fromPot?.servings).toBe(4);
    expect(await left(NASI)).toBe(0);
  });

  it('moves an old meal-level link onto its item', async () => {
    const old = await legacyMeal(1);
    // As the review screen sends it: the stored items, which carry no link.
    const next = await edit(old, [...old.items, egg()]);
    expect(next).not.toHaveProperty('fromPot');
    expect(next.items.map((i) => i.fromPot)).toEqual([{ potId: KARI, servings: 1 }, undefined]);
    expect(await left(KARI)).toBe(2);
    await actions.deleteMeal(old.id);
    expect(await left(KARI)).toBe(3);
  });

  it('returns an old link’s servings when its item is removed', async () => {
    const old = await legacyMeal(1);
    const next = await edit(old, [egg()]);
    expect(next).not.toHaveProperty('fromPot');
    expect(links(next)).toEqual([]);
    expect(await left(KARI)).toBe(3);
  });

  it('changes an old link with its item’s quantity', async () => {
    const old = await legacyMeal(1);
    const next = await edit(old, changed(old, 0, { quantity: 2 }));
    expect(next.items[0]?.fromPot).toEqual({ potId: KARI, servings: 2 });
    expect(await left(KARI)).toBe(1);
  });
});

describe('edit details', () => {
  it('updateMeal moves an old link even when the items aren’t part of the patch', async () => {
    const old = await legacyMeal(1);
    const next = await actions.updateMeal(old.id, { name: 'Dinner' });
    expect(next).not.toHaveProperty('fromPot');
    expect(next?.items[0]?.fromPot).toEqual({ potId: KARI, servings: 1 });
    expect(await left(KARI)).toBe(2);
  });

  it('updateMeal leaves the pots alone when the edit is refused', async () => {
    const meal = await plate();
    await expect(actions.updateMeal(meal.id, { items: [] })).rejects.toThrow(RangeError);
    expect(await fridge()).toEqual([2, 2, 3]);
    expect(await stored(meal.id)).toEqual(meal);
  });

  it('judges "in the fridge" by the day the edit moves the meal to', async () => {
    const meal = await plate();
    const next = await actions.saveMeal(editOf(meal, changed(meal, 0, { quantity: 2 }), { eatenAt: NEXT_WEDNESDAY_AT }));
    expect(next.meal.items[0]?.fromPot).toEqual({ potId: KARI, servings: 1 });
    expect(await left(KARI)).toBe(2);
  });

  it('undo reverses the pot changes exactly', async () => {
    const meal = await plate();
    // Sayur has no room, so removing its line returns nothing; kari can only give 2 more.
    await db.pots.update(SAYUR, { servingsLeft: 4 });
    const items = changed(meal, 0, { quantity: 5 })
      .filter((i) => i.name !== 'Sayur lodeh')
      .map((i) => (i.name === 'Nasi putih' ? { ...i, quantity: 0.5 } : i));
    const { undo } = await actions.saveMeal(editOf(meal, items));
    expect(await fridge()).toEqual([0, 3.5, 4]);
    await undo();
    expect(await stored(meal.id)).toEqual(meal);
    expect(await fridge()).toEqual([2, 2, 4]);
  });

  it('undo of an edit that emptied a pot into two lines goes back through the same counts', async () => {
    const meal = await plate();
    const two: MealLog = {
      ...meal,
      items: [...meal.items, { ...itemAt(meal, 1), id: 'second-nasi', quantity: 2, fromPot: { potId: NASI, servings: 2 } }],
    };
    await db.meals.put(two);
    await db.pots.update(NASI, { servingsLeft: 0 });
    const { undo } = await actions.saveMeal(editOf(two, [{ ...itemAt(two, 1), quantity: 4 }]));
    expect(await left(NASI)).toBe(0);
    await undo();
    expect(await left(NASI)).toBe(0);
    expect(await stored(two.id)).toEqual(two);
  });

  it('undo restores an old meal-level link exactly', async () => {
    const old = await legacyMeal(1);
    const { undo } = await actions.saveMeal(editOf(old, [egg()]));
    expect(await left(KARI)).toBe(3);
    await undo();
    expect(await stored(old.id)).toEqual(old);
    expect(await left(KARI)).toBe(2);
  });

  it('undo doesn’t bring back a pot meal deleted since the edit', async () => {
    const meal = await plate();
    const { undo } = await actions.saveMeal(editOf(meal, changed(meal, 1, { quantity: 1 })));
    await actions.deleteMeal(meal.id);
    expect(await fridge()).toEqual([3, 4, 4]);
    await undo();
    expect(await db.meals.get(meal.id)).toBeUndefined();
    expect(await fridge()).toEqual([3, 4, 4]);
  });
});

describe('new meals never take a link from a draft', () => {
  const draft = (items: MealItem[], meta: Partial<ReviewDraft['meta']> = {}): ReviewDraft => ({
    flow: 'text',
    title: 'Check your meal',
    items,
    meta: { method: 'text', eatenAt: DINNER_AT, ...meta },
  });

  it('strips it, so deleting that meal returns nothing', async () => {
    const { meal, undo } = await actions.saveMeal(draft([egg({ fromPot: { potId: KARI, servings: 2 } })]));
    expect(meal.items[0]).not.toHaveProperty('fromPot');
    expect((await stored(meal.id)).items[0]).not.toHaveProperty('fromPot');
    await db.pots.update(KARI, { servingsLeft: 1 });
    await actions.deleteMeal(meal.id);
    expect(await left(KARI)).toBe(1);
    await undo();
    expect(await left(KARI)).toBe(1);
  });

  it('strips it when the meal being edited was deleted meanwhile', async () => {
    const meal = await plate();
    await actions.deleteMeal(meal.id);
    const saved = await actions.saveMeal(editOf(meal, meal.items));
    expect(saved.meal.id).toBe(meal.id);
    expect(links(saved.meal)).toEqual([]);
    expect(await fridge()).toEqual([3, 4, 4]);
  });
});

describe('copies carry no pot link', () => {
  const noLinks = (items: readonly MealItem[]) => {
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item).not.toHaveProperty('fromPot');
  };

  it('freshItems (a new log from saved items)', async () => {
    const meal = await plate();
    noLinks(freshItems(meal.items));
    expect(meal.items[0]?.fromPot).toBeDefined();
  });

  it('every way of making a Usual from a three-pot plate', async () => {
    const meal = await plate();
    noLinks((await saveUsualFromMeal(db, meal)).usual.items);
    noLinks((await createUsualFromMealIn(db, meal.id)).usual.items);
    noLinks((await saveSuggestedUsualIn(db, { meal, times: 3 })).usual.items);
    const saved = await saveMealAsUsualIn(db, (await actions.logPlate({ pots: [{ potId: NASI, servings: 1 }] })).meal.id);
    expect(saved.created).toBe(true);
    noLinks(saved.usual.items);
    for (const usual of await db.usuals.toArray()) noLinks(usual.items);
  });

  it('a Usual created or edited with linked items', async () => {
    const meal = await plate();
    const { usual } = await createUsualIn(db, { name: 'Plate', items: meal.items });
    noLinks((await db.usuals.get(usual.id))?.items ?? []);
    await editUsualIn(db, usual.id, { items: meal.items.slice(0, 2) });
    noLinks((await db.usuals.get(usual.id))?.items ?? []);
  });

  it('an old meal-level link doesn’t reach a Usual', async () => {
    const old = await legacyMeal(1);
    const { usual } = await saveUsualFromMeal(db, old);
    expect(usual).not.toHaveProperty('fromPot');
    noLinks(usual.items);
  });

  it('a past order at a Place', async () => {
    // Eaten twice, so it shows as a past order.
    await plate();
    await plate();
    const orders = await listPlaceOrders(db, DEMO_IDS.places.home, 20);
    const order = orders.find((o) => o.name.startsWith('Kari ayam, nasi putih'));
    expect(order?.method).toBe('placeOrder');
    noLinks(order?.items ?? []);
  });
});
