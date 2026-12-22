/**
 * Putting a menu in order against what's left today (S50). The same fit as Meal ideas and the
 * comparison (fitFor, on unrounded calories), so no two screens disagree about a dish.
 */
import { fmtInt } from './format';
import { fitFor } from './suggestions';

export interface RankedDish {
  /** Best guess for one person, not rounded. */
  kcal: number;
  /** Undefined when the dish's protein isn't known. */
  proteinG?: number;
}

/**
 * What fits first, most protein on top; then the rest, lightest first. Without a budget (`left`
 * null) the menu keeps its own order. Ties keep the menu's order too.
 */
export function orderDishes<T>(dishes: readonly T[], left: number | null, numbers: (dish: T) => RankedDish): T[] {
  if (left === null) return [...dishes];
  const rows = dishes.map((dish) => ({ dish, ...numbers(dish) }));
  const fits = rows.filter((row) => fitFor(row.kcal, left) === 'fits');
  const rest = rows.filter((row) => fitFor(row.kcal, left) !== 'fits');
  fits.sort((a, b) => (b.proteinG ?? -1) - (a.proteinG ?? -1) || a.kcal - b.kcal);
  rest.sort((a, b) => a.kcal - b.kcal);
  return [...fits, ...rest].map((row) => row.dish);
}

/** "5 of 12 dishes fit in what's left today.", or undefined without a budget or dishes. */
export function menuVerdict(kcals: readonly number[], left: number | null): string | undefined {
  if (left === null || kcals.length === 0) return undefined;
  const fitting = kcals.filter((kcal) => fitFor(kcal, left) === 'fits').length;
  if (kcals.length === 1) return fitting === 1 ? "This dish fits in what's left today." : "This dish doesn't fit in what's left today.";
  if (fitting === 0) return `None of the ${fmtInt(kcals.length)} dishes fits in what's left today.`;
  if (fitting === kcals.length) return `All ${fmtInt(kcals.length)} dishes fit in what's left today.`;
  return `${fmtInt(fitting)} of ${fmtInt(kcals.length)} dishes ${fitting === 1 ? 'fits' : 'fit'} in what's left today.`;
}

/** How the list is ordered, in a few words; undefined when it's in the menu's own order. */
export function menuOrderNote(kcals: readonly number[], left: number | null): string | undefined {
  if (left === null || kcals.length < 2) return undefined;
  const fitting = kcals.filter((kcal) => fitFor(kcal, left) === 'fits').length;
  if (fitting === 0) return 'Lightest first.';
  return fitting === kcals.length ? 'Most protein first.' : 'What fits comes first, most protein on top.';
}
