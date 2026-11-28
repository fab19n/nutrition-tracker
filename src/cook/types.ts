/**
 * A cook in progress (design/cook-a-meal-spec.md). One cook is one dish in one pot; several can be
 * open at once. Cooks and their photos live only on this phone (db.ts COOK_STORES): never synced,
 * never in a backup. Saving a cook turns it into a Pot and deletes the draft.
 */
import type { GramsFrom, Id, Instant, PotIngredient } from '@/domain/types';
import type { PotRead, ReadConfidence } from '@/estimate/cookTypes';
import type { EstimateUnavailableReason } from '@/estimate/errors';

export type WaterAnswer = 'none' | 'cups' | 'more';

/**
 * One row of a cook. A row with `per100g` is weight-based: `macros` is always per100g × grams ÷ 100,
 * and it needs an amount (and counts as zero) while `grams` is unset. A row without `per100g` was
 * typed and read by the offline catalogue: its macros stand on their own.
 */
export interface CookIngredient extends PotIngredient {
  /** Pieces, when the photo showed something countable. */
  count?: number;
  /** The whole pack, tin, bottle or sack: the row asks "How much went in?". */
  packGrams?: number;
  /** Where the pack's size came from: a share of a pack judged by eye or counted stays "about". */
  packFrom?: GramsFrom;
  /** `packGrams` is this dish's share of a pack that was split before anyone said how much went in. */
  packShare?: boolean;
  /** "Same one, or more?": the id of the row this may repeat. Cleared once answered. */
  duplicateOf?: Id;
  confidence?: ReadConfidence;
  /** The cook photo it was read from. */
  photoId?: Id;
}

/** The pot photo's reading, kept on the cook. */
export interface CookPotEstimate extends PotRead {
  photoId: Id;
  /** When the pot photo was taken: its logical day is the pot's `cookedOn`. */
  takenAt: Instant;
}

export interface CookDraft {
  id: Id;
  name: string;
  /** A name you typed always wins over the AI's. */
  nameFrom: 'default' | 'ai' | 'user';
  startedAt: Instant;
  /** The last change or visit: "Continue cooking" opens the newest. */
  updatedAt: Instant;
  ingredients: CookIngredient[];
  /**
   * The check before the pot photo: tablespoons of cooking oil or ghee to add on top of the rows
   * (0 = none, or no more). Unset = not answered yet. The oil row it adds is derived, not stored.
   * An oil row joining the dish unsets a number above 0 (askOilAgain).
   */
  oilTbsp?: number;
  water?: WaterAnswer;
  potEstimate?: CookPotEstimate;
  /** Set when the pot estimate arrives, then only by you. Later ingredient changes never move it. */
  servings?: number;
  /**
   * How you answered the servings screen for this estimate: "Use the photo", "Use the ingredients"
   * or − / + ('manual'). Kept so a reload doesn't ask again. 'ingredients' also means the cooked
   * weight comes from the ingredients, not the photo. A new pot photo clears it.
   */
  weightChoice?: 'photo' | 'ingredients' | 'manual';
  /** "Not in the list" foods from the pot photo that you chose to ignore. */
  ignoredFoods?: string[];
  /** Cook again: the pot the rows were copied from. */
  fromRecipePotId?: Id;
}

export type CookPhotoKind = 'ingredient' | 'pot';

export type CookPhotoStatus = 'waiting' | 'reading' | 'done' | 'failed';

/** Why a photo failed: an unavailable reason, or what the reading itself found. */
export type CookPhotoError = EstimateUnavailableReason | 'noFood' | 'notCookedFood' | 'notSaved';

export interface CookPhoto {
  id: Id;
  cookId: Id;
  kind: CookPhotoKind;
  blob: Blob;
  thumb: Blob;
  status: CookPhotoStatus;
  error?: CookPhotoError;
  /** Rate limited: don't try again before this. */
  retryAt?: Instant;
  createdAt: Instant;
}
