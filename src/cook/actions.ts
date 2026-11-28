/**
 * The cook store's writes bound to the app database, for screens (./cooks has the rules; each
 * `xIn(db, …)` there is `x(…)` here). Reads are in ./hooks and the queue in ./appQueue.
 */
import { db } from '@/db/db';
import type { Id, Pot } from '@/domain/types';
import {
  addNotInListFoodIn,
  addPhotoIn,
  addTypedRowsIn,
  answerDuplicateIn,
  chooseCookedWeightIn,
  confirmRowWeightIn,
  createCookFromRecipeIn,
  createCookIn,
  discardCookIn,
  editRowIn,
  ignoreFoodIn,
  movePhotoIn,
  moveRowIn,
  removePhotoIn,
  removeRowIn,
  renameCookIn,
  saveCookAsPotIn,
  setOilAnswerIn,
  setRowGramsIn,
  setRowKcalIn,
  setRowPackChoiceIn,
  setServingsIn,
  setWaterAnswerIn,
  splitRowIn,
  touchCookIn,
  typeInsteadIn,
  type CookShare,
  type Undo,
} from './cooks';
import type { DuplicateAnswer, IngredientEdit, PackChoice } from './ingredients';
import type { CookDraft, CookIngredient, CookPhotoKind, WaterAnswer } from './types';

export { CookSaveError, type CookShare, type CookWithPhotos, type Undo } from './cooks';
export { retryCookPhoto as retryPhoto } from './appQueue';

export function createCook(): Promise<CookDraft> {
  return createCookIn(db);
}

export function createCookFromRecipe(potId: Id): Promise<CookDraft> {
  return createCookFromRecipeIn(db, potId);
}

export function touchCook(cookId: Id): Promise<boolean> {
  return touchCookIn(db, cookId);
}

export function renameCook(cookId: Id, name: string): Promise<void> {
  return renameCookIn(db, cookId, name);
}

export function discardCook(cookId: Id): Promise<void> {
  return discardCookIn(db, cookId);
}

export function addTypedRows(cookId: Id, text: string): Promise<CookIngredient[]> {
  return addTypedRowsIn(db, cookId, text);
}

export function editRow(cookId: Id, rowId: Id, edit: IngredientEdit): Promise<Undo | undefined> {
  return editRowIn(db, cookId, rowId, edit);
}

export function setRowGrams(cookId: Id, rowId: Id, grams: number | undefined): Promise<Undo | undefined> {
  return setRowGramsIn(db, cookId, rowId, grams);
}

export function setRowPackChoice(cookId: Id, rowId: Id, choice: PackChoice): Promise<Undo | undefined> {
  return setRowPackChoiceIn(db, cookId, rowId, choice);
}

export function confirmRowWeight(cookId: Id, rowId: Id): Promise<Undo | undefined> {
  return confirmRowWeightIn(db, cookId, rowId);
}

export function setRowKcal(cookId: Id, rowId: Id, kcal: number): Promise<Undo | undefined> {
  return setRowKcalIn(db, cookId, rowId, kcal);
}

export function removeRow(cookId: Id, rowId: Id): Promise<Undo | undefined> {
  return removeRowIn(db, cookId, rowId);
}

export function answerDuplicate(cookId: Id, rowId: Id, answer: DuplicateAnswer): Promise<Undo | undefined> {
  return answerDuplicateIn(db, cookId, rowId, answer);
}

export function moveRow(fromCookId: Id, rowId: Id, toCookId: Id): Promise<Undo | undefined> {
  return moveRowIn(db, fromCookId, rowId, toCookId);
}

export function splitRow(fromCookId: Id, rowId: Id, shares: readonly CookShare[]): Promise<Undo | undefined> {
  return splitRowIn(db, fromCookId, rowId, shares);
}

export function setOilAnswer(cookId: Id, tbsp: number | undefined): Promise<void> {
  return setOilAnswerIn(db, cookId, tbsp);
}

export function setWaterAnswer(cookId: Id, water: WaterAnswer | undefined): Promise<void> {
  return setWaterAnswerIn(db, cookId, water);
}

export function setServings(cookId: Id, servings: number): Promise<void> {
  return setServingsIn(db, cookId, servings);
}

export function chooseCookedWeight(cookId: Id, choice: 'photo' | 'ingredients'): Promise<boolean> {
  return chooseCookedWeightIn(db, cookId, choice);
}

export function ignoreFood(cookId: Id, food: string): Promise<void> {
  return ignoreFoodIn(db, cookId, food);
}

export function addNotInListFood(cookId: Id, food: string, amount?: string): Promise<CookIngredient[]> {
  return addNotInListFoodIn(db, cookId, food, amount);
}

/** The queue notices the new photo by itself. */
export function addPhoto(cookId: Id, file: Blob, kind: CookPhotoKind): Promise<Id | undefined> {
  return addPhotoIn(db, cookId, file, kind);
}

export function removePhoto(photoId: Id): Promise<void> {
  return removePhotoIn(db, photoId);
}

export function typeInstead(photoId: Id, text: string): Promise<CookIngredient[]> {
  return typeInsteadIn(db, photoId, text);
}

export function movePhoto(photoId: Id, toCookId: Id): Promise<boolean> {
  return movePhotoIn(db, photoId, toCookId);
}

export function saveCookAsPot(cookId: Id, opts: { servings: number }): Promise<Pot | undefined> {
  return saveCookAsPotIn(db, cookId, opts);
}
