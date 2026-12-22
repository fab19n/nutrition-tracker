import { compareVerdict, splitMeals, type ComparableMeal } from './compare';

describe('splitMeals', () => {
  it.each([
    ['grilled salmon or beef burger?', ['grilled salmon', 'beef burger']],
    ['either nasi lemak, teh o ais, or roti canai', ['nasi lemak, teh o ais', 'roti canai']],
    ['nasi kandar vs mee sup atau chicken rice', ['nasi kandar', 'mee sup', 'chicken rice']],
    ['nasi lemak\nroti canai\n', ['nasi lemak', 'roti canai']],
    ['burger or Burger or salmon', ['burger', 'salmon']],
    ['nasi lemak with or without egg', ['nasi lemak with or without egg']],
    ['2 or 3 roti canai', ['2 or 3 roti canai']],
    ['nasi lemak\nor roti canai', ['nasi lemak', 'roti canai']],
    ['satu atau dua roti canai', ['satu atau dua roti canai']],
    ['roti canai 2\n3 thosai', ['roti canai 2', '3 thosai']],
    ['roti canai 2 or 3 thosai', ['roti canai 2', '3 thosai']],
    ['roti canai 2 or 3', ['roti canai 2 or 3']],
    ['roti canai 2 or 3 or mee sup', ['roti canai 2 or 3', 'mee sup']],
    ['satay with 2 or 3 sticks', ['satay with 2 or 3 sticks']],
    ['nasi lemak with egg or without egg', ['nasi lemak with egg', 'nasi lemak without egg']],
    ['nasi lemak dengan telur atau tanpa telur', ['nasi lemak dengan telur', 'nasi lemak tanpa telur']],
    ['pork chop', ['pork chop']],
    ['salmon or ', ['salmon']],
    ['', []],
  ])('%j', (text, meals) => {
    expect(splitMeals(text)).toEqual(meals);
  });
});

const salmon: ComparableMeal = { name: 'Salmon', kcal: 430, proteinG: 38 };
const burger: ComparableMeal = { name: 'Burger', kcal: 560, proteinG: 25 };
const kandar: ComparableMeal = { name: 'Nasi kandar', kcal: 950, proteinG: 40 };

describe('compareVerdict', () => {
  it('needs two meals', () => {
    expect(compareVerdict([salmon], 570)).toBeUndefined();
  });

  it('says what sets apart the meals that fit', () => {
    expect(compareVerdict([salmon, burger], 570)).toBe('Both fit. Salmon has the most protein (~38g) and is the lightest (~430 kcal).');
    expect(compareVerdict([salmon, { ...burger, proteinG: 50 }], 570)).toBe('Both fit. Burger has the most protein (~50g), and Salmon is the lightest (~430 kcal).');
    expect(compareVerdict([salmon, burger, kandar], 570)).toBe('2 of 3 fit. Of those, Salmon has the most protein (~38g) and is the lightest (~430 kcal).');
    expect(compareVerdict([salmon, burger, kandar], 1000)).toBe('All 3 fit. Salmon and Nasi kandar have the most protein (~40g), and Salmon is the lightest (~430 kcal).');
  });

  it('names the only one that fits, without "only" when a meal is missing', () => {
    expect(compareVerdict([salmon, burger], 500)).toBe("Only Salmon fits in what's left today.");
    expect(compareVerdict([salmon, burger], 500, true)).toBe("Salmon fits in what's left today.");
  });

  it('gives the lightest when none fits, over budget included', () => {
    expect(compareVerdict([salmon, burger], 100)).toBe("Neither fits in what's left today. Salmon has the most protein (~38g) and is the lightest (~430 kcal).");
    expect(compareVerdict([salmon, burger, kandar], -50)).toBe("None of them fits in what's left today. Salmon and Nasi kandar have the most protein (~40g), and Salmon is the lightest (~430 kcal).");
    expect(compareVerdict([{ name: 'A', kcal: 600, proteinG: 50 }, { name: 'B', kcal: 610, proteinG: 10 }], 300)).toBe("Neither fits in what's left today. A has the most protein (~50g).");
  });

  it('says nothing about fitting without a budget', () => {
    expect(compareVerdict([salmon, burger], null)).toBe('Salmon has the most protein (~38g) and is the lightest (~430 kcal).');
  });

  it("doesn't read a difference into close estimates or unknown protein", () => {
    expect(compareVerdict([salmon, { name: 'Tuna', kcal: 460, proteinG: 36 }], 570)).toBe('Both fit. They come out about the same.');
    expect(compareVerdict([salmon, { name: 'Pie', kcal: 560 }], 570)).toBe('Both fit. Salmon is the lightest (~430 kcal).');
    expect(compareVerdict([salmon, { name: 'Pie', kcal: 440 }], 570)).toBe('Both fit. They come out about the same in calories.');
    expect(compareVerdict([salmon, { name: 'Pie', kcal: 440 }, kandar], 570)).toBe('2 of 3 fit, and those come out about the same in calories.');
    expect(compareVerdict([salmon, { name: 'Tuna', kcal: 460, proteinG: 36 }, kandar], 570)).toBe('2 of 3 fit, and those come out about the same.');
  });

  it("doesn't let two close meals hide a much heavier third", () => {
    const meals = [{ name: 'A', kcal: 500, proteinG: 30 }, { name: 'B', kcal: 510, proteinG: 32 }, { name: 'C', kcal: 900, proteinG: 31 }];
    expect(compareVerdict(meals, 1000)).toBe('All 3 fit. A and B are the lightest (~500 kcal).');
  });
});
