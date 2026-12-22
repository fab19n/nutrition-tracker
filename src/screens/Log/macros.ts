import { fmtMacros } from '@/domain/format';
import { hasMacros, mealMacros } from '@/domain/meal';
import type { MealLog } from '@/domain/types';

/**
 * "32g protein · 80g carbs · 20g fat" for a meal, your share as eaten. "At least" when an item has
 * only the kcal you typed or still waits for its estimate, and undefined when none says anything.
 */
export function mealMacrosLabel(meal: Pick<MealLog, 'items' | 'finished'>): string | undefined {
  const known = meal.items.filter((item) => hasMacros(item) && !item.pendingEstimate);
  if (known.length === 0) return undefined;
  const text = fmtMacros(mealMacros({ items: known, finished: meal.finished }));
  return known.length < meal.items.length ? `At least ${text}` : text;
}
