/** Make my plate's amounts. Pure, so they're tested on their own. */
import { servingsText } from '@/components/PotCard/PotCard';
import { potServingKcal } from '@/db/pots';
import type { Id, LogicalDay, MealItem, Pot } from '@/domain/types';

/** The most of one extra the + button reaches. */
export const MAX_EXTRA_QUANTITY = 20;

/**
 * How unsure a pot serving's kcal is, for the likely range. The same figure logging a pot saves on
 * the meal (db/actions.ts), so the range here is the one the saved meal shows.
 */
const POT_RANGE_UNCERTAINTY = 0.15;

/** The next half step up, never past `max` (which needn't be a half step: a pot can hold 1.3). */
export function halfStepUp(value: number, max: number): number {
  return Math.min(max, (Math.floor(value * 2 + 1e-6) + 1) / 2);
}

/** The next half step down, never below `min`. */
export function halfStepDown(value: number, min = 0): number {
  return Math.max(min, (Math.ceil(value * 2 - 1e-6) - 1) / 2);
}

/** "½", "1", "1½"; an odd amount (left by an edited meal) keeps its decimals. */
export function amountText(n: number): string {
  return Math.abs(n * 2 - Math.round(n * 2)) < 1e-6 ? servingsText(n) : String(Math.round(n * 100) / 100);
}

/** "None", "½ serving", "1 serving", "1½ servings". */
export function plateServingsText(n: number): string {
  if (n <= 0) return 'None';
  return `${amountText(n)} ${n > 1 ? 'servings' : 'serving'}`;
}

/**
 * Servings of a pot on the plate: what you chose, else 1 for a pot cooked today or just saved, and
 * 0 for an older one. On a meal dated before a pot was cooked ("last night") it starts at 0 too:
 * nothing is taken from it unless you say. Never more than is left, however that changes while the
 * screen is open.
 */
export function plateAmount(
  pot: Pick<Pot, 'id' | 'cookedOn' | 'servingsLeft'>,
  chosen: Readonly<Record<Id, number>>,
  today: LogicalDay,
  savedPotId?: Id,
  mealDay: LogicalDay = today,
): number {
  const fresh = pot.cookedOn === today && pot.cookedOn <= mealDay;
  const wanted = chosen[pot.id] ?? (fresh || pot.id === savedPotId ? 1 : 0);
  return Math.max(0, Math.min(wanted, pot.servingsLeft));
}

/** A pot's share of the plate as a meal line, for the total and the likely range (never saved). */
export function platePreviewItem(pot: Pot, servings: number): MealItem {
  return {
    id: pot.id,
    name: pot.name,
    unitMacros: { kcal: potServingKcal(pot), proteinG: 0, carbsG: 0, fatG: 0 },
    quantity: servings,
    uncertainty: POT_RANGE_UNCERTAINTY,
    source: 'catalogue',
  };
}
