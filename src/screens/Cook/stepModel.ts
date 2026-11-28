/**
 * Wording and small rules for the check before the pot photo and the servings step
 * (design/cook-a-meal-spec.md §3.4, §3.5). Pure, so it's tested on its own.
 */
import { CookSaveError } from '@/cook/actions';
import type { CookQueueBlock } from '@/cook/appQueue';
import { MAX_OIL_TBSP } from '@/cook/ingredients';
import type { CookBlocker } from '@/cook/state';
import type { CookDraft, CookIngredient, CookPhotoError } from '@/cook/types';
import { SERVINGS_LIMIT } from '@/db/pots';
import { fmtInt, fmtTime, roundTo5 } from '@/domain/format';
import { quantityText } from '@/estimate/recipe';
import { kcalText } from '@/screens/Pots/potModel';

export const PHOTO_HINT = 'Shoot from above at an angle, with the ladle or a spoon in view.';
export const SERVINGS_KEEP_TOTAL = "Changing servings only changes how the pot is split. The pot's total stays the same.";
export const NO_BASIS = 'Estimated from the pot photo.';
export const KEEP_PHOTO_FAILED = "Couldn't keep that photo. Try again.";

/** Why nothing is being read right now, in a sentence. */
export const BLOCK_REASON: Readonly<Record<CookQueueBlock, string>> = {
  aiOff: 'AI estimates are off in Settings.',
  notConfigured: "AI estimates aren't set up in this app.",
  offline: "You're offline.",
  notSignedIn: "You're signed out. Sign in under Settings to use AI estimates.",
  rateLimited: "You've reached the hourly limit for AI estimates.",
  unreachable: "The estimator isn't answering.",
  forbidden: "This account can't use AI estimates.",
  outdatedServer: 'The estimator needs updating before it can read this.',
};

/** What happens to a waiting photo meanwhile. */
const BLOCK_THEN: Readonly<Record<CookQueueBlock, string>> = {
  aiOff: 'The photo waits until you turn them on.',
  notConfigured: "The photo can't be read here.",
  offline: "It's read when you're back online.",
  notSignedIn: "It's read once you're signed in.",
  rateLimited: "It's read a little later.",
  unreachable: 'It tries again soon.',
  forbidden: 'The photo stays waiting.',
  outdatedServer: 'The photo stays waiting.',
};

export interface WaitingInfo {
  blocked?: CookQueueBlock;
  /** ms since 1970. */
  retryAt?: number;
  /** The queue is busy with a different photo. */
  readingAnother: boolean;
  timeZone?: string;
}

/** Why the pot photo is still waiting. */
export function waitingReason({ blocked, retryAt, readingAnother, timeZone }: WaitingInfo): string {
  if (!blocked) return readingAnother ? "Another photo is being read first. This one's next." : "It's about to be read.";
  if (blocked === 'rateLimited' && retryAt !== undefined && Number.isFinite(retryAt)) {
    return `${BLOCK_REASON.rateLimited} It tries again around ${fmtTime(new Date(retryAt), timeZone)}.`;
  }
  return `${BLOCK_REASON[blocked]} ${BLOCK_THEN[blocked]}`;
}

/** Why reading the pot photo failed. Never an error code. */
export const POT_PHOTO_FAILURE: Readonly<Record<CookPhotoError, string>> = {
  notConfigured: "AI estimates aren't set up in this app.",
  offline: "You were offline, so the photo couldn't be read.",
  notSignedIn: 'You need to be signed in under Settings for the photo to be read.',
  forbidden: "This account can't use AI estimates.",
  timeout: 'The estimate took too long to come back.',
  network: "Couldn't reach the estimator.",
  http: 'The estimator had a problem.',
  badResponse: "The estimator's answer couldn't be read.",
  rateLimited: "You've reached the hourly limit for AI estimates. It works again a little later.",
  outdatedServer: 'The estimator needs updating before it can read this.',
  noFood: 'No food could be made out in the photo.',
  notCookedFood: "That doesn't look like cooked food. Take another photo of the pot or pan.",
  notSaved: "The answer couldn't be saved on this phone. Free up some space, then try again.",
};

export function potPhotoFailure(error: CookPhotoError | undefined): string {
  return (error && POT_PHOTO_FAILURE[error]) || "The photo couldn't be read.";
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What stops "Done cooking" and saving, one plain sentence each. The oil question is last. */
export function blockerReasons(
  blockers: readonly CookBlocker[],
  cook: Pick<CookDraft, 'ingredients'>,
  oilIsAnswered: boolean,
  blocked?: CookQueueBlock,
): string[] {
  const reasons: string[] = [];
  const pending = blockers.filter((b) => b.kind === 'photoPending').length;
  const failed = blockers.filter((b) => b.kind === 'photoFailed').length;
  if (pending > 0) {
    const what = pending === 1 ? 'An ingredient photo is' : `${fmtInt(pending)} ingredient photos are`;
    const why = blocked ? ` ${BLOCK_REASON[blocked]} Wait, type it instead or remove it.` : '';
    reasons.push(`${what} still waiting or being read.${why}`);
  }
  if (failed > 0) {
    reasons.push(
      failed === 1
        ? "An ingredient photo couldn't be read. Try it again, type it instead or remove it."
        : `${fmtInt(failed)} ingredient photos couldn't be read. Try them again, type them instead or remove them.`,
    );
  }
  const waitingRows = new Set(blockers.flatMap((b) => (b.kind === 'needsAmount' ? [b.rowId] : [])));
  if (waitingRows.size > 0) {
    reasons.push(`Say how much went in: ${joinNames(cook.ingredients.filter((row) => waitingRows.has(row.id)).map((row) => row.name))}.`);
  }
  // With a photo still to sort out, an empty list is its doing.
  if (pending + failed === 0 && blockers.some((b) => b.kind === 'noIngredients')) reasons.push('Add at least one ingredient.');
  if (!oilIsAnswered) reasons.push('Answer the cooking oil question.');
  return reasons;
}

/** A row's amount as shown: a weight judged by eye or from a count reads as an estimate. */
export function amountText(row: Pick<CookIngredient, 'amount' | 'gramsFrom' | 'grams' | 'per100g'>): string {
  if (row.per100g && row.grams === undefined) return 'amount not set yet';
  if (!row.amount) return '';
  return row.gramsFrom === 'eye' || row.gramsFrom === 'count' ? `about ${row.amount}` : row.amount;
}

/** "Santan, 200 ml · ~380 kcal". A row still waiting for its weight has no kcal to show. */
export function rowSummary(row: CookIngredient): string {
  const amount = amountText(row);
  const named = amount ? `${row.name}, ${amount}` : row.name;
  return row.per100g && row.grams === undefined ? named : `${named} · ${kcalText(row.macros.kcal)} kcal`;
}

/** An estimated weight, to the nearest 5 g: "250 g" (say "about" before it). */
export function gramsText(grams: number): string {
  return `${fmtInt(roundTo5(grams))} g`;
}

export function servingsWord(n: number): string {
  return n === 1 ? 'serving' : 'servings';
}

/** "Potatoes" reads as "potatoes" mid-sentence; "MSG" stays. */
export function foodInSentence(food: string): string {
  const clean = food.trim();
  return /^\p{Lu}\p{Ll}/u.test(clean) ? clean.charAt(0).toLowerCase() + clean.slice(1) : clean;
}

/** Typed tablespoons ("3", "1.5", "1,5"), from 0 to the most the cook allows. */
export function parseTbsp(text: string): number | undefined {
  const clean = text.trim().replace(',', '.');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(clean)) return undefined;
  const n = Number(clean);
  return n >= 0 && n <= MAX_OIL_TBSP ? n : undefined;
}

export function tbspText(tbsp: number): string {
  return `${quantityText(tbsp)} tbsp`;
}

/** A typed number of servings: whole, within what a pot allows. */
export function parseServings(text: string): number | undefined {
  const clean = text.trim();
  if (!/^\d+$/.test(clean)) return undefined;
  const n = Number(clean);
  return n >= SERVINGS_LIMIT.min && n <= SERVINGS_LIMIT.max ? n : undefined;
}

export const SERVINGS_ERROR = `Enter a whole number of servings, from ${SERVINGS_LIMIT.min} to ${SERVINGS_LIMIT.max}`;
export const NAME_ERROR = 'Name the dish first';

/** The toast when saving didn't happen. */
export function saveFailureText(error: unknown): string {
  if (error instanceof CookSaveError) {
    if (error.problem.code === 'needsName') return `${NAME_ERROR}.`;
    if (error.problem.code === 'oilUnanswered') return 'Answer the cooking oil question first.';
    return "This dish isn't ready to save yet.";
  }
  return "Couldn't save the pot. Try again.";
}
