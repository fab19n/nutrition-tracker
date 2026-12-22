/**
 * Meal and item maths: macros, ranges and the edits made on the review screen (S11).
 * Items keep a nutrition snapshot, so old meals never change when the catalogue does.
 */
import { roundTo10 } from './format';
import type { CatalogueItem, Finished, KcalRange, Macros, MealItem, MealLog, SourceTag } from './types';

export const FINISHED_FACTOR: Record<Finished, number> = { all: 1, most: 0.75, half: 0.5 };

export function scaleMacros(m: Macros, factor: number): Macros {
  return {
    kcal: m.kcal * factor,
    proteinG: m.proteinG * factor,
    carbsG: m.carbsG * factor,
    fatG: m.fatG * factor,
  };
}

/** The most people a dish can be split between. */
export const MAX_SHARED_BY = 10;

/** People who shared the item, you included: a whole number from 1 to 10 (anything else stored reads as 1). */
export function sharedByOf(item: Pick<MealItem, 'sharedBy'>): number {
  const n = item.sharedBy;
  return n !== undefined && Number.isInteger(n) && n >= 1 && n <= MAX_SHARED_BY ? n : 1;
}

/** How many units you ate: the quantity, divided between the people who shared it. */
export function eatenQuantity(item: Pick<MealItem, 'quantity' | 'sharedBy'>): number {
  return item.quantity / sharedByOf(item);
}

/** unitMacros × quantity ÷ people who shared it: your share. */
export function itemMacros(item: MealItem): Macros {
  return scaleMacros(item.unitMacros, eatenQuantity(item));
}

/** Plain tea or water: near enough nothing, so all-zero macros are true. */
const KCAL_WITHOUT_MACROS = 10;

/**
 * Whether the item says anything about protein, carbs and fat. "Enter kcal yourself" stores only
 * kcal, and its zeros mean "not known", not "none".
 */
export function hasMacros(item: Pick<MealItem, 'unitMacros'>): boolean {
  const { kcal, proteinG, carbsG, fatG } = item.unitMacros;
  return kcal <= KCAL_WITHOUT_MACROS || proteinG > 0 || carbsG > 0 || fatG > 0;
}

export function sumMacros(list: Macros[]): Macros {
  return list.reduce<Macros>(
    (sum, m) => ({
      kcal: sum.kcal + m.kcal,
      proteinG: sum.proteinG + m.proteinG,
      carbsG: sum.carbsG + m.carbsG,
      fatG: sum.fatG + m.fatG,
    }),
    { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );
}

/** Σ items, scaled by how much was finished. */
export function mealMacros(meal: Pick<MealLog, 'items' | 'finished'>): Macros {
  return scaleMacros(sumMacros(meal.items.map(itemMacros)), FINISHED_FACTOR[meal.finished]);
}

function rawRange(item: MealItem): KcalRange {
  const kcal = itemMacros(item).kcal;
  return {
    low: Math.max(0, kcal * (1 - item.uncertainty)),
    high: kcal * (1 + item.uncertainty),
  };
}

/** kcal × (1 ± uncertainty), rounded to 10. */
export function itemRange(item: MealItem): KcalRange {
  const range = rawRange(item);
  return { low: roundTo10(range.low), high: roundTo10(range.high) };
}

/** Σ lows and Σ highs × finished factor, rounded to 10 once at the end (880 → 750–1,010). */
export function itemsRange(items: MealItem[], finished: Finished = 'all'): KcalRange {
  const factor = FINISHED_FACTOR[finished];
  let low = 0;
  let high = 0;
  for (const item of items) {
    const range = rawRange(item);
    low += range.low;
    high += range.high;
  }
  return { low: roundTo10(low * factor), high: roundTo10(high * factor) };
}

export function mealRange(meal: Pick<MealLog, 'items' | 'finished'>): KcalRange {
  return itemsRange(meal.items, meal.finished);
}

function snapshotOf(item: MealItem): NonNullable<MealItem['original']> {
  const snapshot: NonNullable<MealItem['original']> = {
    quantity: item.quantity,
    unitMacros: { ...item.unitMacros },
  };
  if (item.selectedVariant !== undefined) snapshot.selectedVariant = item.selectedVariant;
  return snapshot;
}

/**
 * Applies a user correction. The first correction snapshots the estimate into `original`
 * (kept for audit); `edited` is true while the item differs from that estimate.
 */
function withCorrection(item: MealItem, patch: Pick<Partial<MealItem>, 'selectedVariant' | 'unitMacros' | 'quantity'>): MealItem {
  const original = item.original ?? snapshotOf(item);
  const next: MealItem = { ...item, ...patch, original };
  next.edited =
    next.selectedVariant !== original.selectedVariant ||
    next.quantity !== original.quantity ||
    next.unitMacros.kcal !== original.unitMacros.kcal;
  return next;
}

/** "8 pieces", "5 sticks", "2 eggs": a chip that says how many in total. Not "Normal" or "50% sugar". */
function isCountChip(label: string): boolean {
  return /^\d+(?:\.\d+)? (?:pieces?|sticks?|slices?|eggs?|rolls?|seeds?|squares?|scoops?|senduk|bungkus|handfuls?|tbsp|tsp)$/i.test(label.trim());
}

/**
 * Picks another chip (C22). Out-of-range or unchanged choices return the item as it was.
 * A count chip is the whole amount, so it resets the quantity: "Cream crackers ×6" with
 * "8 pieces" tapped is 8 crackers, not 6 × 8.
 */
export function selectVariant(item: MealItem, index: number): MealItem {
  const variant = item.variants?.[index];
  if (!variant || index === item.selectedVariant) return item;
  const patch = { selectedVariant: index, unitMacros: { ...variant.macros } };
  return withCorrection(item, isCountChip(variant.label) ? { ...patch, quantity: 1 } : patch);
}

/** Sets the count (e.g. "Ayam goreng ×2"). Non-positive or non-finite values are ignored. */
export function setQuantity(item: MealItem, quantity: number): MealItem {
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity === item.quantity) return item;
  return withCorrection(item, { quantity });
}

/** Splits the item between people, you included. 1 is all yours; anything out of range is ignored. */
export function setSharedBy(item: MealItem, people: number): MealItem {
  if (!Number.isInteger(people) || people < 1 || people > MAX_SHARED_BY || people === sharedByOf(item)) return item;
  if (people > 1) return { ...item, sharedBy: people };
  const { sharedBy: _sharedBy, ...rest } = item;
  return rest;
}

/** The weight the AI judged, moved with the amount since: "×2" of a 130 g piece is 260 g. */
export function portionGramsOf(item: MealItem): number | undefined {
  if (!item.portionGrams) return undefined;
  const judged = item.original?.quantity ?? item.quantity;
  return judged > 0 ? (item.portionGrams * item.quantity) / judged : item.portionGrams;
}

/** The next half step up, never past `max` (which needn't be a half step: a pot can hold 1.3). */
export function halfStepUp(value: number, max: number): number {
  return Math.min(max, (Math.floor(value * 2 + 1e-6) + 1) / 2);
}

/** The next half step down, never below `min`. */
export function halfStepDown(value: number, min = 0): number {
  return Math.max(min, (Math.ceil(value * 2 - 1e-6) - 1) / 2);
}

function newId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * A review-screen item from a catalogue entry, with a snapshot of its chips
 * (show chips only when there is more than one). Pass `id` for deterministic output.
 */
export function itemFromCatalogue(
  c: CatalogueItem,
  opts: { variant?: number; quantity?: number; source?: SourceTag; id?: string } = {},
): MealItem {
  const requested = opts.variant ?? c.defaultVariant;
  const index = c.variants[requested] ? requested : c.variants[c.defaultVariant] ? c.defaultVariant : 0;
  const variant = c.variants[index];
  if (!variant) throw new RangeError(`Catalogue item ${c.id} has no variants`);

  const quantity = opts.quantity !== undefined && Number.isFinite(opts.quantity) && opts.quantity > 0 ? opts.quantity : 1;
  return {
    id: opts.id ?? newId(),
    name: c.name,
    catalogueId: c.id,
    variants: c.variants.map((v) => ({ ...v, macros: { ...v.macros } })),
    selectedVariant: index,
    unitMacros: { ...variant.macros },
    quantity,
    uncertainty: c.uncertainty,
    source: opts.source ?? c.source,
  };
}
