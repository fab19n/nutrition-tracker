// @vitest-environment node
import type { IngredientGroup } from '@/domain/types';
import { typedRows } from './ingredients';
import {
  COOKED_FACTORS,
  WATER_ADDED_GRAMS,
  clampServings,
  cookedWeightCheck,
  cookedWeightInUse,
  photoDisagrees,
  predictCookedRange,
  rangeMiddle,
  servingFigures,
  servingsFromIngredients,
  servingsFromWeight,
} from './maths';
import type { CookDraft, CookIngredient, CookPotEstimate } from './types';

function weighed(grams: number | undefined, group: IngredientGroup | undefined, kcalPer100 = 100): CookIngredient {
  const row: CookIngredient = {
    id: `${group}-${grams}`,
    name: 'Row',
    amount: '',
    macros: { kcal: grams ? (grams * kcalPer100) / 100 : 0, proteinG: 0, carbsG: 0, fatG: 0 },
    source: 'aiGuess',
    per100g: { kcal: kcalPer100, proteinG: 0, carbsG: 0, fatG: 0 },
  };
  if (grams !== undefined) row.grams = grams;
  if (group) row.group = group;
  return row;
}

let seq = 0;
const typed = (text: string) => typedRows(text, () => `typed-${(seq += 1)}`);

describe('the cooked-weight starting values', () => {
  it('are the spec’s table', () => {
    expect(COOKED_FACTORS).toEqual({
      meat: { low: 0.65, high: 0.85 },
      fish: { low: 0.65, high: 0.85 },
      rawGrain: { low: 2.2, high: 3 },
      driedLegume: { low: 2, high: 3 },
      leafyVeg: { low: 0.4, high: 0.8 },
      otherVeg: { low: 0.75, high: 1 },
      liquid: { low: 0.5, high: 1 },
      oil: { low: 1, high: 1 },
      other: { low: 1, high: 1 },
    });
    expect(WATER_ADDED_GRAMS).toEqual({ none: { low: 0, high: 0 }, cups: { low: 250, high: 500 }, more: { low: 500, high: 1500 } });
  });

  it('never let liquid weigh more cooked than raw', () => {
    // Above 1, a hungrier grain could lower a total, and the two ends would stop being the least and the most.
    expect(COOKED_FACTORS.liquid.high).toBeLessThanOrEqual(1);
  });
});

describe('predictCookedRange', () => {
  const list = [weighed(1000, 'meat'), weighed(200, 'rawGrain'), weighed(100, 'oil')];
  // 650–850 + 440–600 + 100. The grain's own figure already holds 240–400 g of water.

  it.each([
    ['none', { low: 1190, high: 1550 }],
    ['cups', { low: 1195, high: 1650 }],
    ['more', { low: 1320, high: 2650 }],
    [undefined, { low: 1190, high: 1650 }],
  ] as const)('with water "%s"', (water, range) => {
    expect(predictCookedRange(list, water)).toEqual(range);
  });

  it.each([
    ['none', { low: 650, high: 850 }],
    ['cups', { low: 775, high: 1350 }],
    ['more', { low: 900, high: 2350 }],
    [undefined, { low: 650, high: 1350 }],
  ] as const)('adds all of water "%s" when nothing can soak it up', (water, range) => {
    expect(predictCookedRange([weighed(1000, 'meat')], water)).toEqual(range);
  });

  describe('water that rice, grains and dhal soak up', () => {
    it.each(['none', 'cups', undefined] as const)('doesn’t count twice in plain rice with water "%s"', (water) => {
      // 400 g raw rice is 880–1200 g cooked, water included.
      expect(predictCookedRange([weighed(400, 'rawGrain')], water)).toEqual({ low: 880, high: 1200 });
    });

    it('counts only what is left over when there is more than the rice can hold', () => {
      // Low: 500 g of water, 480 soaked up, half of the other 20 stays. High: 1500, 800 soaked up.
      expect(predictCookedRange([weighed(400, 'rawGrain')], 'more')).toEqual({ low: 890, high: 1900 });
    });

    it('agrees with an ordinary pot of rice, where it used to suggest twice the servings', () => {
      const range = predictCookedRange([weighed(400, 'rawGrain')], 'more');
      expect(range && photoDisagrees(900, range)).toBe(false);
    });

    it('soaks up santan listed as an ingredient before any of it adds weight', () => {
      // Nasi lemak: 200 g santan and the water together are still less than the rice holds.
      expect(predictCookedRange([weighed(400, 'rawGrain'), weighed(200, 'liquid')], 'cups')).toEqual({ low: 880, high: 1200 });
    });

    it('shares one lot of water between the santan and the chips, never soaking it up twice', () => {
      // 100 g dhal holds 100–200 g. Low: 200 + 500 water = 700 g, 600 left, half stays.
      // High: 200 + 1500 = 1700 g, 1500 left.
      expect(predictCookedRange([weighed(100, 'driedLegume'), weighed(200, 'liquid')], 'more')).toEqual({ low: 500, high: 1800 });
    });

    it('adds up what the rice and the dhal can each hold', () => {
      // 440–600 + 200–300; they hold 340–600 g, so 1500 g leaves 900 and 500 g leaves 160.
      expect(predictCookedRange([weighed(200, 'rawGrain'), weighed(100, 'driedLegume')], 'more')).toEqual({ low: 720, high: 1800 });
    });

    it('keeps a porridge, which is mostly the water left over, in range', () => {
      const range = predictCookedRange([weighed(100, 'rawGrain')], 'more');
      expect(range).toEqual({ low: 410, high: 1600 });
    });

    it('never lets more water, or more rice, lower either end', () => {
      const ends = (rice: number, water: 'none' | 'cups' | 'more') => predictCookedRange([weighed(rice, 'rawGrain')], water)!;
      for (const rice of [50, 100, 200, 400, 800, 1600]) {
        expect(ends(rice, 'cups').low).toBeGreaterThanOrEqual(ends(rice, 'none').low);
        expect(ends(rice, 'more').low).toBeGreaterThanOrEqual(ends(rice, 'cups').low);
        expect(ends(rice, 'more').high).toBeGreaterThanOrEqual(ends(rice, 'cups').high);
        expect(ends(rice * 2, 'more').low).toBeGreaterThanOrEqual(ends(rice, 'more').low);
        expect(ends(rice * 2, 'more').high).toBeGreaterThanOrEqual(ends(rice, 'more').high);
      }
    });
  });

  it.each([
    ['fish', 65, 85],
    ['driedLegume', 200, 300],
    ['leafyVeg', 40, 80],
    ['otherVeg', 75, 100],
    ['liquid', 50, 100],
    ['other', 100, 100],
  ] as const)('applies the %s factor', (group, low, high) => {
    expect(predictCookedRange([weighed(100, group)], 'none')).toEqual({ low, high });
  });

  it('is unknown while a weight-based row waits for its weight, whatever it is', () => {
    expect(predictCookedRange([weighed(500, 'meat'), weighed(undefined, 'liquid', 0)], 'none')).toBeNull();
  });

  it('is unknown for a meaningful typed row with no weight', () => {
    expect(predictCookedRange([weighed(500, 'meat'), ...typed('1 tin santan')], 'none')).toBeNull();
  });

  it('isn’t blocked by salt or the spice allowance', () => {
    expect(predictCookedRange([weighed(500, 'meat'), ...typed('garam, rempah kari, bawang')], 'none')).toEqual({ low: 325, high: 425 });
  });

  it('is unknown for a meaningful weight of an unknown kind, and counts a pinch as it is', () => {
    expect(predictCookedRange([weighed(500, 'meat'), weighed(100, undefined)], 'none')).toBeNull();
    expect(predictCookedRange([weighed(500, 'meat'), weighed(60, undefined, 0)], 'none')).toBeNull();
    expect(predictCookedRange([weighed(500, 'meat'), weighed(10, undefined, 100)], 'none')).toEqual({ low: 335, high: 435 });
  });

  it('is unknown with no weights at all, however much water', () => {
    expect(predictCookedRange([], 'more')).toBeNull();
    expect(predictCookedRange(typed('garam'), 'cups')).toBeNull();
  });
});

describe('photoDisagrees', () => {
  const range = { low: 1000, high: 2000 };
  it.each([
    [800, false],
    [799, true],
    [1000, false],
    [2000, false],
    [2400, false],
    [2401, true],
  ])('%s g against 1000–2000 g: %s', (likely, expected) => {
    expect(photoDisagrees(likely, range)).toBe(expected);
  });

  it('says nothing about a weight that isn’t one', () => {
    expect(photoDisagrees(Number.NaN, range)).toBe(false);
  });
});

describe('servings', () => {
  it('rounds the cooked weight by a typical serving', () => {
    expect(servingsFromWeight(2000, 250)).toBe(8);
    expect(servingsFromWeight(2125, 250)).toBe(9);
    expect(servingsFromWeight(2100, 250)).toBe(8);
  });

  it('keeps within 1 and 30', () => {
    expect(servingsFromWeight(50, 400)).toBe(1);
    expect(servingsFromWeight(100_000, 100)).toBe(30);
    expect(clampServings(0)).toBe(1);
    expect(clampServings(-3)).toBe(1);
    expect(clampServings(31)).toBe(30);
    expect(clampServings(Number.NaN)).toBeUndefined();
    expect(clampServings(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it.each([
    [0, 250],
    [2000, 0],
    [-1, 250],
    [2000, -250],
    [Number.NaN, 250],
    [2000, Number.NaN],
    [Number.POSITIVE_INFINITY, 250],
    [2000, Number.POSITIVE_INFINITY],
  ])('makes nothing up from %s g and %s g a serving', (cooked, serving) => {
    expect(servingsFromWeight(cooked, serving)).toBeUndefined();
  });

  it('can come from the middle of the ingredients’ range', () => {
    expect(rangeMiddle({ low: 1200, high: 2000 })).toBe(1600);
    expect(servingsFromIngredients({ low: 1200, high: 2000 }, 320)).toBe(5);
  });
});

describe('the servings screen', () => {
  const estimate: CookPotEstimate = {
    photoId: 'p',
    takenAt: '2026-10-16T11:00:00.000Z',
    isCookedFood: true,
    dishName: 'Kari',
    cookedGrams: { low: 2800, likely: 3000, high: 3200 },
    servingGrams: 300,
    basis: 'The pan and ladle.',
    notInList: [],
    confidence: 'medium',
  };
  const draft: CookDraft = {
    id: 'c',
    name: 'Kari',
    nameFrom: 'ai',
    startedAt: estimate.takenAt,
    updatedAt: estimate.takenAt,
    ingredients: [weighed(1000, 'meat', 200), weighed(200, 'rawGrain', 360)],
    oilTbsp: 2,
    water: 'none',
    potEstimate: estimate,
    servings: 10,
  };

  it('shows the weight per serving and the figures per serving', () => {
    const figures = servingFigures(draft);
    expect(figures).toMatchObject({ servings: 10, gramsPerServing: 300, total: { kcal: 2960 }, perServing: { kcal: 296 } });
    expect(servingFigures({ ...draft, servings: 7 })?.gramsPerServing).toBe(429);
  });

  it('never changes the pot total when the servings change', () => {
    const totals = [1, 3, 8, 30].map((n) => servingFigures(draft, n)?.total);
    expect(new Set(totals.map((t) => JSON.stringify(t))).size).toBe(1);
    expect(servingFigures({ ...draft, potEstimate: { ...estimate, cookedGrams: { low: 1, likely: 2, high: 3 } } })?.total.kcal).toBe(2960);
  });

  it('has nothing to show without servings, and no weight without a photo', () => {
    expect(servingFigures({ ...draft, servings: undefined })).toBeUndefined();
    expect(servingFigures(draft, 0)).toBeUndefined();
    const byHand = servingFigures({ ...draft, potEstimate: undefined }, 4);
    expect(byHand?.perServing.kcal).toBe(740);
    expect(byHand).not.toHaveProperty('gramsPerServing');
  });

  it('offers both when the photo and the ingredients disagree', () => {
    // 650–850 + 440–600 + 27 g oil = 1117–1477 g; 3000 g is far above.
    expect(cookedWeightCheck(draft)).toEqual({
      predicted: { low: 1117, high: 1477 },
      photo: { low: 2800, likely: 3000, high: 3200 },
      disagrees: true,
      unresolved: true,
      photoServings: 10,
      ingredientServings: 4,
    });
    expect(cookedWeightInUse(draft)).toBe(3000);
  });

  it('goes by the ingredients’ weight once chosen, and stops asking after any answer', () => {
    const chosen: CookDraft = { ...draft, weightChoice: 'ingredients', servings: 4 };
    expect(cookedWeightCheck(chosen)).toMatchObject({ disagrees: true, unresolved: false });
    expect(cookedWeightInUse(chosen)).toBe(1297);
    expect(servingFigures(chosen)?.gramsPerServing).toBe(324);
    expect(cookedWeightInUse({ ...draft, weightChoice: 'manual' })).toBe(3000);
  });

  it('has no weight to go by when the chosen ingredients can no longer predict', () => {
    const unknown: CookDraft = { ...draft, weightChoice: 'ingredients', ingredients: [...draft.ingredients, weighed(undefined, 'meat')] };
    // Not the photo's: it's the weight that was turned down.
    expect(cookedWeightInUse(unknown)).toBeUndefined();
    expect(servingFigures(unknown)).not.toHaveProperty('gramsPerServing');
    expect(cookedWeightInUse({ ...unknown, weightChoice: 'photo' })).toBe(3000);
    expect(cookedWeightCheck(unknown)).toMatchObject({ predicted: null, disagrees: false, unresolved: false, photoServings: 10 });
    expect(cookedWeightCheck(unknown)).not.toHaveProperty('ingredientServings');
  });

  describe('with “More” water, which has no real upper end', () => {
    // 200 g of rice: 440–1700 g with "More". A photo far under that still disagrees.
    const rice: CookDraft = {
      ...draft,
      ingredients: [weighed(200, 'rawGrain', 360)],
      oilTbsp: 0,
      water: 'more',
      potEstimate: { ...estimate, cookedGrams: { low: 250, likely: 300, high: 350 }, servingGrams: 200 },
      servings: 2,
    };

    it('still says the weights disagree, but puts no number forward from the ingredients', () => {
      const check = cookedWeightCheck(rice);
      expect(check).toMatchObject({ predicted: { low: 570, high: 1700 }, disagrees: true, unresolved: true, photoServings: 2 });
      expect(check).not.toHaveProperty('ingredientServings');
    });

    it('has no weight to go by if the ingredients were chosen before', () => {
      expect(cookedWeightInUse({ ...rice, weightChoice: 'ingredients' })).toBeUndefined();
      expect(cookedWeightInUse({ ...rice, weightChoice: 'photo' })).toBe(300);
    });

    it('does give one for a measured amount of water', () => {
      expect(cookedWeightCheck({ ...rice, water: 'cups' }).ingredientServings).toBe(3);
    });
  });

  describe('when the ingredients may put a number forward', () => {
    // A dropped "More" answer leaves the question unanswered, so unanswered can't be taken as little water.
    it.each([
      ['none', true],
      ['cups', true],
      ['more', false],
      [undefined, false],
    ] as const)('with water "%s": %s', (water, offered) => {
      const check = cookedWeightCheck({ ...draft, water });
      expect(check.predicted).not.toBeNull();
      expect(check.ingredientServings !== undefined).toBe(offered);
      expect(cookedWeightInUse({ ...draft, water, weightChoice: 'ingredients' }) !== undefined).toBe(offered);
    });
  });

  it('has only the prediction before there’s a photo', () => {
    expect(cookedWeightCheck({ ...draft, potEstimate: undefined })).toEqual({ predicted: { low: 1117, high: 1477 }, disagrees: false, unresolved: false });
    expect(cookedWeightInUse({ ...draft, potEstimate: undefined })).toBeUndefined();
  });
});
