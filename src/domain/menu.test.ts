import { menuOrderNote, menuVerdict, orderDishes, type RankedDish } from './menu';

type Dish = RankedDish & { name: string };
const DISHES: Dish[] = [
  { name: 'Carbonara', kcal: 900, proteinG: 30 },
  { name: 'Salad', kcal: 350, proteinG: 12 },
  { name: 'Burger', kcal: 700, proteinG: 32 },
  { name: 'Salmon', kcal: 570, proteinG: 38 },
  { name: 'Set A', kcal: 400 },
];
const names = (left: number | null) => orderDishes(DISHES, left, (d) => d).map((d) => d.name);

describe('orderDishes', () => {
  it('puts what fits first by protein, then the rest from the lightest', () => {
    expect(names(570)).toEqual(['Salmon', 'Salad', 'Set A', 'Burger', 'Carbonara']);
  });
  it('is lightest first when nothing fits', () => {
    expect(names(-50)).toEqual(['Salad', 'Set A', 'Salmon', 'Burger', 'Carbonara']);
  });
  it("keeps the menu's order without a budget", () => {
    expect(names(null)).toEqual(DISHES.map((d) => d.name));
  });
  it('compares unrounded calories, as Review does', () => {
    const near = [{ kcal: 570.4 }, { kcal: 570 }];
    expect(orderDishes(near, 570, (d) => d)).toEqual([{ kcal: 570 }, { kcal: 570.4 }]);
  });
});

describe('menuVerdict and menuOrderNote', () => {
  it.each([
    [[300, 600, 900], 570, "1 of 3 dishes fits in what's left today.", 'What fits comes first, most protein on top.'],
    [[300, 500, 900], 570, "2 of 3 dishes fit in what's left today.", 'What fits comes first, most protein on top.'],
    [[300, 500], 570, "All 2 dishes fit in what's left today.", 'Most protein first.'],
    [[700, 900], 570, "None of the 2 dishes fits in what's left today.", 'Lightest first.'],
    [[300], 570, "This dish fits in what's left today.", undefined],
    [[700], 570, "This dish doesn't fit in what's left today.", undefined],
    [[300, 900], null, undefined, undefined],
    [[], 570, undefined, undefined],
  ])('%j with %j left', (kcals, left, verdict, note) => {
    expect(menuVerdict(kcals, left)).toBe(verdict);
    expect(menuOrderNote(kcals, left)).toBe(note);
  });
});
