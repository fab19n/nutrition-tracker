/**
 * Saved meals whose AI estimate still has to run (Dexie version 5, `mealEstimates`), one row a meal.
 * Local only: the phone that holds the photo is the one that sends it, so two devices never pay for
 * the same meal. src/db/actions.ts writes it in the meal's own transaction, so Undo takes it back
 * with the meal; src/estimate/pendingQueue.ts works through it.
 */
import type { Id, MealLog, Profile } from '@/domain/types';
import { readEstimateUrl } from '@/estimate/aiClient';
import { hasPendingItems, pendingRequest } from '@/estimate/pending';
import type { KiraMakanDb } from './db';

export interface MealEstimateJob {
  mealId: Id;
  /** The nutrition label's photo. Nothing else keeps it, so it goes when the job does. */
  label?: Blob;
  /** Not tried before this (ms since 1970, the real clock). */
  notBefore: number;
  /** Tries the estimator answered badly or not at all. */
  attempts: number;
  /** Connections lost in a row, each of which may have reached the AI. */
  drops?: number;
  /**
   * Not tried again on its own: too many tries, or no food in the photo. The row stays, so that a
   * later edit of the price or time doesn't queue the meal afresh; Review can still ask.
   */
  gaveUp?: boolean;
  createdAt: number;
}

/** There is an AI to wait for: an endpoint, and AI estimates not turned off. */
export function canEstimateLater(profile: Pick<Profile, 'aiEstimates'> | undefined): boolean {
  return profile?.aiEstimates !== 'off' && readEstimateUrl() !== undefined;
}

/** Something on this phone can still say what the meal was: its photo, its label or its words. */
async function readable(db: KiraMakanDb, meal: MealLog, label: Blob | undefined): Promise<boolean> {
  const photo = meal.photoId ? (await db.photos.get(meal.photoId))?.blob : undefined;
  return pendingRequest(meal, { photo, label }) !== undefined;
}

/**
 * [mealEstimates, photos]: queues a meal with pending items, and forgets one without. A job already there
 * keeps its label and its tries. Returns the job as it was, for an undo.
 */
export async function syncEstimateJobIn(
  db: KiraMakanDb,
  meal: MealLog,
  profile: Pick<Profile, 'aiEstimates'> | undefined,
  label?: Blob,
  nowMs: number = Date.now(),
): Promise<MealEstimateJob | undefined> {
  const before = await db.mealEstimates.get(meal.id);
  if (!hasPendingItems(meal)) {
    if (before) await db.mealEstimates.delete(meal.id);
    return before;
  }
  if (before || !canEstimateLater(profile) || !(await readable(db, meal, label))) return before;
  const job: MealEstimateJob = { mealId: meal.id, notBefore: nowMs, attempts: 0, createdAt: nowMs };
  if (label) job.label = label;
  await db.mealEstimates.put(job);
  return undefined;
}

/** [mealEstimates]: back to what syncEstimateJobIn or a delete found. */
export async function restoreEstimateJobIn(db: KiraMakanDb, mealId: Id, before: MealEstimateJob | undefined): Promise<void> {
  if (before) await db.mealEstimates.put(before);
  else await db.mealEstimates.delete(mealId);
}
