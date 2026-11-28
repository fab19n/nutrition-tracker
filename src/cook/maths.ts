/**
 * Servings and the cooked-weight check (design/cook-a-meal-spec.md §2, §3.5, §4.2, §4.3). Pure.
 *
 * Ingredients set the pot's total; the cooked photo only sets how many ways it's split. Nothing
 * here changes the total.
 *
 * The factors and water ranges below are UNTESTED STARTING VALUES with no source yet. They only
 * decide whether to warn that the photo and the ingredients disagree. Check them against a few
 * weighed cooks before relying on that warning (spec §11).
 */
import { scaleMacros } from '@/domain/meal';
import type { IngredientGroup, Macros } from '@/domain/types';
import { SERVINGS_LIMIT } from '@/db/pots';
import { isSpiceAllowance } from '@/estimate/recipe';
import { cookTotal, effectiveIngredients } from './ingredients';
import type { CookDraft, CookIngredient, WaterAnswer } from './types';

export interface GramRange {
  low: number;
  high: number;
}

/** Cooked weight ÷ raw weight. UNTESTED starting values. */
export const COOKED_FACTORS: Readonly<Record<IngredientGroup, GramRange>> = {
  meat: { low: 0.65, high: 0.85 },
  fish: { low: 0.65, high: 0.85 },
  /** Raw rice and dried grains. */
  rawGrain: { low: 2.2, high: 3.0 },
  /** Dhal. */
  driedLegume: { low: 2.0, high: 3.0 },
  leafyVeg: { low: 0.4, high: 0.8 },
  otherVeg: { low: 0.75, high: 1.0 },
  /** Water, santan and other liquids. */
  liquid: { low: 0.5, high: 1.0 },
  oil: { low: 1.0, high: 1.0 },
  other: { low: 1.0, high: 1.0 },
};

/** Grams of water each chip means, before the liquid factor. UNTESTED starting values. */
export const WATER_ADDED_GRAMS: Readonly<Record<WaterAnswer, GramRange>> = {
  none: { low: 0, high: 0 },
  cups: { low: 250, high: 500 },
  more: { low: 500, high: 1500 },
};

/**
 * The groups whose factor already holds water they soaked up in the pot: 1 g of rice at 2.2 is the
 * gram itself and 1.2 g of water or santan. Only liquid beyond that adds to the cooked weight.
 */
const SOAKS_UP: ReadonlySet<IngredientGroup> = new Set<IngredientGroup>(['rawGrain', 'driedLegume']);

/** Water not answered: anything from none up to the most "1–2 cups" means. */
export const WATER_UNANSWERED_GRAMS: GramRange = { low: 0, high: WATER_ADDED_GRAMS.cups.high };

/** The photo disagrees when its likely weight is more than this far outside the range (a share of the bound it passed). */
export const DISAGREE_MARGIN = 0.2;

/**
 * What a row may bring without a weight (or a group) and not matter to the cooked weight: salt,
 * a pinch of something. More than this and the check is not made at all, rather than guessed.
 */
export const NEGLIGIBLE_KCAL = 25;
/** A row of unknown food group counts at its own weight only when it's this light (and negligible in kcal). */
export const NEGLIGIBLE_GRAMS = 50;

/**
 * The cooked-weight range the ingredients predict, or null when it can't honestly be predicted.
 * `ingredients` is effectiveIngredients(draft).
 *
 * Liquid is pooled: rows in the `liquid` group (santan, stock) and the water answer. Rice, grains
 * and dhal soak it up first, as much as their own factor already counts (SOAKS_UP). Only what's
 * left over is added, times the liquid factor. Each end uses that end's factors and water; more of
 * any of them never lowers the total, so those two ends really are the least and the most.
 *
 * The rule for a meaningful ingredient (never guessed at):
 * - A weight-based row still waiting for its weight: null (its 0 kcal is not a small amount).
 * - A typed row with no weight: null, unless it brings at most NEGLIGIBLE_KCAL (salt) or it is
 *   the spice allowance ("Rempah and bawang"), whose weight is lost in a pot. Those add nothing.
 * - A row with a weight but no food group: null, unless it's negligible in both kcal and grams
 *   (it then counts at its own weight).
 * - No row with a weight at all: null (water alone predicts nothing).
 */
export function predictCookedRange(ingredients: readonly CookIngredient[], water: WaterAnswer | undefined): GramRange | null {
  let low = 0;
  let high = 0;
  let liquid = 0;
  /** Liquid already inside the rice and dhal figures, at each end. */
  const soaked: GramRange = { low: 0, high: 0 };
  let weighed = 0;
  for (const row of ingredients) {
    const grams = row.grams;
    if (grams === undefined || !Number.isFinite(grams) || grams < 0) {
      if (row.per100g !== undefined) return null;
      if (row.macros.kcal <= NEGLIGIBLE_KCAL || isSpiceAllowance(row)) continue;
      return null;
    }
    if (row.group === undefined && (row.macros.kcal > NEGLIGIBLE_KCAL || grams > NEGLIGIBLE_GRAMS)) return null;
    const group = row.group ?? 'other';
    if (grams > 0) weighed += 1;
    if (group === 'liquid') {
      liquid += grams;
      continue;
    }
    const factor = COOKED_FACTORS[group];
    low += grams * factor.low;
    high += grams * factor.high;
    if (SOAKS_UP.has(group)) {
      soaked.low += grams * (factor.low - 1);
      soaked.high += grams * (factor.high - 1);
    }
  }
  if (weighed === 0) return null;
  const added = water === undefined ? WATER_UNANSWERED_GRAMS : WATER_ADDED_GRAMS[water];
  low += Math.max(0, liquid + added.low - soaked.low) * COOKED_FACTORS.liquid.low;
  high += Math.max(0, liquid + added.high - soaked.high) * COOKED_FACTORS.liquid.high;
  return { low: Math.round(low), high: Math.round(high) };
}

/** Whether the photo's likely weight is more than 20% below the range's low or above its high. */
export function photoDisagrees(likelyGrams: number, range: GramRange): boolean {
  if (!Number.isFinite(likelyGrams)) return false;
  // A hair of slack, so exactly 20% out (in decimals) doesn't count.
  return likelyGrams < range.low * (1 - DISAGREE_MARGIN) - 1e-6 || likelyGrams > range.high * (1 + DISAGREE_MARGIN) + 1e-6;
}

export function rangeMiddle(range: GramRange): number {
  return (range.low + range.high) / 2;
}

/** A whole number of servings within what a pot allows (1–30); undefined for something that isn't a number. */
export function clampServings(servings: number): number | undefined {
  if (!Number.isFinite(servings)) return undefined;
  return Math.min(SERVINGS_LIMIT.max, Math.max(SERVINGS_LIMIT.min, Math.round(servings)));
}

/**
 * servings = round(cooked weight ÷ a typical serving), kept within 1–30. Undefined when either
 * weight isn't a positive number: there is nothing to divide, so nothing is made up.
 */
export function servingsFromWeight(cookedGrams: number, servingGrams: number): number | undefined {
  if (!(cookedGrams > 0) || !(servingGrams > 0) || !Number.isFinite(cookedGrams) || !Number.isFinite(servingGrams)) return undefined;
  return clampServings(cookedGrams / servingGrams);
}

/** "Use the ingredients": the middle of the predicted range ÷ a typical serving. */
export function servingsFromIngredients(range: GramRange, servingGrams: number): number | undefined {
  return servingsFromWeight(rangeMiddle(range), servingGrams);
}

/**
 * The range the ingredients may put a single figure on ("Use the ingredients"): only once the water
 * is answered with "None" or "1–2 cups". "More" has no real upper end (three cups, or a porridge
 * pot), so the middle of its range is mostly made up. An unanswered question may be a "More" that
 * was dropped when water joined the list. Too many servings means too few kcal on each. The range
 * still decides whether to warn.
 */
function figureRange(draft: CookDraft, predicted: GramRange | null): GramRange | undefined {
  const measured = draft.water === 'none' || draft.water === 'cups';
  return predicted !== null && measured ? predicted : undefined;
}

export interface CookedWeightCheck {
  /** From the ingredients and the water answer; null when it can't be predicted. */
  predicted: GramRange | null;
  /** The photo's reading; absent before there is one. */
  photo?: { low: number; likely: number; high: number };
  /** The photo's likely weight is more than 20% outside the predicted range. */
  disagrees: boolean;
  /**
   * They disagree and nothing has been chosen yet: show both, with "Use the photo", "Use the
   * ingredients" and − / +.
   */
  unresolved: boolean;
  /** What each choice would set the servings to. */
  photoServings?: number;
  ingredientServings?: number;
}

export function cookedWeightCheck(draft: CookDraft): CookedWeightCheck {
  const predicted = predictCookedRange(effectiveIngredients(draft), draft.water);
  const estimate = draft.potEstimate;
  if (!estimate) return { predicted, disagrees: false, unresolved: false };
  const disagrees = predicted !== null && photoDisagrees(estimate.cookedGrams.likely, predicted);
  const check: CookedWeightCheck = {
    predicted,
    photo: { ...estimate.cookedGrams },
    disagrees,
    unresolved: disagrees && draft.weightChoice === undefined,
  };
  const photoServings = servingsFromWeight(estimate.cookedGrams.likely, estimate.servingGrams);
  if (photoServings !== undefined) check.photoServings = photoServings;
  const figure = figureRange(draft, predicted);
  const ingredientServings = figure ? servingsFromIngredients(figure, estimate.servingGrams) : undefined;
  if (ingredientServings !== undefined) check.ingredientServings = ingredientServings;
  return check;
}

/**
 * The cooked weight the screen goes by: the photo's likely weight, or the middle of the
 * ingredients' range once you chose that. Undefined without a pot photo reading, and when you chose
 * the ingredients and they can't give a figure any more: the photo's weight is the one you turned
 * down, so no weight is shown or saved.
 */
export function cookedWeightInUse(draft: CookDraft): number | undefined {
  const estimate = draft.potEstimate;
  if (!estimate) return undefined;
  if (draft.weightChoice === 'ingredients') {
    const figure = figureRange(draft, predictCookedRange(effectiveIngredients(draft), draft.water));
    return figure ? Math.round(rangeMiddle(figure)) : undefined;
  }
  return estimate.cookedGrams.likely;
}

export interface ServingFigures {
  servings: number;
  /** The whole pot: the same whatever the servings are. */
  total: Macros;
  perServing: Macros;
  /** Cooked weight ÷ servings, to the gram; absent without a pot photo reading. */
  gramsPerServing?: number;
}

/** What the servings screen shows for a number of servings (default: the cook's); undefined while there is none. */
export function servingFigures(draft: CookDraft, servings: number | undefined = draft.servings): ServingFigures | undefined {
  if (servings === undefined || !Number.isFinite(servings) || servings <= 0) return undefined;
  const total = cookTotal(draft);
  const figures: ServingFigures = { servings, total, perServing: scaleMacros(total, 1 / servings) };
  const cooked = cookedWeightInUse(draft);
  if (cooked !== undefined) figures.gramsPerServing = Math.round(cooked / servings);
  return figures;
}
