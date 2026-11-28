/**
 * What a cook (with its photos) allows right now: whether it's still blank, what stops "Done
 * cooking" and saving, and when you may set the servings yourself (design/cook-a-meal-spec.md
 * §3.4, §3.5). Pure, so the screens and the cook store give the same answers.
 */
import { normaliseName } from '@/data/catalogue';
import type { Id } from '@/domain/types';
import { needsAmount } from './ingredients';
import type { CookQueueBlock } from './queue';
import type { CookDraft, CookPhoto } from './types';

export const DEFAULT_COOK_NAME = 'New dish';

/** "New dish", else "New dish 2", "New dish 3"…: the first no other cook has. */
export function defaultCookName(taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? DEFAULT_COOK_NAME : `${DEFAULT_COOK_NAME} ${n}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** A name you or the AI gave: what a request sends, and what saving by hand needs. */
export function givenName(draft: Pick<CookDraft, 'name' | 'nameFrom'>): string | undefined {
  return draft.nameFrom === 'default' ? undefined : draft.name;
}

/**
 * Nothing in it yet: no name of its own, no rows, no photos, no answers. Empty cooks aren't
 * listed, and "New dish" picks one up again instead of piling up blanks.
 */
export function isEmptyCook(draft: CookDraft, photoCount: number): boolean {
  return (
    photoCount === 0 &&
    draft.nameFrom === 'default' &&
    draft.ingredients.length === 0 &&
    draft.oilTbsp === undefined &&
    draft.water === undefined &&
    draft.potEstimate === undefined &&
    draft.servings === undefined &&
    draft.fromRecipePotId === undefined
  );
}

export type CookBlocker =
  /** An ingredient photo is waiting or being read. */
  | { kind: 'photoPending'; photoId: Id }
  /** An ingredient photo failed: Try again, Type it instead or Remove. */
  | { kind: 'photoFailed'; photoId: Id }
  /** A weight-based row still waits for "How much went in?". */
  | { kind: 'needsAmount'; rowId: Id }
  | { kind: 'noIngredients' };

/**
 * What stops "Done cooking" (and saving). Only ingredient photos count: a pot photo comes later,
 * and one that's still waiting must not stop you setting the servings yourself. The oil question
 * is asked by the check itself (oilAnswered).
 */
export function cookBlockers(draft: Pick<CookDraft, 'ingredients'>, photos: readonly CookPhoto[]): CookBlocker[] {
  const blockers: CookBlocker[] = [];
  for (const photo of photos) {
    if (photo.kind !== 'ingredient' || photo.status === 'done') continue;
    blockers.push({ kind: photo.status === 'failed' ? 'photoFailed' : 'photoPending', photoId: photo.id });
  }
  for (const row of draft.ingredients) if (needsAmount(row)) blockers.push({ kind: 'needsAmount', rowId: row.id });
  if (draft.ingredients.length === 0) blockers.push({ kind: 'noIngredients' });
  return blockers;
}

/** "Cooking oil or ghee" has its answer ("None" counts). */
export function oilAnswered(draft: Pick<CookDraft, 'oilTbsp'>): boolean {
  return draft.oilTbsp !== undefined;
}

/** The cook's pot photo: the newest, should there ever be two. */
export function potPhotoOf(photos: readonly CookPhoto[]): CookPhoto | undefined {
  return photos.reduce<CookPhoto | undefined>(
    (newest, photo) => (photo.kind === 'pot' && (!newest || photo.createdAt >= newest.createdAt) ? photo : newest),
    undefined,
  );
}

/** "I see potatoes, but none were added": the pot photo's foods you haven't added or ignored. */
export function pendingNotInList(draft: Pick<CookDraft, 'potEstimate' | 'ignoredFoods' | 'ingredients'>): string[] {
  if (!draft.potEstimate) return [];
  const handled = new Set([...(draft.ignoredFoods ?? []), ...draft.ingredients.map((row) => row.name)].map(normaliseName));
  const seen = new Set<string>();
  return draft.potEstimate.notInList.filter((food) => {
    const key = normaliseName(food);
    if (!key || handled.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * "Set servings myself" appears only when the AI is unavailable: the queue can't read anything
 * right now (`blocked`: offline, signed out, not set up, switched off, rate limited, or the
 * service not answering), or reading the pot photo failed. A photo that isn't of cooked food asks
 * for another one instead, and a successful reading never needs it.
 */
export function manualServingsAllowed(
  draft: Pick<CookDraft, 'potEstimate'>,
  photos: readonly CookPhoto[],
  blocked: CookQueueBlock | undefined,
): boolean {
  if (draft.potEstimate) return false;
  if (blocked !== undefined) return true;
  const pot = potPhotoOf(photos);
  return pot?.status === 'failed' && pot.error !== 'notCookedFood';
}

export type CookSaveProblem =
  /** Something on the cook is unfinished (cookBlockers). */
  | { code: 'blocked'; blockers: CookBlocker[] }
  | { code: 'oilUnanswered' }
  /** Servings set by hand need a dish name of its own. */
  | { code: 'needsName' };

/** Why the cook can't be saved yet, or null. */
export function cookSaveProblem(draft: CookDraft, photos: readonly CookPhoto[]): CookSaveProblem | null {
  const blockers = cookBlockers(draft, photos);
  if (blockers.length > 0) return { code: 'blocked', blockers };
  if (!oilAnswered(draft)) return { code: 'oilUnanswered' };
  if (!draft.potEstimate && draft.nameFrom === 'default') return { code: 'needsName' };
  return null;
}
