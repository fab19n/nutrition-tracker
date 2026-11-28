/**
 * The Cook a meal contract with the estimate endpoint (design/cook-a-meal-spec.md §4). The server
 * side (supabase/functions/estimate) has no app imports, so it declares the same shapes itself.
 *
 * Both requests are multipart: a "request" JSON field plus a "photo" file.
 *   ingredient: { kind: 'ingredient', dishName?, already: [{ ref, name, grams? }] }
 *   pot:        { kind: 'pot', dishName?, ingredients: [{ name, grams?, amount? }], water? }
 * Every response repeats its `kind`. A response without the right one comes from an older deployed
 * function (which answers as a meal) and is treated as the AI being unavailable ('outdatedServer').
 *
 * The AI never returns totals: the app multiplies per100g by the grams used.
 */
import type { GramsFrom, IngredientGroup, Macros } from '@/domain/types';
import type { EstimateOptions } from './types';

export type ReadConfidence = 'high' | 'medium' | 'low';

/** One food seen in an ingredient photo. */
export interface ReadFood {
  /** Plain name, local words as written. */
  name: string;
  /**
   * The weight seen or judged, taken as the amount used. Null when what's in the photo can't mean
   * the amount used (a bottle of oil, a sack of rice) or the weight can't be judged: the row then
   * must be answered before the cook can finish.
   */
  gramsSeen: number | null;
  /** The printed or judged size of the whole pack, tin, bottle or sack; null for loose food. */
  packGrams: number | null;
  gramsFrom: Exclude<GramsFrom, 'typed'>;
  /** Pieces, when countable. */
  count: number | null;
  /** Per 100 g as photographed (bone and skin in both the weight and the values). */
  per100g: Macros;
  per100From: 'label' | 'estimate';
  group: IngredientGroup;
  /** The `ref` of an already-added row this may repeat, else null. */
  duplicateOf: string | null;
  confidence: ReadConfidence;
}

export interface IngredientPhotoRequest {
  photo: Blob;
  dishName?: string;
  already: { ref: string; name: string; grams?: number }[];
}

export interface IngredientRead {
  foods: ReadFood[];
}

export interface PotPhotoRequest {
  photo: Blob;
  dishName?: string;
  /** What went in. `amount` is the typed text for a row without a weight. */
  ingredients: { name: string; grams?: number; amount?: string }[];
  water?: 'none' | 'cups' | 'more';
}

export interface PotRead {
  isCookedFood: boolean;
  dishName: string;
  cookedGrams: { low: number; likely: number; high: number };
  /** A typical serving of this kind of dish. */
  servingGrams: number;
  /** One sentence on what the estimate was based on. */
  basis: string;
  /** Foods visible in the pot but not in the list. */
  notInList: string[];
  confidence: ReadConfidence;
}

/**
 * What the photo queue calls (src/estimate/cookClient.ts is the real one; tests pass fakes).
 * Both throw EstimateUnavailableError, and reject with the signal's reason when cancelled.
 */
export interface CookReader {
  readIngredients(request: IngredientPhotoRequest, options?: EstimateOptions): Promise<IngredientRead>;
  readPot(request: PotPhotoRequest, options?: EstimateOptions): Promise<PotRead>;
}
