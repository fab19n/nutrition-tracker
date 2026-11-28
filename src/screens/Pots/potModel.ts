/**
 * Copy and edit rules shared by the Pots screens (S26–S28). Pure, so they're tested on their own.
 */
import { PATHS } from '@/app/paths';
import type { IngredientEdit } from '@/components/IngredientRow/IngredientRow';
import { servingsText } from '@/components/PotCard/PotCard';
import type { PotState } from '@/db/pots';
import { daysBetween, weekdayIndex } from '@/domain/day';
import { fmtApprox, fmtDayShort, fmtInt, fmtRelativeDay, roundTo10 } from '@/domain/format';
import type { LogicalDay, PotIngredient } from '@/domain/types';
import {
  OIL_GRAMS_PER_TBSP,
  ingredientFromText,
  oilIngredient,
  quantityText,
  reestimateIngredient,
  weighedMacros,
  weightText,
  withIngredientKcal,
} from '@/estimate/recipe';

/** An example of typed ingredients, for the box they're typed into. */
export const RECIPE_PLACEHOLDER = '1 ekor ayam, 1 tin santan, 3 kentang, 4 sudu minyak…';

/** "?recipe=<potId>": cooking opens filled with that recipe's ingredients and weights (Cook again). */
export function cookAgainPath(potId: string): string {
  return `${PATHS.cookNew}?${new URLSearchParams({ recipe: potId }).toString()}`;
}

const WEEKDAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** "Cooked weight about 1,850 g · about 230 g a serving": both are estimates from the pot photo. */
export function cookedWeightText(cookedGrams: number, servings: number): string {
  const weight = `Cooked weight about ${fmtInt(cookedGrams)} g`;
  return servings > 0 ? `${weight} · about ${fmtInt(cookedGrams / servings)} g a serving` : weight;
}

/**
 * An ingredient as Pot detail shows it: a weight judged by eye or worked out from a count reads
 * "about 850 g". One you typed, or read off a label or a scale, stands as it is.
 */
export function shownIngredient<T extends PotIngredient>(ingredient: T): T {
  const judged = ingredient.gramsFrom === 'eye' || ingredient.gramsFrom === 'count';
  if (!judged || ingredient.grams === undefined || ingredient.amount !== weightText(ingredient.grams)) return ingredient;
  return { ...ingredient, amount: `about ${ingredient.amount}` };
}

/** "~500": estimates are rounded to 10. */
export function kcalText(kcal: number): string {
  return fmtApprox(roundTo10(kcal));
}

/** "Clears Sunday", "Clears tomorrow", "Clears today", "Cleared"; further out, "Clears Fri 23 Oct". */
export function clearsText(state: PotState, expiresOn: LogicalDay, today: LogicalDay): string {
  if (state === 'cleared') return 'Cleared';
  if (state === 'clearsToday') return 'Clears today';
  const offset = daysBetween(today, expiresOn);
  if (offset === 1) return 'Clears tomorrow';
  if (offset > 1 && offset < 7) return `Clears ${WEEKDAY_LONG[weekdayIndex(expiresOn)] ?? fmtDayShort(expiresOn)}`;
  return `Clears ${fmtDayShort(expiresOn)}`;
}

/** "cooked today", "cooked Wed", "cooked Thu 1 Oct". */
export function cookedText(cookedOn: LogicalDay, today: LogicalDay): string {
  const day = fmtRelativeDay(cookedOn, today);
  return `cooked ${day === 'Today' || day === 'Yesterday' || day === 'Tomorrow' ? day.toLowerCase() : day}`;
}

/** "Started today", "Started Wed", "Started Thu 1 Oct": the day a dish still cooking was begun. */
export function startedText(startedOn: LogicalDay, today: LogicalDay): string {
  return `Started ${cookedText(startedOn, today).slice('cooked '.length)}`;
}

/** The toast after logging from a pot: "Saved · ~500 kcal · 2 left". */
export function servingToast(kcal: number, servingsLeft: number): string {
  const left = servingsLeft > 0 ? `${servingsText(servingsLeft)} left` : 'none left';
  return `Saved · ${kcalText(kcal)} kcal · ${left}`;
}

/** "Log 1 serving", "Log ½ serving", "Log 2 servings". */
export function logLabel(servings: number): string {
  return `Log ${servingsText(servings)} ${servings > 1 ? 'servings' : 'serving'}`;
}

/** A blank row for "+ Add ingredient". */
export function blankIngredient(id: string): PotIngredient {
  return { id, name: '', amount: '', macros: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 }, source: 'aiGuess' };
}

/**
 * Applies what the row editor handed back. A new row, or a renamed guess of the offline reader's,
 * is read again from its name and amount; a changed amount re-scales a known ingredient; a typed
 * kcal wins over both. Renaming a row weighed from a photo changes the name alone: its per-100 g
 * values are the AI's for that food, and the offline reader would put a flat guess in their place.
 * A re-read leaves no old grams or per100g behind: a weight-based row (one with per100g) rescales
 * from them, or takes the new reading's weight, or drops them. Returns null for a new row left
 * without a name. `weights` (cooking a meal) also gives a re-read row its weight and group where
 * the text says them. Anything else on the row (a cook's photo, pack size…) stays.
 */
export function applyIngredientEdit<T extends PotIngredient>(
  ingredient: T,
  edit: IngredientEdit,
  isNew: boolean,
  opts: { weights?: boolean } = {},
): T | null {
  const name = edit.name.trim() || ingredient.name.trim();
  if (!name) return null;
  const amount = edit.amount.trim();
  const renamed = name !== ingredient.name;

  // A guess the offline reader made: typed with no weight, or its flat placeholder. (A guess with
  // per-100 g values of its own is a photo's.)
  const offlineGuess = ingredient.source === 'aiGuess' && (ingredient.per100g === undefined || ingredient.roughGuess === true);
  let next: T;
  if (isNew || (renamed && offlineGuess)) {
    next = readAgain(ingredient, name, amount, opts.weights === true);
  } else {
    next = { ...ingredient, name };
    if (amount !== ingredient.amount) {
      next = reestimateIngredient(next, amount);
      if (opts.weights && !next.per100g) next = withTypedWeight(next);
    }
  }
  if (edit.kcal !== undefined) next = withIngredientKcal(next, edit.kcal);
  return next;
}

/** The row with nothing that came from what it was read as: its weight, per-100 g values and oil flag. */
function unread<T extends PotIngredient>(ingredient: T): T {
  const bare = { ...ingredient };
  delete bare.grams;
  delete bare.per100g;
  delete bare.gramsFrom;
  delete bare.isOil;
  delete bare.roughGuess;
  return bare;
}

/** A new or renamed row, read from its name and amount. */
function readAgain<T extends PotIngredient>(ingredient: T, name: string, amount: string, weights: boolean): T {
  const weighed = ingredient.per100g !== undefined;
  // A row waiting for its weight must not come back with the catalogue's usual portion: only the
  // new name's per-100 g values are read, and it goes on waiting.
  if (weighed && !amount) {
    const per = ingredientFromText(`100 g ${name}`, ingredient.id, { weights: true });
    // A name with no per-100 g values to give (the spice allowance) changes the name alone.
    if (!per?.per100g) return { ...ingredient, name, amount };
    const next: T = { ...unread(ingredient), name, amount, per100g: per.per100g, source: per.source, macros: weighedMacros(per.per100g, undefined) };
    if (per.group) next.group = per.group;
    if (per.isOil) next.isOil = true;
    if (per.roughGuess) next.roughGuess = true;
    return next;
  }
  // A bare number typed on a weight-based row is grams, not that many pieces.
  const text = weighed && /^\d+(?:[.,]\d+)?$/.test(amount) ? `${amount} g` : amount;
  const read = ingredientFromText(`${text} ${name}`, ingredient.id, { weights: weights || weighed });
  // Nothing to read: the old kcal stays, and a placeholder goes on saying it is one.
  if (!read) return { ...unread(ingredient), name, amount, ...(ingredient.roughGuess ? { roughGuess: true } : {}) };
  const next: T = { ...unread(ingredient), ...read, name, amount: read.isOil || !amount ? read.amount : text };
  // The same weight as before keeps where it came from (a scale reading stays a scale reading).
  if (ingredient.gramsFrom && next.grams !== undefined && next.grams === ingredient.grams) next.gramsFrom = ingredient.gramsFrom;
  return next;
}

/** Gives a row whose new amount says a weight that weight, when the catalogue can stand behind it. */
function withTypedWeight<T extends PotIngredient>(ingredient: T): T {
  const read = ingredientFromText(`${ingredient.amount} ${ingredient.name}`, ingredient.id, { weights: true });
  if (!read?.per100g || read.grams === undefined || read.source === 'aiGuess') return ingredient;
  const next: T = { ...ingredient, grams: read.grams, per100g: read.per100g, macros: read.macros, source: read.source, gramsFrom: 'typed' };
  delete next.roughGuess;
  if (read.group) next.group = read.group;
  return next;
}

/** The oil row after a spoon chip: same id and name, that many tablespoons. */
export function withOilTbsp(ingredient: PotIngredient, tbsp: number): PotIngredient {
  const name = ingredient.name || 'Cooking oil';
  // A weight-based oil row keeps its own per-100 g values (a label's, or your correction).
  if (ingredient.per100g) {
    const grams = tbsp * OIL_GRAMS_PER_TBSP;
    return { ...ingredient, name, amount: `${quantityText(tbsp)} tbsp`, grams, gramsFrom: 'typed', macros: weighedMacros(ingredient.per100g, grams) };
  }
  const next: PotIngredient = { ...oilIngredient(tbsp, ingredient.id), name };
  if (ingredient.group) next.group = ingredient.group;
  return next;
}
