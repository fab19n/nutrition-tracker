import type { PotIngredient } from '@/domain/types';
import { splitRecipe, weighedMacros } from '@/estimate/recipe';
import {
  applyIngredientEdit,
  blankIngredient,
  clearsText,
  cookAgainPath,
  cookedText,
  cookedWeightText,
  logLabel,
  servingToast,
  shownIngredient,
  startedText,
  withOilTbsp,
} from './potModel';

const TODAY = '2026-10-16'; // Fri
const [AYAM, , KENTANG, , OIL] = splitRecipe('1 ekor ayam, 1 tin santan, 3 kentang, 4 sudu minyak, rempah kari, bawang') as PotIngredient[];

describe('copy', () => {
  it('says when a pot clears', () => {
    expect(clearsText('active', '2026-10-18', TODAY)).toBe('Clears Sunday');
    expect(clearsText('active', '2026-10-17', TODAY)).toBe('Clears tomorrow');
    expect(clearsText('clearsToday', TODAY, TODAY)).toBe('Clears today');
    expect(clearsText('cleared', '2026-10-14', TODAY)).toBe('Cleared');
    expect(clearsText('active', '2026-10-30', TODAY)).toBe('Clears Fri 30 Oct');
  });

  it('says when it was cooked', () => {
    expect(cookedText('2026-10-14', TODAY)).toBe('cooked Wed');
    expect(cookedText(TODAY, TODAY)).toBe('cooked today');
    expect(cookedText('2026-10-15', TODAY)).toBe('cooked yesterday');
    expect(cookedText('2026-10-01', TODAY)).toBe('cooked Thu 1 Oct');
  });

  it('writes the log toast and buttons', () => {
    expect(servingToast(503.75, 2)).toBe('Saved · ~500 kcal · 2 left');
    expect(servingToast(251.9, 2.5)).toBe('Saved · ~250 kcal · 2½ left');
    expect(servingToast(503.75, 0)).toBe('Saved · ~500 kcal · none left');
    expect(logLabel(1)).toBe('Log 1 serving');
    expect(logLabel(0.5)).toBe('Log ½ serving');
    expect(logLabel(2)).toBe('Log 2 servings');
  });

  it('links Cook again to cooking filled from that pot', () => {
    expect(cookAgainPath('pot-kari-ayam')).toBe('/cook/new?recipe=pot-kari-ayam');
  });

  it('says when a dish still cooking was started', () => {
    expect(startedText(TODAY, TODAY)).toBe('Started today');
    expect(startedText('2026-10-15', TODAY)).toBe('Started yesterday');
    expect(startedText('2026-10-14', TODAY)).toBe('Started Wed');
    expect(startedText('2026-10-01', TODAY)).toBe('Started Thu 1 Oct');
  });

  it("writes a cooked pot's weights as estimates", () => {
    expect(cookedWeightText(1850, 6)).toBe('Cooked weight about 1,850 g · about 308 g a serving');
    expect(cookedWeightText(900, 0)).toBe('Cooked weight about 900 g');
  });

  it('shows a weight judged by eye or from a count as about, and leaves other amounts alone', () => {
    const row: PotIngredient = { ...blankIngredient('r'), name: 'Daging', amount: '850 g', grams: 850, gramsFrom: 'eye' };
    expect(shownIngredient(row).amount).toBe('about 850 g');
    expect(shownIngredient({ ...row, gramsFrom: 'count' }).amount).toBe('about 850 g');
    for (const gramsFrom of ['label', 'scale', 'typed'] as const) expect(shownIngredient({ ...row, gramsFrom }).amount).toBe('850 g');
    expect(shownIngredient({ ...row, amount: '1 ketul' }).amount).toBe('1 ketul');
    expect(shownIngredient({ ...blankIngredient('x'), amount: '1 tin' }).amount).toBe('1 tin');
  });
});

describe('applyIngredientEdit', () => {
  it('re-scales a known ingredient when its amount changes', () => {
    const next = applyIngredientEdit(AYAM!, { name: 'Ayam', amount: 'half ekor' }, false);
    expect(next).toMatchObject({ id: AYAM!.id, name: 'Ayam', amount: 'half ekor', source: 'catalogue' });
    expect(next?.macros.kcal).toBe(1075);
  });

  it('lets a typed kcal win and tags it as your correction', () => {
    const next = applyIngredientEdit(KENTANG!, { name: 'Kentang', amount: '4 biji', kcal: 400 }, false);
    expect(next).toMatchObject({ amount: '4 biji', source: 'yourCorrection' });
    expect(next?.macros.kcal).toBe(400);
  });

  it('keeps everything on a rename of a known ingredient', () => {
    const next = applyIngredientEdit(AYAM!, { name: 'Ayam kampung', amount: '1 ekor' }, false);
    expect(next).toMatchObject({ name: 'Ayam kampung', amount: '1 ekor', macros: AYAM!.macros });
  });

  it('reads a new row from its name and amount', () => {
    const blank = blankIngredient('new-1');
    expect(applyIngredientEdit(blank, { name: 'Telur', amount: '2 biji' }, true)).toMatchObject({
      id: 'new-1',
      name: 'Telur',
      amount: '2 biji',
      source: 'catalogue',
      macros: { kcal: 160 },
    });
    expect(applyIngredientEdit(blank, { name: 'Daun sup', amount: '' }, true)).toMatchObject({ name: 'Daun sup', source: 'aiGuess' });
    expect(applyIngredientEdit(blank, { name: 'minyak', amount: '2 sudu' }, true)).toMatchObject({ isOil: true, amount: '2 tbsp' });
    expect(applyIngredientEdit(blank, { name: '  ', amount: '2 biji' }, true)).toBeNull();
  });

  it('reads a renamed guess again', () => {
    const [guess] = splitRecipe('2 biji tomato') as PotIngredient[];
    const next = applyIngredientEdit(guess!, { name: 'Kentang', amount: '2 biji' }, false);
    expect(next).toMatchObject({ name: 'Kentang', source: 'catalogue', macros: { kcal: 230 } });
  });

  it('switches oil between the chips', () => {
    expect(withOilTbsp(OIL!, 2)).toMatchObject({ id: OIL!.id, name: 'Cooking oil', amount: '2 tbsp', isOil: true, macros: { kcal: 240 } });
  });
});

describe('applyIngredientEdit on a weight-based row', () => {
  /** The offline reader's flat placeholder (200 kcal per 100 g in real rows; 250 here). */
  const guess: PotIngredient = {
    id: 'w1',
    name: 'Daging',
    amount: '900 g',
    macros: { kcal: 2250, proteinG: 180, carbsG: 0, fatG: 170 },
    source: 'aiGuess',
    roughGuess: true,
    grams: 900,
    per100g: { kcal: 250, proteinG: 20, carbsG: 0, fatG: 18.9 },
    gramsFrom: 'scale',
    group: 'meat',
  };
  /** The same row as a photo read it: the values are the AI's for that food. */
  const photo: PotIngredient = { ...guess };
  delete photo.roughGuess;
  const label: PotIngredient = { ...photo, source: 'label' };

  /** Whatever happened, a row with per-100 g values still adds up. */
  const addsUp = (row: PotIngredient) => {
    if (row.per100g) expect(row.macros).toEqual(weighedMacros(row.per100g, row.grams));
    else {
      expect(row).not.toHaveProperty('grams');
      expect(row).not.toHaveProperty('gramsFrom');
    }
  };

  it('keeps the weight and values on a rename of a known ingredient', () => {
    const next = applyIngredientEdit(label, { name: 'Daging lembu', amount: '900 g' }, false)!;
    expect(next).toEqual({ ...label, name: 'Daging lembu' });
  });

  it.each(['Daging lembu', 'daging', 'Kentang', 'Pork belly slices', 'Rempah kari', 'Telur'])(
    'changes only the name when a row weighed from a photo is renamed to "%s"',
    (name) => {
      expect(applyIngredientEdit(photo, { name, amount: '900 g' }, false)).toEqual({ ...photo, name });
    },
  );

  it('keeps a photo’s waiting pack waiting, with its values, whatever it is renamed to', () => {
    const waiting: PotIngredient = { ...photo, amount: '', macros: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 } };
    delete waiting.grams;
    delete waiting.gramsFrom;
    for (const name of ['Cow ghee', 'Fish curry powder']) {
      expect(applyIngredientEdit(waiting, { name, amount: '' }, false)).toEqual({ ...waiting, name });
      // The same for a placeholder with a name the reader has no per-100 g values for.
    }
    const rough = applyIngredientEdit({ ...waiting, roughGuess: true }, { name: 'Fish curry powder', amount: '' }, false)!;
    expect(rough).not.toHaveProperty('grams');
    expect(rough.macros.kcal).toBe(0);
  });

  it('stops calling a figure a rough guess once it is your kcal or the catalogue’s', () => {
    expect(applyIngredientEdit(guess, { name: 'Daging', amount: '900 g', kcal: 1800 }, false)).not.toHaveProperty('roughGuess');
    expect(applyIngredientEdit(guess, { name: 'Kentang', amount: '900 g' }, false)).not.toHaveProperty('roughGuess');
    expect(applyIngredientEdit(guess, { name: 'Zzyzx', amount: '900 g' }, false)).toHaveProperty('roughGuess', true);
    // A new weight keeps the placeholder per-100 g values, so it still is one.
    expect(applyIngredientEdit(guess, { name: 'Daging', amount: '500 g' }, false)).toHaveProperty('roughGuess', true);
  });

  it('rescales from grams when only the amount changes', () => {
    const next = applyIngredientEdit(label, { name: 'Daging', amount: '500' }, false)!;
    expect(next).toMatchObject({ grams: 500, amount: '500 g', gramsFrom: 'typed', source: 'label', macros: { kcal: 1250 } });
    addsUp(next);
  });

  it('reads a renamed guess again, with the new food’s own values and group', () => {
    const next = applyIngredientEdit(guess, { name: 'Kentang', amount: '900 g' }, false)!;
    expect(next).toMatchObject({ name: 'Kentang', amount: '900 g', grams: 900, group: 'otherVeg', source: 'catalogue', gramsFrom: 'scale' });
    expect(next.per100g).not.toEqual(guess.per100g);
    addsUp(next);
  });

  it.each([
    ['Kentang', '2 biji'],
    ['Santan', '1 tin'],
    ['potong', '900 g'],
    ['Telur', '3'],
    ['Rempah kari', '900 g'],
  ])('leaves no old weight behind after renaming a guess to "%s" with "%s"', (name, amount) => {
    const next = applyIngredientEdit(guess, { name, amount }, false)!;
    expect(next.per100g).not.toEqual(guess.per100g);
    addsUp(next);
  });

  it('takes a bare number typed with a rename as grams', () => {
    const next = applyIngredientEdit(guess, { name: 'Kentang', amount: '300' }, false)!;
    expect(next).toMatchObject({ grams: 300, amount: '300 g', gramsFrom: 'typed' });
    addsUp(next);
  });

  it('keeps a row waiting for its weight waiting after a rename', () => {
    const waiting: PotIngredient = { ...guess, amount: '', macros: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 } };
    delete waiting.grams;
    delete waiting.gramsFrom;
    const next = applyIngredientEdit(waiting, { name: 'Kentang', amount: '' }, false)!;
    expect(next).toMatchObject({ name: 'Kentang', amount: '', group: 'otherVeg', macros: { kcal: 0 } });
    expect(next.per100g?.kcal).toBeCloseTo(76.7, 0);
    expect(next).not.toHaveProperty('grams');
  });

  it('keeps what else a row carries', () => {
    const row = { ...guess, photoId: 'p1', packGrams: 1000 };
    expect(applyIngredientEdit(row, { name: 'Kentang', amount: '900 g' }, false)).toMatchObject({ photoId: 'p1', packGrams: 1000 });
  });

  it('moves the per-100 g values with a typed kcal', () => {
    const next = applyIngredientEdit(label, { name: 'Daging', amount: '900 g', kcal: 1800 }, false)!;
    expect(next).toMatchObject({ source: 'yourCorrection', grams: 900, macros: { kcal: 1800 } });
    addsUp(next);
    expect(applyIngredientEdit(next, { name: 'Daging', amount: '450 g' }, false)?.macros.kcal).toBe(900);
  });

  it('gives a typed row its weight only while cooking', () => {
    const [typed] = splitRecipe('1 ekor ayam') as [PotIngredient];
    const edit = { name: 'Ayam', amount: '500 g' };
    expect(applyIngredientEdit(typed, edit, false)).not.toHaveProperty('grams');
    const cooking = applyIngredientEdit(typed, edit, false, { weights: true })!;
    expect(cooking).toMatchObject({ grams: 500, gramsFrom: 'typed', group: 'meat', macros: { kcal: 717 } });
    addsUp(cooking);
    expect(applyIngredientEdit(blankIngredient('n'), { name: 'ayam', amount: '500 g' }, true)).not.toHaveProperty('grams');
  });

  it('keeps a weighed oil row’s own values through the spoon chips', () => {
    const [oil] = splitRecipe('4 sudu minyak', { weights: true }) as [PotIngredient];
    const mine = applyIngredientEdit(oil, { name: oil.name, amount: oil.amount, kcal: 400 }, false)!;
    const two = withOilTbsp(mine, 2);
    expect(two).toMatchObject({ amount: '2 tbsp', grams: 27, source: 'yourCorrection', macros: { kcal: 200 } });
    addsUp(two);
    expect(withOilTbsp({ ...OIL!, grams: 54 }, 2)).not.toHaveProperty('grams');
  });
});
