// @vitest-environment node
import type { ReadFood } from '@/estimate/cookTypes';
import {
  OIL_ROW_ID,
  answerDuplicateRows,
  askOilAgain,
  asksHowMuch,
  canSplit,
  cookTotal,
  duplicateOfRow,
  editCookRow,
  effectiveIngredients,
  ingredientRequestRows,
  listedHiddenIngredients,
  needsAmount,
  needsCheck,
  oilAnswerRow,
  packChoiceGrams,
  potIngredientOf,
  potRequestIngredients,
  recipeTextOf,
  riceCupGrams,
  rowsFromRead,
  selectedPackChoice,
  splitRowParts,
  splitUnit,
  typedRows,
  weighedMacros,
  weightText,
  withPackChoice,
  withRowGrams,
  withRowKcal,
} from './ingredients';
import type { CookIngredient } from './types';

const CHICKEN_PER_100G = { kcal: 215, proteinG: 18.6, carbsG: 0, fatG: 15.1 };

function food(patch: Partial<ReadFood> = {}): ReadFood {
  return {
    name: 'Ayam',
    gramsSeen: 900,
    packGrams: null,
    gramsFrom: 'eye',
    count: null,
    per100g: { ...CHICKEN_PER_100G },
    per100From: 'estimate',
    group: 'meat',
    duplicateOf: null,
    confidence: 'medium',
    ...patch,
  };
}

let seq = 0;
const makeId = () => `row-${(seq += 1)}`;
beforeEach(() => {
  seq = 0;
});

function rows(foods: ReadFood[], refs = new Map<string, string>(), existing: { id: string }[] = []): CookIngredient[] {
  return rowsFromRead(foods, { photoId: 'photo-1', refs, rows: existing, makeId });
}

function one(patch: Partial<ReadFood> = {}): CookIngredient {
  return rows([food(patch)])[0] as CookIngredient;
}

describe('weight-based rows', () => {
  it('does the arithmetic: per 100 g × grams ÷ 100', () => {
    expect(weighedMacros(CHICKEN_PER_100G, 900)).toEqual({ kcal: 1935, proteinG: 167.4, carbsG: 0, fatG: 135.9 });
  });

  it.each([undefined, 0, -5, Number.NaN, Number.POSITIVE_INFINITY])('counts %s grams as nothing', (grams) => {
    expect(weighedMacros(CHICKEN_PER_100G, grams)).toEqual({ kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 });
  });

  it('writes the amount text', () => {
    expect(weightText(900)).toBe('900 g');
    expect(weightText(1250)).toBe('1,250 g');
    expect(weightText(7.5)).toBe('7.5 g');
    expect(weightText(33.4)).toBe('33 g');
  });

  it('turns a photo read into rows with the app’s own totals', () => {
    expect(one({ gramsFrom: 'scale', count: 6 })).toEqual({
      id: 'row-1',
      name: 'Ayam',
      amount: '900 g',
      macros: { kcal: 1935, proteinG: 167.4, carbsG: 0, fatG: 135.9 },
      source: 'aiGuess',
      grams: 900,
      per100g: CHICKEN_PER_100G,
      gramsFrom: 'scale',
      group: 'meat',
      count: 6,
      confidence: 'medium',
      photoId: 'photo-1',
    });
  });

  it('tags values read off a label', () => {
    expect(one({ per100From: 'label' }).source).toBe('label');
    expect(one({ per100From: 'estimate' }).source).toBe('aiGuess');
  });

  it('leaves a row asking when the photo can’t say how much went in', () => {
    const oil = one({ name: 'Minyak', gramsSeen: null, packGrams: 1000, gramsFrom: 'label', group: 'oil', per100g: { kcal: 884, proteinG: 0, carbsG: 0, fatG: 100 } });
    expect(oil).toMatchObject({ amount: '', packGrams: 1000, macros: { kcal: 0, fatG: 0 } });
    expect(oil).not.toHaveProperty('grams');
    expect(oil).not.toHaveProperty('gramsFrom');
    expect(needsAmount(oil)).toBe(true);
    expect(asksHowMuch(oil)).toBe(true);
  });

  it('never trusts a weight that isn’t one, or a negative value', () => {
    for (const gramsSeen of [0, -4, Number.NaN, 1e9]) expect(one({ gramsSeen }).grams).toBeUndefined();
    expect(one({ packGrams: 0 }).packGrams).toBeUndefined();
    expect(one({ count: 0 }).count).toBeUndefined();
    expect(one({ per100g: { kcal: -1, proteinG: Number.NaN, carbsG: 3, fatG: 1 } }).per100g).toEqual({ kcal: 0, proteinG: 0, carbsG: 3, fatG: 1 });
    expect(one({ name: '  ' }).name).toBe('Ingredient');
  });

  it('answers "How much went in?" with all, half, a quarter or typed grams', () => {
    const tin = one({ name: 'Santan', gramsSeen: null, packGrams: 400, group: 'liquid', per100g: { kcal: 200, proteinG: 2, carbsG: 3, fatG: 20 } });
    expect(packChoiceGrams(tin, 'all')).toBe(400);
    expect(packChoiceGrams(tin, 'half')).toBe(200);
    expect(packChoiceGrams(tin, 'quarter')).toBe(100);
    const half = withRowGrams(tin, packChoiceGrams(tin, 'half'));
    expect(half).toMatchObject({ grams: 200, gramsFrom: 'typed', amount: '200 g', macros: { kcal: 400 } });
    expect(selectedPackChoice(half)).toBe('half');
    expect(selectedPackChoice(withRowGrams(tin, 150))).toBeUndefined();
    expect(needsAmount(half)).toBe(false);
    expect(asksHowMuch(half)).toBe(true);
    expect(packChoiceGrams({}, 'all')).toBeUndefined();
  });

  it('goes back to asking when the weight is cleared', () => {
    const cleared = withRowGrams(one(), undefined);
    expect(cleared).toMatchObject({ amount: '', macros: { kcal: 0 } });
    expect(needsAmount(cleared)).toBe(true);
  });

  it.each([0, -1, Number.NaN, 100_001])('refuses %s as a weight', (grams) => {
    expect(() => withRowGrams(one(), grams)).toThrow(RangeError);
  });

  it('won’t weigh a row that has no per-100 g values', () => {
    const [typed] = typedRows('1 ekor ayam', makeId);
    expect(() => withRowGrams(typed as CookIngredient, 500)).toThrow(RangeError);
  });

  it('measures raw rice by the rice cooker cup', () => {
    expect(riceCupGrams(2)).toBe(300);
    expect(riceCupGrams(0.5)).toBe(75);
    expect(riceCupGrams(1.5)).toBe(225);
  });

  it('keeps a kcal correction through a later weight change', () => {
    const corrected = withRowKcal(one(), 1500);
    expect(corrected).toMatchObject({ grams: 900, source: 'yourCorrection', macros: { kcal: 1500 } });
    const half = withRowGrams(corrected, 450);
    expect(half).toMatchObject({ source: 'yourCorrection', macros: { kcal: 750 } });
    expect(withRowGrams(half, 900).macros).toEqual(corrected.macros);
    // The other macros moved with the kcal.
    expect(corrected.macros.proteinG).toBeCloseTo((167.4 * 1500) / 1935, 0);
    // What the cook needs stays on the row.
    expect(half.photoId).toBe('photo-1');
  });

  it('keeps a correction made through the row editor too', () => {
    const row = one();
    const edited = editCookRow(row, { name: row.name, amount: row.amount, kcal: 1000 });
    expect(edited).toMatchObject({ source: 'yourCorrection', grams: 900, macros: { kcal: 1000 } });
    expect(editCookRow(edited, { name: edited.name, amount: '450 g' })).toMatchObject({ grams: 450, macros: { kcal: 500 } });
  });
});

describe('the Check chip', () => {
  const row = (kcal: number, gramsFrom: CookIngredient['gramsFrom'] = 'eye') => ({ gramsFrom, grams: 100, macros: { kcal, proteinG: 0, carbsG: 0, fatG: 0 } });

  it('appears when a weight judged by eye could be 100 kcal out', () => {
    expect(needsCheck(row(399))).toBe(false);
    expect(needsCheck(row(400))).toBe(true);
    expect(needsCheck(row(2000))).toBe(true);
  });

  it('never for a weight from a label, a scale, a count or you', () => {
    for (const from of ['label', 'scale', 'count', 'typed'] as const) expect(needsCheck(row(2000, from))).toBe(false);
    expect(needsCheck({ gramsFrom: 'eye', macros: row(2000).macros })).toBe(false);
  });

  it('goes once the weight is yours', () => {
    const guess = one();
    expect(needsCheck(guess)).toBe(true);
    expect(needsCheck(withRowGrams(guess, 900))).toBe(false);
  });
});

describe('"Same one, or more?"', () => {
  const existing = typedRows('500 g ayam', () => 'old');

  it('points the new row at the row it may repeat', () => {
    const [added] = rows([food({ duplicateOf: 'r1' })], new Map([['r1', 'old']]), existing);
    expect(added?.duplicateOf).toBe('old');
    expect(duplicateOfRow(added as CookIngredient, [...existing, added as CookIngredient])?.id).toBe('old');
  });

  it('drops a mark for an unknown reference or a row that has gone', () => {
    expect(rows([food({ duplicateOf: 'r9' })], new Map([['r1', 'old']]), existing)[0]).not.toHaveProperty('duplicateOf');
    expect(rows([food({ duplicateOf: 'r1' })], new Map([['r1', 'old']]), [])[0]).not.toHaveProperty('duplicateOf');
  });

  it('"Same" drops the new row; "More" keeps it and stops asking', () => {
    const added = rows([food({ duplicateOf: 'r1' })], new Map([['r1', 'old']]), existing);
    const all = [...existing, ...added];
    expect(answerDuplicateRows(all, 'row-1', 'same').map((r) => r.id)).toEqual(['old']);
    const kept = answerDuplicateRows(all, 'row-1', 'more');
    expect(kept.map((r) => r.id)).toEqual(['old', 'row-1']);
    expect(kept[1]).not.toHaveProperty('duplicateOf');
  });

  it('stops asking about a row that is removed', () => {
    const added = rows([food({ duplicateOf: 'r1' })], new Map([['r1', 'old']]), existing);
    const left = answerDuplicateRows([...existing, ...added], 'old', 'same');
    expect(left).toHaveLength(1);
    expect(left[0]).not.toHaveProperty('duplicateOf');
  });
});

describe('what a request sends', () => {
  const list = [one({ name: 'Ayam' }), one({ name: 'Minyak', gramsSeen: null }), ...typedRows('3 kentang, garam', makeId)];

  it('sends the rows already added under short references', () => {
    const { already, refs } = ingredientRequestRows(list);
    expect(already).toEqual([
      { ref: 'r1', name: 'Ayam', grams: 900 },
      { ref: 'r2', name: 'Minyak' },
      { ref: 'r3', name: 'Kentang' },
      { ref: 'r4', name: 'Garam' },
    ]);
    expect(refs.get('r2')).toBe(list[1]?.id);
  });

  it('sends a pot request names with grams, else the typed amount', () => {
    expect(potRequestIngredients(list)).toEqual([{ name: 'Ayam', grams: 900 }, { name: 'Minyak' }, { name: 'Kentang', amount: '3 biji' }, { name: 'Garam' }]);
  });
});

describe('typed rows', () => {
  const typed = (text: string) => typedRows(text, makeId);
  const only = (text: string) => {
    const [row, ...rest] = typed(text);
    expect(rest).toEqual([]);
    return row as CookIngredient;
  };

  it('weighs a typed weight', () => {
    expect(only('500 g ayam')).toMatchObject({ name: 'Ayam', grams: 500, gramsFrom: 'typed', group: 'meat', macros: { kcal: 717 } });
    expect(only('1 kg kentang')).toMatchObject({ grams: 1000, group: 'otherVeg' });
    expect(only('200 g ikan bilis')).toMatchObject({ grams: 200, per100g: { kcal: 280 } });
    for (const row of [only('500 g ayam'), only('1 kg kentang'), only('2 kg daging')]) {
      expect(row.macros).toEqual(weighedMacros(row.per100g!, row.grams));
    }
  });

  it('gives no weight where the text doesn’t say one', () => {
    for (const text of ['1 ekor ayam', '1 tin santan', '3 kentang', '8 ketul ayam', 'santan']) {
      expect(only(text), text).not.toHaveProperty('grams');
      expect(only(text), text).not.toHaveProperty('per100g');
    }
    expect(only('1 ekor ayam').group).toBe('meat');
    expect(only('1 tin santan').group).toBe('liquid');
  });

  it('knows a raw food’s group only from its whole name', () => {
    expect(only('500 g bayam')).toMatchObject({ name: 'Bayam', group: 'leafyVeg', grams: 500, source: 'aiGuess' });
    expect(only('2 kg daging')).toMatchObject({ group: 'meat', grams: 2000, macros: { kcal: 4000 } });
    expect(only('300 g sos istimewa')).not.toHaveProperty('group');
  });

  it('reads raw rice by the cup or by weight', () => {
    // Two rice cooker cups.
    for (const text of ['2 cups rice', '2 cawan beras', 'beras basmathi 2 cups', '300 g rice']) {
      expect(only(text), text).toMatchObject({ name: 'Beras', grams: 300, group: 'rawGrain', macros: { kcal: 1080 }, source: 'catalogue' });
    }
    // Only the whole name: cooked rice and other rice things aren't raw rice.
    expect(only('500 g nasi').name).toBe('Nasi putih');
    expect(only('200 g rice flour').name).not.toBe('Beras');
  });

  it('reads dried dhal, and never a weight as that many portions', () => {
    expect(only('300 g dhal')).toMatchObject({ name: 'Dhal', grams: 300, group: 'driedLegume', macros: { kcal: 1035 } });
    // A dish with no portion weight: a flagged guess by weight, not 300 bowls.
    const dish = only('300 g kuah dhal');
    expect(dish).toMatchObject({ source: 'aiGuess', grams: 300, macros: { kcal: 600 } });
  });

  it('weighs oil at 13.5 g a tablespoon, merged into one row, unless an amount is assumed', () => {
    expect(only('2 sudu minyak')).toMatchObject({ isOil: true, group: 'oil', grams: 27, amount: '2 tbsp', macros: { kcal: 240 } });
    expect(only('2 sudu minyak, 1 sudu minyak')).toMatchObject({ grams: 40.5, amount: '3 tbsp', macros: { kcal: 360 } });
    expect(only('minyak')).not.toHaveProperty('grams');
    expect(only('2 sudu minyak, minyak')).not.toHaveProperty('grams');
  });

  it('weighs water by its volume', () => {
    expect(only('2 cups water')).toMatchObject({ grams: 500, group: 'liquid', macros: { kcal: 0 } });
    expect(only('1 liter air')).toMatchObject({ grams: 1000 });
    expect(only('air')).not.toHaveProperty('grams');
  });

  it('returns nothing for text with no ingredient', () => {
    expect(typed('')).toEqual([]);
    expect(typed('   , ,')).toEqual([]);
  });
});

describe('the oil answer', () => {
  const base = { ingredients: [one()] };

  it.each([undefined, 0])('adds no row for %s', (oilTbsp) => {
    expect(oilAnswerRow({ oilTbsp })).toBeUndefined();
    expect(effectiveIngredients({ ...base, oilTbsp })).toBe(base.ingredients);
  });

  it('adds a derived oil row at 13.5 g a tablespoon', () => {
    const row = oilAnswerRow({ oilTbsp: 2 });
    expect(row).toMatchObject({ id: OIL_ROW_ID, name: 'Cooking oil', amount: '2 tbsp', grams: 27, group: 'oil', isOil: true, macros: { kcal: 240 } });
    expect(row!.macros).toEqual(weighedMacros(row!.per100g!, 27));
  });

  it('counts it in the total without storing it', () => {
    const draft = { ...base, oilTbsp: 4 };
    expect(cookTotal(draft).kcal).toBe(1935 + 480);
    expect(effectiveIngredients(draft)).toHaveLength(2);
    expect(draft.ingredients).toHaveLength(1);
  });

  it('finds oil, santan and sugar already listed', () => {
    const list = [
      ...typedRows('2 sudu minyak, 1 tin santan, 2 sudu gula', makeId),
      one({ name: 'Ghee', group: 'oil' }),
      one({ name: 'Sardines in oil', group: 'fish' }),
      one({ name: 'Sugar snap peas', group: 'otherVeg' }),
      one({ name: 'Coconut milk', group: 'liquid' }),
      one({ name: 'Oyster sauce', group: 'other' }),
    ];
    const found = listedHiddenIngredients(list);
    expect(found.oil.map((r) => r.name)).toEqual(['Cooking oil', 'Ghee']);
    expect(found.santan.map((r) => r.name)).toEqual(['Santan', 'Coconut milk']);
    expect(found.sugar.map((r) => r.name)).toEqual(['Gula']);
  });
});

describe('splitting a row', () => {
  it('splits a weighed row by grams that add up exactly', () => {
    const row = one();
    expect(splitUnit(row)).toBe('grams');
    const parts = splitRowParts(row, [300, 600]);
    expect(parts.map((p) => p.grams)).toEqual([300, 600]);
    expect(parts.map((p) => p.amount)).toEqual(['300 g', '600 g']);
    expect(parts.map((p) => p.macros.kcal)).toEqual([645, 1290]);
    expect(parts.every((p) => p.gramsFrom === 'eye')).toBe(true);
  });

  it('absorbs rounding so the weights still add up', () => {
    const parts = splitRowParts(withRowGrams(one(), 100), [33.33, 33.33, 33.33]);
    expect(parts.reduce((sum, p) => sum + (p.grams ?? 0), 0)).toBeCloseTo(100, 5);
  });

  it.each([[[300, 500]], [[900, 1]], [[900, 0]], [[-1, 901]], [[]], [[Number.NaN, 900]]])('refuses shares %j of 900 g', (shares) => {
    expect(() => splitRowParts(one(), shares)).toThrow(RangeError);
  });

  it('splits a typed row by fraction', () => {
    const [chicken] = typedRows('1 ekor ayam', makeId) as [CookIngredient];
    expect(splitUnit(chicken)).toBe('fraction');
    const parts = splitRowParts(chicken, [0.5, 0.5]);
    expect(parts.map((p) => p.amount)).toEqual(['½ ekor', '½ ekor']);
    expect(parts.map((p) => p.macros.kcal)).toEqual([1075, 1075]);
    expect(() => splitRowParts(chicken, [0.5, 0.4])).toThrow(RangeError);
    expect(splitRowParts(chicken, [1 / 3, 1 / 3, 1 / 3])).toHaveLength(3);
  });

  it('says what share of an amount it can’t scale', () => {
    const [spice] = typedRows('rempah kari', makeId) as [CookIngredient];
    expect(splitRowParts(spice, [0.5, 0.5])[0]?.amount).toBe('½ of rempah kari');
  });

  it('doesn’t offer the whole pack again on a part of an answered one', () => {
    const answered = one({ gramsSeen: 500, packGrams: 1000 });
    expect(splitRowParts(answered, [200, 300]).every((p) => !asksHowMuch(p))).toBe(true);
    expect(splitRowParts(answered, [500])[0]?.packGrams).toBe(1000);
  });

  it('keeps each part of an unanswered pack asking, about its own share of the pack', () => {
    const tin = one({ gramsSeen: null, packGrams: 400 });
    const parts = splitRowParts(tin, [0.8, 0.2]);
    expect(parts.every((p) => needsAmount(p) && p.packShare === true && p.amount === '')).toBe(true);
    expect(parts.map((p) => packChoiceGrams(p, 'all'))).toEqual([320, 80]);
    // "All" in every dish counts the pack once.
    const used = parts.map((p) => withPackChoice(p, 'all'));
    expect(used.reduce((sum, p) => sum + (p.grams ?? 0), 0)).toBeCloseTo(400, 5);
  });

  it('shares a pack out so the parts add up, and again on a further split', () => {
    const sack = one({ gramsSeen: null, packGrams: 1000 });
    const thirds = splitRowParts(sack, [1 / 3, 1 / 3, 1 / 3]);
    expect(thirds.reduce((sum, p) => sum + (p.packGrams ?? 0), 0)).toBeCloseTo(1000, 5);
    const [half] = splitRowParts(sack, [0.5, 0.5]) as [CookIngredient, CookIngredient];
    expect(splitRowParts(half, [0.5, 0.5]).map((p) => p.packGrams)).toEqual([250, 250]);
    // One share of the whole row is the pack itself, unchanged.
    expect(splitRowParts(sack, [1])[0]).toEqual(sack);
  });

  it('refuses to split a row with no weight and no pack: its shares could not be kept', () => {
    const loose = one({ gramsSeen: null });
    expect(canSplit(loose)).toBe(false);
    expect(() => splitRowParts(loose, [0.5, 0.5])).toThrow(RangeError);
    expect(canSplit(one())).toBe(true);
    expect(canSplit(one({ gramsSeen: null, packGrams: 400 }))).toBe(true);
    expect(canSplit(typedRows('1 ekor ayam', makeId)[0] as CookIngredient)).toBe(true);
  });
});

describe('a share of a pack', () => {
  const half = (gramsFrom: ReadFood['gramsFrom']) => withPackChoice(one({ gramsSeen: null, packGrams: 2000, gramsFrom }), 'half');

  it('stays "about", with its Check chip, when the pack’s size was judged by eye', () => {
    expect(half('eye')).toMatchObject({ grams: 1000, gramsFrom: 'eye' });
    expect(needsCheck(half('eye'))).toBe(true);
    // A weight of your own settles it.
    expect(needsCheck(withRowGrams(half('eye'), 1000))).toBe(false);
    const tray = one({ gramsSeen: 900, packGrams: 900 });
    expect(needsCheck(withPackChoice(tray, 'all'))).toBe(true);
  });

  it('stays counted for a counted pack, and is yours for a printed or weighed one', () => {
    expect(half('count').gramsFrom).toBe('count');
    expect(half('label').gramsFrom).toBe('typed');
    expect(half('scale').gramsFrom).toBe('typed');
  });

  it('needs a pack to take from', () => {
    expect(() => withPackChoice(one(), 'all')).toThrow(RangeError);
  });
});

describe('a whole supply the AI gave a weight for', () => {
  const OIL = { kcal: 884, proteinG: 0, carbsG: 0, fatG: 100 };
  const RICE = { kcal: 360, proteinG: 7, carbsG: 79, fatG: 0.7 };

  it.each<[string, Partial<ReadFood>, number]>([
    ['a 1 kg bottle of oil', { group: 'oil', gramsSeen: 1000, packGrams: 1000, gramsFrom: 'label', per100g: OIL }, 1000],
    ['a nearly full 500 g bottle', { group: 'oil', gramsSeen: 460, packGrams: 500, per100g: OIL }, 500],
    ['700 g of oil with no bottle size', { group: 'oil', gramsSeen: 700, per100g: OIL }, 700],
    ['a 5 kg sack of rice', { group: 'rawGrain', gramsSeen: 5000, packGrams: 5000, gramsFrom: 'label', per100g: RICE }, 5000],
    ['a 1 kg bag of flour', { group: 'other', gramsSeen: 1000, packGrams: 1000, per100g: RICE }, 1000],
    ['2 kg of dhal with no pack', { group: 'driedLegume', gramsSeen: 2000, per100g: RICE }, 2000],
  ])('asks how much went in for %s', (_what, patch, pack) => {
    const row = one(patch);
    expect(row).not.toHaveProperty('grams');
    expect(row).toMatchObject({ amount: '', packGrams: pack, macros: { kcal: 0 } });
    expect(needsAmount(row)).toBe(true);
    // All of it is still one tap.
    expect(packChoiceGrams(row, 'all')).toBe(pack);
  });

  it.each<[string, Partial<ReadFood>]>([
    ['a 30 g spoon of oil', { group: 'oil', gramsSeen: 30, per100g: OIL }],
    ['a full 100 g bottle', { group: 'oil', gramsSeen: 100, packGrams: 100, per100g: OIL }],
    ['what is left in a 1 kg bottle', { group: 'oil', gramsSeen: 300, packGrams: 1000, per100g: OIL }],
    ['400 g of measured rice', { group: 'rawGrain', gramsSeen: 400, per100g: RICE }],
    ['1.2 kg of rice from a 5 kg sack', { group: 'rawGrain', gramsSeen: 1200, packGrams: 5000, per100g: RICE }],
    ['1.5 kg of rice read off a scale', { group: 'rawGrain', gramsSeen: 1500, gramsFrom: 'scale', per100g: RICE }],
    ['1.5 kg of chicken', { group: 'meat', gramsSeen: 1500, packGrams: 1500 }],
    ['a 1 kg tub of yogurt', { group: 'other', gramsSeen: 1000, packGrams: 1000, per100g: { kcal: 60, proteinG: 3, carbsG: 5, fatG: 3 } }],
  ])('keeps the weight of %s', (_what, patch) => {
    expect(one(patch).grams).toBe(patch.gramsSeen);
  });
});

describe('the oil answer and oil rows added after it', () => {
  it.each(['2 sudu minyak', '1 tbsp ghee'])('asks again when "%s" joins the dish', (text) => {
    const draft: { oilTbsp?: number } = { oilTbsp: 2 };
    expect(askOilAgain(draft, typedRows(text, makeId))).toBe(true);
    expect(draft).not.toHaveProperty('oilTbsp');
  });

  it('keeps the answer for other rows, and "None" for any', () => {
    const answered: { oilTbsp?: number } = { oilTbsp: 2 };
    expect(askOilAgain(answered, typedRows('500 g ayam', makeId))).toBe(false);
    expect(answered.oilTbsp).toBe(2);
    const none: { oilTbsp?: number } = { oilTbsp: 0 };
    expect(askOilAgain(none, typedRows('2 sudu minyak', makeId))).toBe(false);
    expect(none.oilTbsp).toBe(0);
  });
});

describe('typed foods the reader doesn’t know', () => {
  it.each(['500 g mutton', '500 g ikan tenggiri', '500 g bayam', '30 g ghee', '3 xyzzy', 'carrots'])('marks "%s" as a rough guess', (text) => {
    const [row] = typedRows(text, makeId) as [CookIngredient];
    expect(row).toMatchObject({ source: 'aiGuess', roughGuess: true });
    expect(potIngredientOf(row).roughGuess).toBe(true);
    expect(withRowKcal(row, 700)).not.toHaveProperty('roughGuess');
  });

  it('marks nothing it does know, and nothing read from a photo', () => {
    for (const row of [...typedRows('500 g ayam, 1 tin santan, 400 g rice, 2 sudu minyak', makeId), one()]) {
      expect(row, row.name).not.toHaveProperty('roughGuess');
    }
  });

  it.each(['white rice', 'ponni rice', 'jasmine rice', 'brown rice', 'basmathi rice', 'plain rice', 'beras ponni'])(
    'reads %s while cooking as raw rice, by weight and by the cup',
    (name) => {
      for (const text of [`300 g ${name}`, `2 cups ${name}`, `2 cup ${name}`]) {
        expect(typedRows(text, makeId)[0], text).toMatchObject({ name: 'Beras', group: 'rawGrain', grams: 300, macros: { kcal: 1080 } });
      }
    },
  );

  it.each(['toor dhal', 'toor dal', 'moong dhal', 'masoor dal', 'chana dal', 'urad dhal'])('reads %s as raw dhal', (name) => {
    expect(typedRows(`200 g ${name}`, makeId)[0]).toMatchObject({ name: 'Dhal', group: 'driedLegume', grams: 200, macros: { kcal: 690 } });
    expect(typedRows(`1 cup ${name}`, makeId)[0]).toMatchObject({ name: 'Dhal', group: 'driedLegume' });
  });

  it('still reads cooked rice names as cooked', () => {
    expect(typedRows('500 g nasi', makeId)[0]?.name).toBe('Nasi putih');
  });
});

describe('saving rows', () => {
  it('keeps only what a pot keeps', () => {
    const row = one({ count: 4, packGrams: 1000 });
    expect(Object.keys(potIngredientOf({ ...row, duplicateOf: 'x' })).sort()).toEqual(
      ['amount', 'grams', 'gramsFrom', 'group', 'id', 'macros', 'name', 'per100g', 'source'].sort(),
    );
  });

  it('writes the recipe as a line of text', () => {
    expect(recipeTextOf([one(), ...typedRows('1 tin santan, rempah kari, bawang', makeId)])).toBe('900 g Ayam, 1 tin Santan, rempah kari, bawang Rempah and bawang');
  });
});
