// @vitest-environment node
import { createDb, type KiraMakanDb } from '@/db/db';
import { setDemoClock } from '@/domain/clock';
import type { Profile } from '@/domain/types';
import {
  CookSaveError,
  addNotInListFoodIn,
  addPhotoIn,
  addTypedRowsIn,
  answerDuplicateIn,
  chooseCookedWeightIn,
  confirmRowWeightIn,
  createCookFromRecipeIn,
  createCookIn,
  discardCookIn,
  editRowIn,
  ignoreFoodIn,
  listOpenCooksIn,
  movePhotoIn,
  moveRowIn,
  readCookIn,
  removePhotoIn,
  removeRowIn,
  renameCookIn,
  retryPhotoIn,
  saveCookAsPotIn,
  setOilAnswerIn,
  setRowGramsIn,
  setRowKcalIn,
  setRowPackChoiceIn,
  setServingsIn,
  setWaterAnswerIn,
  splitRowIn,
  touchCookIn,
  typeInsteadIn,
} from './cooks';
import { cookTotal } from './ingredients';
import { photoPrepared } from './photos';
import { cookBlockers, cookSaveProblem, defaultCookName, manualServingsAllowed, pendingNotInList, potPhotoOf } from './state';
import type { CookDraft, CookIngredient, CookPhoto, CookPotEstimate } from './types';

/** Fri 16 Oct 2026, 7pm in Kuala Lumpur. */
const NOW = '2026-10-16T11:00:00.000Z';
const TODAY = '2026-10-16';

const PROFILE = { id: 'me', timeZone: 'Asia/Kuala_Lumpur', rolloverHour: 5 } as Profile;

let db: KiraMakanDb;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  db = createDb(`cooks-${crypto.randomUUID()}`);
  await db.profile.put(PROFILE);
});

afterEach(async () => {
  setDemoClock(false);
  vi.useRealTimers();
  await db.delete();
});

const jpeg = (text: string) => new Blob([text], { type: 'image/jpeg' });
const prepare = async (file: Blob) => ({ blob: jpeg(`small:${await file.text()}`), thumb: jpeg('thumb') });

async function cookOf(id: string): Promise<CookDraft> {
  const cook = await db.cooks.get(id);
  if (!cook) throw new Error(`No cook ${id}`);
  return cook;
}

/** A cook with something in it. */
async function started(text = '900 g ayam'): Promise<CookDraft> {
  const cook = await createCookIn(db);
  await addTypedRowsIn(db, cook.id, text);
  return cookOf(cook.id);
}

async function rowsOf(id: string): Promise<CookIngredient[]> {
  return (await cookOf(id)).ingredients;
}

/** A weight-based row as a photo would give it. */
async function addWeighed(cookId: string, patch: Partial<CookIngredient> = {}): Promise<CookIngredient> {
  const row: CookIngredient = {
    id: crypto.randomUUID(),
    name: 'Daging',
    amount: '900 g',
    macros: { kcal: 1800, proteinG: 180, carbsG: 0, fatG: 120 },
    source: 'aiGuess',
    grams: 900,
    gramsFrom: 'eye',
    per100g: { kcal: 200, proteinG: 20, carbsG: 0, fatG: 120 / 9 },
    group: 'meat',
    ...patch,
  };
  const cook = await cookOf(cookId);
  await db.cooks.put({ ...cook, ingredients: [...cook.ingredients, row] });
  return row;
}

async function photo(cookId: string, kind: 'ingredient' | 'pot' = 'ingredient', patch: Partial<CookPhoto> = {}): Promise<string> {
  const id = await addPhotoIn(db, cookId, jpeg('raw'), kind, { prepare });
  if (!id) throw new Error('No photo');
  if (Object.keys(patch).length > 0) await db.cookPhotos.update(id, patch);
  return id;
}

function estimate(photoId: string, patch: Partial<CookPotEstimate> = {}): CookPotEstimate {
  return {
    photoId,
    takenAt: NOW,
    isCookedFood: true,
    dishName: 'Rendang',
    cookedGrams: { low: 1100, likely: 1200, high: 1300 },
    servingGrams: 200,
    basis: 'The pan and the ladle.',
    notInList: [],
    confidence: 'medium',
    ...patch,
  };
}

/** A pot photo already read: its estimate and 6 servings on the cook. */
async function potRead(cookId: string, patch: Partial<CookPotEstimate> = {}): Promise<string> {
  const id = await photo(cookId, 'pot', { status: 'done' });
  await db.cooks.update(cookId, { potEstimate: estimate(id, patch), servings: 6 });
  return id;
}

describe('creating a cook', () => {
  it('makes "New dish", saved at once', async () => {
    const cook = await createCookIn(db);
    expect(cook).toEqual({ id: cook.id, name: 'New dish', nameFrom: 'default', startedAt: NOW, updatedAt: NOW, ingredients: [] });
    expect(await db.cooks.get(cook.id)).toEqual(cook);
  });

  it('picks an empty cook up again instead of piling up blanks, even when asked twice at once', async () => {
    const [a, b] = await Promise.all([createCookIn(db), createCookIn(db)]);
    expect(a.id).toBe(b.id);
    vi.setSystemTime(new Date('2026-10-20T11:00:00.000Z'));
    const later = await createCookIn(db);
    expect(later.id).toBe(a.id);
    // It starts today, not the day the blank was made.
    expect(later.startedAt).toBe('2026-10-20T11:00:00.000Z');
    expect(await db.cooks.count()).toBe(1);
  });

  it('numbers the next ones', async () => {
    const first = await started();
    const second = await createCookIn(db);
    expect(second.name).toBe('New dish 2');
    await addTypedRowsIn(db, second.id, 'garam');
    expect((await createCookIn(db)).name).toBe('New dish 3');
    expect(first.name).toBe('New dish');
    expect(defaultCookName(['new dish', 'New dish 3'])).toBe('New dish 2');
  });

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['a name of your own', (id) => renameCookIn(db, id, 'Kari')],
    ['a row', (id) => addTypedRowsIn(db, id, 'ayam')],
    ['a photo', (id) => photo(id)],
    ['the oil answer, even "none"', (id) => setOilAnswerIn(db, id, 0)],
    ['the water answer', (id) => setWaterAnswerIn(db, id, 'none')],
    ['servings', (id) => setServingsIn(db, id, 4)],
  ])('doesn’t count a cook with %s as empty', async (_what, change) => {
    const cook = await createCookIn(db);
    expect(await listOpenCooksIn(db)).toEqual([]);
    await change(cook.id);
    expect((await listOpenCooksIn(db)).map((c) => c.id)).toEqual([cook.id]);
    expect((await createCookIn(db)).id).not.toBe(cook.id);
  });
});

describe('open cooks', () => {
  it('lists the one used last first, a visit included', async () => {
    const a = await started();
    const b = await started();
    expect((await listOpenCooksIn(db)).map((c) => c.id)).toEqual([b.id, a.id]);
    expect(await touchCookIn(db, a.id)).toBe(true);
    expect((await listOpenCooksIn(db)).map((c) => c.id)).toEqual([a.id, b.id]);
    expect(await touchCookIn(db, 'gone')).toBe(false);
  });

  it('keeps an order on the pinned demo clock', async () => {
    setDemoClock(true);
    const a = await started();
    const b = await started();
    await touchCookIn(db, a.id);
    expect((await listOpenCooksIn(db)).map((c) => c.id)).toEqual([a.id, b.id]);
  });

  it('reads a cook with its photos oldest first', async () => {
    const cook = await createCookIn(db);
    const first = await photo(cook.id);
    const second = await photo(cook.id);
    expect((await readCookIn(db, cook.id))?.photos.map((p) => p.id)).toEqual([first, second]);
    expect(await readCookIn(db, 'gone')).toBeUndefined();
  });
});

describe('the name', () => {
  it('is yours once you type one, and a default again when you clear it', async () => {
    const cook = await createCookIn(db);
    await renameCookIn(db, cook.id, '  Ayam   masak merah ');
    expect(await cookOf(cook.id)).toMatchObject({ name: 'Ayam masak merah', nameFrom: 'user' });
    await renameCookIn(db, cook.id, '  ');
    expect(await cookOf(cook.id)).toMatchObject({ name: 'New dish', nameFrom: 'default' });
  });

  it('doesn’t become yours by being left alone', async () => {
    const cook = await createCookIn(db);
    await renameCookIn(db, cook.id, 'New dish');
    await renameCookIn(db, cook.id, '');
    expect(await cookOf(cook.id)).toEqual(cook);
  });

  it('is clipped to 80 characters', async () => {
    const cook = await createCookIn(db);
    await renameCookIn(db, cook.id, 'x'.repeat(200));
    expect((await cookOf(cook.id)).name).toHaveLength(80);
  });
});

describe('rows', () => {
  it('adds typed rows with new ids, and nothing to a cook that has gone', async () => {
    const cook = await createCookIn(db);
    const added = await addTypedRowsIn(db, cook.id, '500 g ayam, 1 tin santan');
    expect(added.map((r) => r.name)).toEqual(['Ayam', 'Santan']);
    expect(new Set(added.map((r) => r.id)).size).toBe(2);
    expect(await rowsOf(cook.id)).toEqual(added);
    expect(await addTypedRowsIn(db, cook.id, '  ')).toEqual([]);
    expect(await addTypedRowsIn(db, 'gone', 'ayam')).toEqual([]);
    expect(await db.cooks.count()).toBe(1);
  });

  it('changes a weight, offline, and undoes it', async () => {
    const cook = await createCookIn(db);
    const row = await addWeighed(cook.id);
    const undo = await setRowGramsIn(db, cook.id, row.id, 450);
    expect(cookTotal(await cookOf(cook.id)).kcal).toBe(900);
    await undo?.();
    expect(await rowsOf(cook.id)).toEqual([row]);
  });

  it('keeps a kcal correction through a weight change', async () => {
    const cook = await createCookIn(db);
    const row = await addWeighed(cook.id);
    await setRowKcalIn(db, cook.id, row.id, 1500);
    await setRowGramsIn(db, cook.id, row.id, 1800);
    expect((await rowsOf(cook.id))[0]).toMatchObject({ source: 'yourCorrection', macros: { kcal: 3000 } });
  });

  it('confirms a weight judged by eye', async () => {
    const cook = await createCookIn(db);
    const row = await addWeighed(cook.id);
    await confirmRowWeightIn(db, cook.id, row.id);
    expect((await rowsOf(cook.id))[0]).toMatchObject({ gramsFrom: 'typed', grams: 900 });
  });

  it('refuses a bad weight and leaves the cook alone', async () => {
    const cook = await createCookIn(db);
    const row = await addWeighed(cook.id);
    const before = await cookOf(cook.id);
    await expect(setRowGramsIn(db, cook.id, row.id, -1)).rejects.toThrow(RangeError);
    expect(await cookOf(cook.id)).toEqual(before);
  });

  it('edits through the row editor, and undo leaves a later change alone', async () => {
    const cook = await createCookIn(db);
    const row = await addWeighed(cook.id);
    const undo = await editRowIn(db, cook.id, row.id, { name: 'Daging lembu', amount: '500 g' });
    expect((await rowsOf(cook.id))[0]).toMatchObject({ name: 'Daging lembu', grams: 500 });
    await setRowGramsIn(db, cook.id, row.id, 100);
    await undo?.();
    expect((await rowsOf(cook.id))[0]?.grams).toBe(100);
  });

  it('does nothing for a row or cook that has gone', async () => {
    const cook = await started();
    expect(await removeRowIn(db, cook.id, 'gone')).toBeUndefined();
    expect(await setRowGramsIn(db, 'gone', 'gone', 3)).toBeUndefined();
    expect(await cookOf(cook.id)).toEqual(cook);
  });

  it('removes a row and puts it back where it was, with the question it took along', async () => {
    const cook = await createCookIn(db);
    const first = await addWeighed(cook.id);
    const second = await addWeighed(cook.id, { name: 'Daging 2', duplicateOf: first.id });
    const undo = await removeRowIn(db, cook.id, first.id);
    expect(await rowsOf(cook.id)).toEqual([{ ...second, duplicateOf: undefined }]);
    await undo?.();
    expect(await rowsOf(cook.id)).toEqual([first, second]);
    // A second undo adds nothing.
    await undo?.();
    expect(await rowsOf(cook.id)).toHaveLength(2);
  });

  it('undo after the cook is discarded brings nothing back', async () => {
    const cook = await started();
    const undo = await removeRowIn(db, cook.id, cook.ingredients[0]!.id);
    await discardCookIn(db, cook.id);
    await undo?.();
    expect(await db.cooks.count()).toBe(0);
  });

  it.each(['same', 'more'] as const)('answers "Same one, or more?" with %s, and undoes it', async (answer) => {
    const cook = await createCookIn(db);
    const first = await addWeighed(cook.id);
    const second = await addWeighed(cook.id, { duplicateOf: first.id });
    const undo = await answerDuplicateIn(db, cook.id, second.id, answer);
    expect(await rowsOf(cook.id)).toHaveLength(answer === 'same' ? 1 : 2);
    expect((await rowsOf(cook.id))[1]?.duplicateOf).toBeUndefined();
    await undo?.();
    expect(await rowsOf(cook.id)).toEqual([first, second]);
    expect(await answerDuplicateIn(db, cook.id, first.id, 'same')).toBeUndefined();
  });
});

describe('an oil row that arrives after the oil answer', () => {
  it('is asked about again when typed, so the same oil isn’t counted twice', async () => {
    const cook = await started();
    await setOilAnswerIn(db, cook.id, 2);
    await addTypedRowsIn(db, cook.id, '2 sudu minyak');
    const after = await cookOf(cook.id);
    expect(after).not.toHaveProperty('oilTbsp');
    expect(cookTotal(after).kcal).toBe(cook.ingredients[0]!.macros.kcal + 240);
    expect(cookSaveProblem(after, [])).toEqual({ code: 'oilUnanswered' });
  });

  it('is asked about again when typed instead of a photo, or added for the pot photo', async () => {
    const cook = await started();
    await setOilAnswerIn(db, cook.id, 1);
    await typeInsteadIn(db, await photo(cook.id, 'ingredient', { status: 'failed' }), '1 sudu minyak');
    expect(await cookOf(cook.id)).not.toHaveProperty('oilTbsp');
    await setOilAnswerIn(db, cook.id, 1);
    await addNotInListFoodIn(db, cook.id, 'ghee', '1 tbsp');
    expect(await cookOf(cook.id)).not.toHaveProperty('oilTbsp');
  });

  it('is asked about again in the dish it moves to, and Undo brings that answer back', async () => {
    const from = await started('2 sudu minyak, 500 g ayam');
    const to = await started('1 kg kentang');
    await setOilAnswerIn(db, to.id, 4);
    await setOilAnswerIn(db, from.id, 1);
    const oil = from.ingredients.find((row) => row.isOil)!;
    const undoMove = await moveRowIn(db, from.id, oil.id, to.id);
    expect(await cookOf(to.id)).not.toHaveProperty('oilTbsp');
    // The dish it left keeps its own answer.
    expect((await cookOf(from.id)).oilTbsp).toBe(1);
    await undoMove?.();
    expect((await cookOf(to.id)).oilTbsp).toBe(4);

    const undoSplit = await splitRowIn(db, from.id, oil.id, [
      { cookId: from.id, share: 13.5 },
      { cookId: to.id, share: 13.5 },
    ]);
    expect(await cookOf(to.id)).not.toHaveProperty('oilTbsp');
    await setOilAnswerIn(db, to.id, 0);
    await undoSplit?.();
    // An answer given since stands.
    expect((await cookOf(to.id)).oilTbsp).toBe(0);
  });
});

describe('a rough guess', () => {
  it('stays marked in the saved pot and when it is cooked again', async () => {
    const cook = await started('500 g mutton');
    await renameCookIn(db, cook.id, 'Kari');
    await setOilAnswerIn(db, cook.id, 0);
    const pot = await saveCookAsPotIn(db, cook.id, { servings: 4 });
    expect(pot?.ingredients[0]).toMatchObject({ roughGuess: true });
    const again = await createCookFromRecipeIn(db, pot!.id);
    expect(again.ingredients[0]).toMatchObject({ roughGuess: true });
  });
});

describe('Move to and Split between pots', () => {
  it('shares an unanswered pack between pots, and a pack chip takes from each share', async () => {
    const a = await createCookIn(db);
    const row = await addWeighed(a.id, { amount: '', grams: undefined, gramsFrom: undefined, packGrams: 900, packFrom: 'eye' });
    const b = await started('1 kg kentang');
    await splitRowIn(db, a.id, row.id, [
      { cookId: a.id, share: 0.8 },
      { cookId: b.id, share: 0.2 },
    ]);
    const mine = (await rowsOf(a.id))[0]!;
    const theirs = (await rowsOf(b.id))[1]!;
    expect([mine.packGrams, theirs.packGrams]).toEqual([720, 180]);
    await setRowPackChoiceIn(db, a.id, mine.id, 'all');
    await setRowPackChoiceIn(db, b.id, theirs.id, 'all');
    expect((await rowsOf(a.id))[0]).toMatchObject({ grams: 720, gramsFrom: 'eye' });
    expect((await rowsOf(b.id))[1]).toMatchObject({ grams: 180, gramsFrom: 'eye' });
  });

  it('moves a row as it is, keeps the cook you’re on in front, and undoes', async () => {
    const from = await createCookIn(db);
    const first = await addWeighed(from.id);
    const row = await addWeighed(from.id, { name: 'Santan', duplicateOf: first.id, photoId: 'p1' });
    const to = await started('1 kg kentang');
    const undo = await moveRowIn(db, from.id, row.id, to.id);
    expect(await rowsOf(from.id)).toEqual([first]);
    const [, moved] = await rowsOf(to.id);
    expect(moved).toEqual({ ...row, id: expect.any(String), duplicateOf: undefined });
    expect((await listOpenCooksIn(db))[0]?.id).toBe(from.id);

    await undo?.();
    expect(await rowsOf(from.id)).toEqual([first, row]);
    expect(await rowsOf(to.id)).toHaveLength(1);
  });

  it('changes nothing when the other pot has gone', async () => {
    const from = await started();
    expect(await moveRowIn(db, from.id, from.ingredients[0]!.id, 'gone')).toBeUndefined();
    expect(await moveRowIn(db, from.id, from.ingredients[0]!.id, from.id)).toBeUndefined();
    expect(await cookOf(from.id)).toEqual(from);
  });

  it('splits a weight between pots, adding up to the original', async () => {
    const a = await createCookIn(db);
    const row = await addWeighed(a.id);
    const b = await started('garam');
    const c = await started('air');
    const undo = await splitRowIn(db, a.id, row.id, [
      { cookId: a.id, share: 500 },
      { cookId: b.id, share: 300 },
      { cookId: c.id, share: 100 },
    ]);
    const parts = [(await rowsOf(a.id))[0], (await rowsOf(b.id))[1], (await rowsOf(c.id))[1]];
    expect(parts.map((p) => p?.grams)).toEqual([500, 300, 100]);
    expect(parts.map((p) => p?.macros.kcal)).toEqual([1000, 600, 200]);
    expect(parts[0]?.id).toBe(row.id);
    expect(new Set(parts.map((p) => p?.id)).size).toBe(3);

    await undo?.();
    expect(await rowsOf(a.id)).toEqual([row]);
    expect(await rowsOf(b.id)).toHaveLength(1);
    expect(await rowsOf(c.id)).toHaveLength(1);
  });

  it('can give none of it to the pot you’re on', async () => {
    const a = await createCookIn(db);
    const row = await addWeighed(a.id);
    const b = await started('garam');
    const c = await started('air');
    const undo = await splitRowIn(db, a.id, row.id, [
      { cookId: a.id, share: 0 },
      { cookId: b.id, share: 450 },
      { cookId: c.id, share: 450 },
    ]);
    expect(await rowsOf(a.id)).toEqual([]);
    await undo?.();
    expect(await rowsOf(a.id)).toEqual([row]);
  });

  it('refuses shares that don’t add up, or a pot twice, and changes nothing', async () => {
    const a = await createCookIn(db);
    const row = await addWeighed(a.id);
    const b = await started('garam');
    const before = await db.cooks.toArray();
    await expect(splitRowIn(db, a.id, row.id, [{ cookId: a.id, share: 500 }, { cookId: b.id, share: 500 }])).rejects.toThrow(RangeError);
    await expect(splitRowIn(db, a.id, row.id, [{ cookId: b.id, share: 450 }, { cookId: b.id, share: 450 }])).rejects.toThrow(RangeError);
    await expect(splitRowIn(db, a.id, row.id, [])).rejects.toThrow(RangeError);
    expect(await db.cooks.toArray()).toEqual(before);
  });

  it('doesn’t undo a split once a part has changed or its pot has gone', async () => {
    const a = await createCookIn(db);
    const row = await addWeighed(a.id);
    const b = await started('garam');
    const undo = await splitRowIn(db, a.id, row.id, [{ cookId: a.id, share: 600 }, { cookId: b.id, share: 300 }]);
    await discardCookIn(db, b.id);
    await undo?.();
    // Restoring 900 g could count the other pot's 300 g twice.
    expect((await rowsOf(a.id))[0]?.grams).toBe(600);
  });
});

describe('the check and servings', () => {
  it('keeps the oil and water answers, and can unanswer them', async () => {
    const cook = await started();
    await setOilAnswerIn(db, cook.id, 2);
    await setWaterAnswerIn(db, cook.id, 'cups');
    expect(await cookOf(cook.id)).toMatchObject({ oilTbsp: 2, water: 'cups' });
    await setOilAnswerIn(db, cook.id, undefined);
    await setWaterAnswerIn(db, cook.id, undefined);
    expect(await cookOf(cook.id)).not.toHaveProperty('oilTbsp');
    expect(await cookOf(cook.id)).not.toHaveProperty('water');
    for (const bad of [-1, 51, Number.NaN]) await expect(setOilAnswerIn(db, cook.id, bad)).rejects.toThrow(RangeError);
  });

  it('sets servings within 1–30 without ever changing the total', async () => {
    const cook = await started();
    const total = cookTotal(cook);
    for (const [asked, kept] of [[5.4, 5], [0, 1], [99, 30]] as const) {
      await setServingsIn(db, cook.id, asked);
      expect((await cookOf(cook.id)).servings).toBe(kept);
      expect(cookTotal(await cookOf(cook.id))).toEqual(total);
    }
    await expect(setServingsIn(db, cook.id, Number.NaN)).rejects.toThrow(RangeError);
    expect(await cookOf(cook.id)).not.toHaveProperty('weightChoice');
  });

  it('leaves the servings alone when ingredients change', async () => {
    const cook = await createCookIn(db);
    const row = await addWeighed(cook.id);
    await potRead(cook.id);
    await setRowGramsIn(db, cook.id, row.id, 2000);
    await addTypedRowsIn(db, cook.id, '1 kg kentang');
    expect((await cookOf(cook.id)).servings).toBe(6);
  });

  it('takes the photo’s or the ingredients’ weight', async () => {
    const cook = await createCookIn(db);
    await addWeighed(cook.id);
    await setWaterAnswerIn(db, cook.id, 'none');
    await potRead(cook.id, { cookedGrams: { low: 1800, likely: 2000, high: 2200 } });
    expect(await chooseCookedWeightIn(db, cook.id, 'ingredients')).toBe(true);
    // The middle of 585–765 g ÷ 200 g.
    expect(await cookOf(cook.id)).toMatchObject({ servings: 3, weightChoice: 'ingredients' });
    await setServingsIn(db, cook.id, 4);
    expect(await cookOf(cook.id)).toMatchObject({ servings: 4, weightChoice: 'ingredients' });
    expect(await chooseCookedWeightIn(db, cook.id, 'photo')).toBe(true);
    expect(await cookOf(cook.id)).toMatchObject({ servings: 10, weightChoice: 'photo' });
  });

  it('can’t take a weight that isn’t there', async () => {
    const cook = await started('1 tin santan');
    expect(await chooseCookedWeightIn(db, cook.id, 'photo')).toBe(false);
    await potRead(cook.id);
    expect(await chooseCookedWeightIn(db, cook.id, 'ingredients')).toBe(false);
    await setServingsIn(db, cook.id, 5);
    expect(await cookOf(cook.id)).toMatchObject({ servings: 5, weightChoice: 'manual' });
  });

  it('adds or ignores a food the pot photo saw, keeping the servings', async () => {
    const cook = await started();
    await potRead(cook.id, { notInList: ['potatoes', 'Daun kari', 'daun kari', 'ayam'] });
    expect(pendingNotInList(await cookOf(cook.id))).toEqual(['potatoes', 'Daun kari']);
    const total = cookTotal(await cookOf(cook.id)).kcal;
    const added = await addNotInListFoodIn(db, cook.id, 'potatoes', '3');
    expect(added).toMatchObject([{ name: 'Kentang', amount: '3 biji' }]);
    await ignoreFoodIn(db, cook.id, 'Daun kari');
    await ignoreFoodIn(db, cook.id, 'daun kari');
    const after = await cookOf(cook.id);
    expect(pendingNotInList(after)).toEqual([]);
    expect(after.ignoredFoods).toEqual(['potatoes', 'Daun kari']);
    expect(after.servings).toBe(6);
    expect(cookTotal(after).kcal).toBeGreaterThan(total);
  });
});

describe('photos', () => {
  it('stores the camera’s file before shrinking it', async () => {
    const cook = await createCookIn(db);
    let during: { text: string; status: string } | undefined;
    let waited = false;
    const id = await addPhotoIn(db, cook.id, jpeg('camera'), 'ingredient', {
      prepare: async (file) => {
        const [stored] = await db.cookPhotos.toArray();
        during = { text: await stored!.blob.text(), status: stored!.status };
        void photoPrepared(stored!.id).then(() => (waited = true));
        await Promise.resolve();
        expect(waited).toBe(false);
        return prepare(file);
      },
    });
    expect(during).toEqual({ text: 'camera', status: 'waiting' });
    const stored = await db.cookPhotos.get(id!);
    expect(await stored?.blob.text()).toBe('small:camera');
    expect(await stored?.thumb.text()).toBe('thumb');
    await photoPrepared(id!);
    expect(waited).toBe(true);
  });

  it('keeps the camera’s file when shrinking fails', async () => {
    const cook = await createCookIn(db);
    const id = await addPhotoIn(db, cook.id, jpeg('camera'), 'ingredient', { prepare: () => Promise.reject(new Error('no canvas')) });
    const stored = await db.cookPhotos.get(id!);
    expect(await stored?.blob.text()).toBe('camera');
    expect(stored?.status).toBe('waiting');
    await photoPrepared(id!);
  });

  it('works where the browser can’t draw', async () => {
    const cook = await createCookIn(db);
    const id = await addPhotoIn(db, cook.id, jpeg('camera'), 'ingredient');
    expect(await (await db.cookPhotos.get(id!))?.blob.text()).toBe('camera');
  });

  it('adds nothing to a cook that has gone', async () => {
    expect(await addPhotoIn(db, 'gone', jpeg('x'), 'ingredient', { prepare })).toBeUndefined();
    expect(await db.cookPhotos.count()).toBe(0);
  });

  it('keeps photos in order on the pinned demo clock', async () => {
    setDemoClock(true);
    const cook = await createCookIn(db);
    const ids = [await photo(cook.id), await photo(cook.id), await photo(cook.id)];
    expect((await readCookIn(db, cook.id))?.photos.map((p) => p.id)).toEqual(ids);
  });

  it('replaces the pot photo, with its reading and servings', async () => {
    const cook = await started();
    const ingredient = await photo(cook.id, 'ingredient', { status: 'done' });
    await potRead(cook.id);
    const next = await photo(cook.id, 'pot');
    const found = await readCookIn(db, cook.id);
    expect(found?.photos.map((p) => p.id)).toEqual([ingredient, next]);
    expect(found?.cook).not.toHaveProperty('potEstimate');
    expect(found?.cook).not.toHaveProperty('servings');
    expect(potPhotoOf(found!.photos)?.id).toBe(next);
  });

  it('retries only a failed photo', async () => {
    const cook = await createCookIn(db);
    const id = await photo(cook.id, 'ingredient', { status: 'failed', error: 'timeout' });
    expect(await retryPhotoIn(db, id)).toBe(true);
    expect(await db.cookPhotos.get(id)).toMatchObject({ status: 'waiting' });
    expect(await db.cookPhotos.get(id)).not.toHaveProperty('error');
    expect(await retryPhotoIn(db, id)).toBe(false);
    expect(await retryPhotoIn(db, 'gone')).toBe(false);
  });

  it('removes a photo but keeps the rows read from it; the pot photo takes its reading', async () => {
    const cook = await createCookIn(db);
    const read = await photo(cook.id, 'ingredient', { status: 'done' });
    await addWeighed(cook.id, { photoId: read });
    const pot = await potRead(cook.id);
    await removePhotoIn(db, read);
    expect(await rowsOf(cook.id)).toHaveLength(1);
    expect((await cookOf(cook.id)).servings).toBe(6);
    await removePhotoIn(db, pot);
    expect(await cookOf(cook.id)).not.toHaveProperty('potEstimate');
    expect(await cookOf(cook.id)).not.toHaveProperty('servings');
    expect(await db.cookPhotos.count()).toBe(0);
    await removePhotoIn(db, pot);
  });

  it('"Type it instead" swaps the photo for the typed rows, only once there are some', async () => {
    const cook = await createCookIn(db);
    const id = await photo(cook.id, 'ingredient', { status: 'failed', error: 'noFood' });
    expect(await typeInsteadIn(db, id, '  ')).toEqual([]);
    expect(await db.cookPhotos.count()).toBe(1);
    const rows = await typeInsteadIn(db, id, '500 g ayam');
    expect(await rowsOf(cook.id)).toEqual(rows);
    expect(await db.cookPhotos.count()).toBe(0);
    expect(await typeInsteadIn(db, id, 'ayam')).toEqual([]);
    expect(await typeInsteadIn(db, await photo(cook.id, 'pot'), 'ayam')).toEqual([]);
  });

  it('moves a photo that hasn’t been read yet, never a read or a pot photo', async () => {
    const a = await started();
    const b = await started();
    for (const status of ['waiting', 'reading', 'failed'] as const) {
      const id = await photo(a.id, 'ingredient', { status });
      expect(await movePhotoIn(db, id, b.id)).toBe(true);
      expect(await db.cookPhotos.get(id)).toMatchObject({ cookId: b.id, status });
    }
    const done = await photo(a.id, 'ingredient', { status: 'done' });
    expect(await movePhotoIn(db, done, b.id)).toBe(false);
    expect(await movePhotoIn(db, await photo(a.id, 'pot'), b.id)).toBe(false);
    const waiting = await photo(a.id);
    expect(await movePhotoIn(db, waiting, 'gone')).toBe(false);
    expect(await movePhotoIn(db, waiting, a.id)).toBe(false);
  });

  it('discards a cook with its photos, and only its own', async () => {
    const a = await started();
    const b = await started();
    await photo(a.id);
    const kept = await photo(b.id);
    await discardCookIn(db, a.id);
    expect((await db.cooks.toArray()).map((c) => c.id)).toEqual([b.id]);
    expect((await db.cookPhotos.toArray()).map((p) => p.id)).toEqual([kept]);
  });
});

describe('what stops you', () => {
  it('lists unfinished ingredient photos, missing amounts and an empty dish', async () => {
    const cook = await createCookIn(db);
    expect(cookBlockers(cook, [])).toEqual([{ kind: 'noIngredients' }]);
    const waiting = await photo(cook.id);
    const reading = await photo(cook.id, 'ingredient', { status: 'reading' });
    const failed = await photo(cook.id, 'ingredient', { status: 'failed', error: 'noFood' });
    await photo(cook.id, 'ingredient', { status: 'done' });
    await photo(cook.id, 'pot');
    const row = await addWeighed(cook.id, { grams: undefined });
    const found = (await readCookIn(db, cook.id))!;
    expect(cookBlockers(found.cook, found.photos)).toEqual([
      { kind: 'photoPending', photoId: waiting },
      { kind: 'photoPending', photoId: reading },
      { kind: 'photoFailed', photoId: failed },
      { kind: 'needsAmount', rowId: row.id },
    ]);
  });

  it('asks for the oil, then a name when the servings are by hand', async () => {
    const cook = await started();
    expect(cookSaveProblem(cook, [])).toEqual({ code: 'oilUnanswered' });
    expect(cookSaveProblem({ ...cook, oilTbsp: 0 }, [])).toEqual({ code: 'needsName' });
    expect(cookSaveProblem({ ...cook, oilTbsp: 0, nameFrom: 'user' }, [])).toBeNull();
    expect(cookSaveProblem({ ...cook, oilTbsp: 0, potEstimate: estimate('p') }, [])).toBeNull();
  });

  it('lets you set servings yourself only while the AI is unavailable', async () => {
    const potWith = (patch: Partial<CookPhoto>) => [{ kind: 'pot', status: 'waiting', createdAt: NOW, ...patch } as CookPhoto];
    expect(manualServingsAllowed({}, [], undefined)).toBe(false);
    for (const blocked of ['offline', 'notSignedIn', 'notConfigured', 'aiOff', 'rateLimited', 'unreachable', 'forbidden', 'outdatedServer'] as const) {
      expect(manualServingsAllowed({}, [], blocked), blocked).toBe(true);
    }
    expect(manualServingsAllowed({}, potWith({}), undefined)).toBe(false);
    expect(manualServingsAllowed({}, potWith({ status: 'reading' }), undefined)).toBe(false);
    expect(manualServingsAllowed({}, potWith({ status: 'failed', error: 'timeout' }), undefined)).toBe(true);
    expect(manualServingsAllowed({}, potWith({ status: 'failed', error: 'notCookedFood' }), undefined)).toBe(false);
    // With a reading there's nothing to stand in for.
    expect(manualServingsAllowed({ potEstimate: estimate('p') }, [], 'offline')).toBe(false);
  });
});

describe('Cook again', () => {
  async function savedPot() {
    const cook = await createCookIn(db);
    await renameCookIn(db, cook.id, 'Rendang');
    await addWeighed(cook.id, { count: 3, confidence: 'high', packGrams: 1000, photoId: 'p' });
    await addTypedRowsIn(db, cook.id, '1 tin santan');
    await setOilAnswerIn(db, cook.id, 2);
    return (await saveCookAsPotIn(db, cook.id, { servings: 6 }))!;
  }

  it('opens a new cook with the ingredients and weights, and nothing answered', async () => {
    const pot = await savedPot();
    const cook = await createCookFromRecipeIn(db, pot.id);
    expect(cook).toMatchObject({ name: 'Rendang', nameFrom: 'user', fromRecipePotId: pot.id });
    for (const key of ['servings', 'oilTbsp', 'water', 'potEstimate']) expect(cook).not.toHaveProperty(key);
    expect(cook.ingredients.map((r) => [r.name, r.amount, r.grams])).toEqual(pot.ingredients.map((r) => [r.name, r.amount, r.grams]));
    expect(cook.ingredients[0]).toMatchObject({ grams: 900, per100g: pot.ingredients[0]?.per100g, gramsFrom: 'eye', group: 'meat' });
    expect(cook.ingredients.some((r) => pot.ingredients.some((p) => p.id === r.id))).toBe(false);
    // The old oil answer is now an ordinary row, so the check asks "Any more?".
    expect(cook.ingredients.at(-1)).toMatchObject({ name: 'Cooking oil', group: 'oil', grams: 27 });
    expect(await db.pots.get(pot.id)).toEqual(pot);
  });

  it('picks up an untouched copy again, and fills an empty cook first', async () => {
    const pot = await savedPot();
    const blank = await createCookIn(db);
    const [a, b] = await Promise.all([createCookFromRecipeIn(db, pot.id), createCookFromRecipeIn(db, pot.id)]);
    expect(a.id).toBe(blank.id);
    expect(b.id).toBe(blank.id);
    expect(await db.cooks.count()).toBe(1);
    await setRowGramsIn(db, a.id, a.ingredients[0]!.id, 500);
    expect((await createCookFromRecipeIn(db, pot.id)).id).not.toBe(a.id);
    expect(await db.cooks.count()).toBe(2);
  });

  it('works for a recipe saved without weights', async () => {
    await db.pots.put({
      id: 'old',
      name: 'Kari',
      recipeText: '1 ekor ayam',
      ingredients: [{ id: 'i1', name: 'Ayam', amount: '1 ekor', macros: { kcal: 2150, proteinG: 186, carbsG: 0, fatG: 153 }, source: 'catalogue' }],
      servings: 8,
      servingsLeft: 0,
      cookedOn: '2026-10-01',
      expiresOn: '2026-10-05',
      createdAt: NOW,
    });
    const cook = await createCookFromRecipeIn(db, 'old');
    expect(cook.ingredients).toEqual([
      { id: expect.any(String), name: 'Ayam', amount: '1 ekor', macros: { kcal: 2150, proteinG: 186, carbsG: 0, fatG: 153 }, source: 'catalogue' },
    ]);
  });

  it('fails for a pot that has gone', async () => {
    await expect(createCookFromRecipeIn(db, 'gone')).rejects.toThrow(/not found/);
    expect(await db.cooks.count()).toBe(0);
  });
});

describe('Save to fridge', () => {
  const makeThumb = vi.fn(async () => 'data:image/jpeg;base64,AAAA');
  beforeEach(() => makeThumb.mockClear());

  async function ready(): Promise<CookDraft> {
    const cook = await createCookIn(db);
    await addWeighed(cook.id);
    await photo(cook.id, 'ingredient', { status: 'done' });
    await setOilAnswerIn(db, cook.id, 2);
    return cookOf(cook.id);
  }

  it('saves the pot with the oil and deletes the cook and every photo', async () => {
    const cook = await ready();
    await potRead(cook.id, { takenAt: NOW });
    const other = await started();
    const otherPhoto = await photo(other.id);
    const pot = await saveCookAsPotIn(db, cook.id, { servings: 6 }, { makeThumb });
    expect(pot).toMatchObject({
      name: 'New dish',
      servings: 6,
      servingsLeft: 6,
      cookedOn: TODAY,
      expiresOn: '2026-10-20',
      cookedGrams: 1200,
      thumb: 'data:image/jpeg;base64,AAAA',
    });
    expect(pot?.ingredients.map((i) => [i.name, i.grams, i.macros.kcal])).toEqual([
      ['Daging', 900, 1800],
      ['Cooking oil', 27, 240],
    ]);
    expect(pot?.recipeText).toBe('900 g Daging, 2 tbsp Cooking oil');
    expect(await db.pots.toArray()).toEqual([pot]);
    expect((await db.cooks.toArray()).map((c) => c.id)).toEqual([other.id]);
    expect((await db.cookPhotos.toArray()).map((p) => p.id)).toEqual([otherPhoto]);
    expect(await db.photos.count()).toBe(0);
  });

  it('draws the picture from the pot photo', async () => {
    const cook = await ready();
    await potRead(cook.id);
    await saveCookAsPotIn(db, cook.id, { servings: 6 }, { makeThumb });
    expect(makeThumb).toHaveBeenCalledTimes(1);
    const [[source]] = makeThumb.mock.calls as unknown as [[Blob]];
    expect(await source.text()).toBe('thumb');
  });

  it('dates the pot by the logical day of the pot photo: 2am belongs to the day before', async () => {
    const cook = await ready();
    // 2am on the 15th in Kuala Lumpur.
    await potRead(cook.id, { takenAt: '2026-10-14T18:00:00.000Z' });
    expect(await saveCookAsPotIn(db, cook.id, { servings: 4 }, { makeThumb })).toMatchObject({ cookedOn: '2026-10-14', expiresOn: '2026-10-18' });
  });

  it('with servings set by hand: today, no weight or picture, and a name of its own', async () => {
    const cook = await ready();
    await photo(cook.id, 'pot');
    await expect(saveCookAsPotIn(db, cook.id, { servings: 5 }, { makeThumb })).rejects.toMatchObject({ problem: { code: 'needsName' } });
    await renameCookIn(db, cook.id, 'Rendang');
    const pot = await saveCookAsPotIn(db, cook.id, { servings: 5 }, { makeThumb });
    expect(pot).toMatchObject({ name: 'Rendang', cookedOn: TODAY, servings: 5 });
    expect(pot).not.toHaveProperty('cookedGrams');
    expect(pot).not.toHaveProperty('thumb');
    expect(makeThumb).not.toHaveBeenCalled();
    expect(await db.cookPhotos.count()).toBe(0);
  });

  it('keeps no cooked weight from a photo you overruled', async () => {
    const cook = await ready();
    await potRead(cook.id);
    await db.cooks.update(cook.id, { weightChoice: 'ingredients' });
    const pot = await saveCookAsPotIn(db, cook.id, { servings: 3 }, { makeThumb });
    expect(pot).not.toHaveProperty('cookedGrams');
    expect(pot?.thumb).toBeDefined();
  });

  it('saves without a picture when drawing it fails', async () => {
    const cook = await ready();
    await potRead(cook.id);
    const pot = await saveCookAsPotIn(db, cook.id, { servings: 6 }, { makeThumb: () => Promise.reject(new Error('no canvas')) });
    expect(pot?.cookedGrams).toBe(1200);
    expect(pot).not.toHaveProperty('thumb');
  });

  it('makes one pot from a double tap', async () => {
    const cook = await ready();
    await potRead(cook.id);
    const [a, b] = await Promise.all([
      saveCookAsPotIn(db, cook.id, { servings: 6 }, { makeThumb }),
      saveCookAsPotIn(db, cook.id, { servings: 6 }, { makeThumb }),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await db.pots.count()).toBe(1);
    expect(await saveCookAsPotIn(db, cook.id, { servings: 6 })).toBeUndefined();
  });

  it.each<[string, (id: string) => Promise<unknown>, string]>([
    ['a photo is waiting', (id) => photo(id), 'blocked'],
    ['a photo failed', (id) => photo(id, 'ingredient', { status: 'failed', error: 'timeout' }), 'blocked'],
    ['an amount is missing', (id) => addWeighed(id, { grams: undefined }), 'blocked'],
    ['the oil isn’t answered', (id) => setOilAnswerIn(db, id, undefined), 'oilUnanswered'],
  ])('saves nothing while %s', async (_what, spoil, code) => {
    const cook = await ready();
    await potRead(cook.id);
    await spoil(cook.id);
    const error = await saveCookAsPotIn(db, cook.id, { servings: 6 }, { makeThumb }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CookSaveError);
    expect((error as CookSaveError).problem.code).toBe(code);
    expect(await db.pots.count()).toBe(0);
    expect(await db.cooks.count()).toBe(1);
  });

  it.each([0, 31, Number.NaN])('keeps the cook when %s servings are refused', async (servings) => {
    const cook = await ready();
    await potRead(cook.id);
    await expect(saveCookAsPotIn(db, cook.id, { servings }, { makeThumb })).rejects.toThrow(RangeError);
    expect(await db.pots.count()).toBe(0);
    expect(await db.cooks.count()).toBe(1);
    expect(await db.cookPhotos.count()).toBe(2);
  });

  it('records the new pot for sync, in the same transaction', async () => {
    const captured = createDb(`cooks-sync-${crypto.randomUUID()}`, { capture: () => true });
    try {
      const cook = await createCookIn(captured);
      await renameCookIn(captured, cook.id, 'Kari');
      await addTypedRowsIn(captured, cook.id, '500 g ayam');
      await setOilAnswerIn(captured, cook.id, 0);
      const pot = await saveCookAsPotIn(captured, cook.id, { servings: 4 });
      expect(await captured.syncOutbox.toArray()).toMatchObject([{ table: 'pots', key: pot?.id }]);
    } finally {
      await captured.delete();
    }
  });
});

describe('closing the app mid-cook', () => {
  it('keeps every photo, row and answer', async () => {
    const cook = await started();
    await photo(cook.id);
    await setOilAnswerIn(db, cook.id, 4);
    await setWaterAnswerIn(db, cook.id, 'more');
    const before = await readCookIn(db, cook.id);
    db.close();
    db = createDb(db.name);
    const after = await readCookIn(db, cook.id);
    expect(after?.cook).toEqual(before?.cook);
    expect(after?.photos.map((p) => p.id)).toEqual(before?.photos.map((p) => p.id));
    expect(await after?.photos[0]?.blob.text()).toBe('small:raw');
  });
});
