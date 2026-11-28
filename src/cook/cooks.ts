/**
 * The cooks in progress and their photos (design/cook-a-meal-spec.md §3, §6.1), on the `cooks` and
 * `cookPhotos` tables: local only, never synced, never in a backup.
 *
 * Every change reads and writes inside one transaction, so a photo's result arriving while you're
 * editing never loses either. A change to something that has gone (a cook discarded or saved, a
 * row removed) does nothing and says so with its return value; it never brings the thing back.
 *
 * `updatedAt` is when you last changed or visited a cook ("Continue cooking" opens the newest).
 * It only ever moves forward, so two touches in one millisecond, or on the pinned demo clock,
 * still have an order. The photo queue doesn't move it: a result arriving isn't a visit.
 */
import { newId, type KiraMakanDb } from '@/db/db';
import { createPotIn, type NewPotInput } from '@/db/pots';
import { getToday, todayFor } from '@/db/selectors';
import { makeSyncThumb } from '@/drive/thumb';
import { now } from '@/domain/clock';
import type { Id, Instant, Pot } from '@/domain/types';
import {
  MAX_OIL_TBSP,
  MAX_ROW_NAME,
  answerDuplicateRows,
  askOilAgain,
  askWaterAgain,
  listedWater,
  editCookRow,
  effectiveIngredients,
  potIngredientOf,
  recipeTextOf,
  splitRowParts,
  typedRows,
  withRowGrams,
  withPackChoice,
  withRowKcal,
  withoutDuplicateMark,
  withoutRow,
  type DuplicateAnswer,
  type IngredientEdit,
  type PackChoice,
} from './ingredients';
import { clampServings, cookedWeightCheck } from './maths';
import { beginPreparing, prepareCookPhoto, type PreparePhoto } from './photos';
import { cookSaveProblem, defaultCookName, givenName, isEmptyCook, type CookSaveProblem } from './state';
import type { CookDraft, CookIngredient, CookPhoto, CookPhotoKind, WaterAnswer } from './types';

/** Puts a change back. Does nothing when what it changed has since changed again or gone. */
export type Undo = () => Promise<void>;

export interface CookWithPhotos {
  cook: CookDraft;
  /** Oldest first. */
  photos: CookPhoto[];
}

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

function inCooks<T>(db: KiraMakanDb, work: () => Promise<T>): Promise<T> {
  return db.transaction('rw', [db.cooks, db.cookPhotos], work);
}

/** Now, but always after every cook's last change. Call it inside a cooks transaction. */
async function nextStamp(db: KiraMakanDb): Promise<Instant> {
  const latest = await db.cooks.orderBy('updatedAt').last();
  const after = latest ? Date.parse(latest.updatedAt) + 1 : 0;
  return new Date(Math.max(now().getTime(), Number.isFinite(after) ? after : 0)).toISOString();
}

/** Marks a cook as the one used last. Call it inside a cooks transaction, then store the cook. */
async function touch(db: KiraMakanDb, cook: CookDraft): Promise<void> {
  cook.updatedAt = await nextStamp(db);
}

/**
 * Reads a cook, lets `change` edit it and stores it as used last, in one transaction. A change
 * that returns undefined changed nothing, and nothing is written. Undefined when the cook is gone.
 */
function changeCook<T>(db: KiraMakanDb, cookId: Id, change: (cook: CookDraft) => T | undefined): Promise<T | undefined> {
  return inCooks(db, async () => {
    const cook = await db.cooks.get(cookId);
    if (!cook) return undefined;
    const result = change(cook);
    if (result === undefined) return undefined;
    await touch(db, cook);
    await db.cooks.put(cook);
    return result;
  });
}

function rowIn(cook: CookDraft, rowId: Id): { row: CookIngredient; index: number } | undefined {
  const index = cook.ingredients.findIndex((row) => row.id === rowId);
  const row = cook.ingredients[index];
  return row ? { row, index } : undefined;
}

/** The parts of a row that an edit changes: equal means nothing has happened to it since. */
function fingerprint(row: CookIngredient): string {
  return JSON.stringify([row.name, row.amount, row.grams, row.gramsFrom, row.source, row.packGrams, row.macros.kcal, row.per100g?.kcal]);
}

function insertAt<T>(list: readonly T[], index: number, item: T): T[] {
  return [...list.slice(0, index), item, ...list.slice(index)];
}

/** Changes one row, and can put it back while it is still as the change left it. */
async function changeRow(db: KiraMakanDb, cookId: Id, rowId: Id, change: (row: CookIngredient) => CookIngredient): Promise<Undo | undefined> {
  const changed = await changeCook(db, cookId, (cook) => {
    const found = rowIn(cook, rowId);
    if (!found) return undefined;
    const after = change(found.row);
    cook.ingredients[found.index] = after;
    // An edit can make a row listed water (a weight for it, or a new name): as if it had just arrived.
    const water = cook.water;
    const dropped = listedWater([found.row]).length === 0 && askWaterAgain(cook, [after]) ? water : undefined;
    return { before: found.row, after, dropped };
  });
  if (!changed) return undefined;
  return async () => {
    await changeCook(db, cookId, (cook) => {
      const found = rowIn(cook, rowId);
      if (!found || fingerprint(found.row) !== fingerprint(changed.after)) return undefined;
      cook.ingredients[found.index] = changed.before;
      if (changed.dropped !== undefined) cook.water ??= changed.dropped;
      return true;
    });
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function byCreation(a: CookPhoto, b: CookPhoto): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/** A cook and its photos as they are at one moment; undefined when there's no such cook. */
export function readCookIn(db: KiraMakanDb, cookId: Id): Promise<CookWithPhotos | undefined> {
  return db.transaction('r', [db.cooks, db.cookPhotos], async () => {
    const cook = await db.cooks.get(cookId);
    if (!cook) return undefined;
    const photos = await db.cookPhotos.where('cookId').equals(cookId).toArray();
    return { cook, photos: photos.sort(byCreation) };
  });
}

/** How many photos each cook has. Call it inside a transaction with cookPhotos. */
async function photoCounts(db: KiraMakanDb): Promise<Map<Id, number>> {
  const counts = new Map<Id, number>();
  await db.cookPhotos.each((photo) => {
    counts.set(photo.cookId, (counts.get(photo.cookId) ?? 0) + 1);
  });
  return counts;
}

/** The cooks with something in them, the one used last first. */
export function listOpenCooksIn(db: KiraMakanDb): Promise<CookDraft[]> {
  return db.transaction('r', [db.cooks, db.cookPhotos], async () => {
    const [cooks, counts] = await Promise.all([db.cooks.orderBy('updatedAt').reverse().toArray(), photoCounts(db)]);
    return cooks.filter((cook) => !isEmptyCook(cook, counts.get(cook.id) ?? 0));
  });
}

// ---------------------------------------------------------------------------
// Cooks
// ---------------------------------------------------------------------------

/** An empty cook to fill, if one is lying around (the newest). Call it inside a cooks transaction. */
async function findEmptyCook(db: KiraMakanDb, cooks: readonly CookDraft[]): Promise<CookDraft | undefined> {
  const counts = await photoCounts(db);
  return cooks.filter((cook) => isEmptyCook(cook, counts.get(cook.id) ?? 0)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/**
 * "+ New dish": an empty cook if there is one (so blanks never pile up, and calling twice makes
 * one), else a new one. It is saved before the camera opens.
 */
export function createCookIn(db: KiraMakanDb): Promise<CookDraft> {
  return inCooks(db, async () => {
    const cooks = await db.cooks.toArray();
    const empty = await findEmptyCook(db, cooks);
    const stamp = await nextStamp(db);
    const id = empty?.id ?? newId();
    const name = defaultCookName(cooks.filter((cook) => cook.id !== id).map((cook) => cook.name));
    const cook: CookDraft = { id, name, nameFrom: 'default', startedAt: stamp, updatedAt: stamp, ingredients: [] };
    await db.cooks.put(cook);
    return cook;
  });
}

/** What two lists of rows hold, ids aside. */
function rowsSignature(rows: readonly CookIngredient[]): string {
  return JSON.stringify(rows.map(fingerprint));
}

/**
 * Cook again: a new cook with the pot's name and its ingredients and weights (fresh ids). No
 * servings and no oil answer: change what differs, answer the check and take a new pot photo.
 * A copy of the same pot that nothing has happened to is picked up again instead of making a
 * second one. Throws when the pot is gone.
 */
export async function createCookFromRecipeIn(db: KiraMakanDb, potId: Id): Promise<CookDraft> {
  const pot = await db.pots.get(potId);
  if (!pot) throw new Error(`Recipe not found: ${potId}`);
  const rows: CookIngredient[] = pot.ingredients.map((ingredient) => ({ ...potIngredientOf(ingredient), id: newId() }));
  const name = pot.name.trim().slice(0, MAX_ROW_NAME);
  return inCooks(db, async () => {
    const cooks = await db.cooks.toArray();
    const counts = await photoCounts(db);
    const untouched = cooks.find(
      (cook) =>
        cook.fromRecipePotId === potId &&
        !counts.get(cook.id) &&
        cook.name === name &&
        cook.oilTbsp === undefined &&
        cook.water === undefined &&
        cook.servings === undefined &&
        rowsSignature(cook.ingredients) === rowsSignature(rows),
    );
    if (untouched) {
      await touch(db, untouched);
      await db.cooks.put(untouched);
      return untouched;
    }
    const empty = await findEmptyCook(db, cooks);
    const stamp = await nextStamp(db);
    const cook: CookDraft = {
      id: empty?.id ?? newId(),
      name,
      nameFrom: 'user',
      startedAt: stamp,
      updatedAt: stamp,
      ingredients: rows,
      fromRecipePotId: potId,
    };
    await db.cooks.put(cook);
    return cook;
  });
}

/** A visit: this is now the cook "Continue cooking" opens. False when it's gone. */
export async function touchCookIn(db: KiraMakanDb, cookId: Id): Promise<boolean> {
  return (await changeCook(db, cookId, () => true)) ?? false;
}

/**
 * Your name for the dish, which the AI never replaces. A blank name goes back to a default one;
 * the name it already has changes nothing (so leaving the field alone doesn't make it yours).
 */
export async function renameCookIn(db: KiraMakanDb, cookId: Id, name: string): Promise<void> {
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, MAX_ROW_NAME).trim();
  await inCooks(db, async () => {
    const cook = await db.cooks.get(cookId);
    if (!cook || clean === cook.name) return;
    if (clean) {
      cook.name = clean;
      cook.nameFrom = 'user';
    } else {
      if (cook.nameFrom === 'default') return;
      const others = (await db.cooks.toArray()).filter((other) => other.id !== cookId);
      cook.name = defaultCookName(others.map((other) => other.name));
      cook.nameFrom = 'default';
    }
    await touch(db, cook);
    await db.cooks.put(cook);
  });
}

/** Discard dish: the cook and its photos go. The screen asks first; nothing else ever deletes a cook. */
export function discardCookIn(db: KiraMakanDb, cookId: Id): Promise<void> {
  return inCooks(db, async () => {
    await db.cookPhotos.where('cookId').equals(cookId).delete();
    await db.cooks.delete(cookId);
  });
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** "Type it": adds what the offline reader makes of the text. Returns the new rows (none if it read nothing). */
export async function addTypedRowsIn(db: KiraMakanDb, cookId: Id, text: string): Promise<CookIngredient[]> {
  const added = await changeCook(db, cookId, (cook) => {
    const rows = typedRows(text, newId, givenName(cook));
    if (rows.length === 0) return undefined;
    cook.ingredients.push(...rows);
    askOilAgain(cook, rows);
    askWaterAgain(cook, rows);
    return rows;
  });
  return added ?? [];
}

/** The row editor: name, amount and (when you changed it) kcal. */
export function editRowIn(db: KiraMakanDb, cookId: Id, rowId: Id, edit: IngredientEdit): Promise<Undo | undefined> {
  return changeRow(db, cookId, rowId, (row) => editCookRow(row, edit));
}

/**
 * A weight-based row's weight: typed grams, or undefined to ask again. Throws a RangeError for a
 * weight that isn't one, or a row without per-100 g values.
 */
export function setRowGramsIn(db: KiraMakanDb, cookId: Id, rowId: Id, grams: number | undefined): Promise<Undo | undefined> {
  return changeRow(db, cookId, rowId, (row) => withRowGrams(row, grams));
}

/** A pack chip (All · ½ · ¼): that share of the row's pack went in (withPackChoice). */
export function setRowPackChoiceIn(db: KiraMakanDb, cookId: Id, rowId: Id, choice: PackChoice): Promise<Undo | undefined> {
  return changeRow(db, cookId, rowId, (row) => withPackChoice(row, choice));
}

/** "Check": the weight judged by eye is right. It's now yours, and the chip goes. */
export function confirmRowWeightIn(db: KiraMakanDb, cookId: Id, rowId: Id): Promise<Undo | undefined> {
  return changeRow(db, cookId, rowId, (row) => (row.grams === undefined ? row : { ...row, gramsFrom: 'typed' }));
}

/** Your kcal figure for a row; it survives a later weight change. */
export function setRowKcalIn(db: KiraMakanDb, cookId: Id, rowId: Id, kcal: number): Promise<Undo | undefined> {
  return changeRow(db, cookId, rowId, (row) => withRowKcal(row, kcal));
}

/** Puts a removed row back where it was, with the "may repeat it" questions it took with it. */
function undoRemoval(db: KiraMakanDb, cookId: Id, removed: CookIngredient, index: number, askers: readonly Id[]): Undo {
  return async () => {
    await changeCook(db, cookId, (cook) => {
      if (rowIn(cook, removed.id)) return undefined;
      cook.ingredients = insertAt(cook.ingredients, index, removed).map((row) =>
        askers.includes(row.id) && row.duplicateOf === undefined ? { ...row, duplicateOf: removed.id } : row,
      );
      return true;
    });
  };
}

function askersOf(cook: CookDraft, rowId: Id): Id[] {
  return cook.ingredients.filter((row) => row.duplicateOf === rowId).map((row) => row.id);
}

export async function removeRowIn(db: KiraMakanDb, cookId: Id, rowId: Id): Promise<Undo | undefined> {
  const removed = await changeCook(db, cookId, (cook) => {
    const found = rowIn(cook, rowId);
    if (!found) return undefined;
    const askers = askersOf(cook, rowId);
    cook.ingredients = withoutRow(cook.ingredients, rowId);
    return { ...found, askers };
  });
  return removed && undoRemoval(db, cookId, removed.row, removed.index, removed.askers);
}

/** "Same one, or more?": 'same' drops this row, 'more' keeps it. */
export async function answerDuplicateIn(db: KiraMakanDb, cookId: Id, rowId: Id, answer: DuplicateAnswer): Promise<Undo | undefined> {
  const answered = await changeCook(db, cookId, (cook) => {
    const found = rowIn(cook, rowId);
    if (!found || found.row.duplicateOf === undefined) return undefined;
    const askers = askersOf(cook, rowId);
    cook.ingredients = answerDuplicateRows(cook.ingredients, rowId, answer);
    return { ...found, askers };
  });
  if (!answered) return undefined;
  if (answer === 'same') return undoRemoval(db, cookId, answered.row, answered.index, answered.askers);
  return async () => {
    await changeCook(db, cookId, (cook) => {
      const found = rowIn(cook, rowId);
      if (!found || found.row.duplicateOf !== undefined) return undefined;
      cook.ingredients[found.index] = { ...found.row, duplicateOf: answered.row.duplicateOf as Id };
      return true;
    });
  };
}

/** One pot's share of a split row, counted in splitUnit(row): grams, or a fraction of the whole. */
export interface CookShare {
  cookId: Id;
  share: number;
}

interface Placed {
  cookId: Id;
  row: CookIngredient;
}

/**
 * Takes a row out of `fromId` and puts the parts where they go, in one transaction. The part that
 * stays keeps the row's id and place; the others get new ids. Undefined when the row or a cook is
 * gone. The cook you're on (`fromId`) stays the one used last.
 */
async function distributeRow(
  db: KiraMakanDb,
  fromId: Id,
  rowId: Id,
  split: (row: CookIngredient) => Placed[],
): Promise<Undo | undefined> {
  const done = await inCooks(db, async () => {
    const from = await db.cooks.get(fromId);
    const found = from && rowIn(from, rowId);
    if (!from || !found) return undefined;
    const placed = split(found.row);
    const targets = new Map<Id, CookDraft>();
    for (const part of placed) {
      if (part.cookId === fromId) continue;
      const target = await db.cooks.get(part.cookId);
      if (!target) return undefined;
      targets.set(target.id, target);
    }
    const askers = askersOf(from, rowId);
    const stays = placed.find((part) => part.cookId === fromId);
    const kept: Placed[] = [];
    /** Oil answers dropped because a part arrived (askOilAgain), for the undo. */
    const oilAnswers = new Map<Id, number>();
    /** Water answers dropped the same way (askWaterAgain). */
    const waterAnswers = new Map<Id, WaterAnswer>();
    if (stays) {
      const row = { ...stays.row, id: rowId };
      from.ingredients[found.index] = row;
      kept.push({ cookId: fromId, row });
    } else {
      from.ingredients = withoutRow(from.ingredients, rowId);
    }
    for (const part of placed) {
      const target = targets.get(part.cookId);
      if (!target) continue;
      const row = { ...part.row, id: newId() };
      target.ingredients.push(row);
      kept.push({ cookId: target.id, row });
      const answered = target.oilTbsp;
      if (askOilAgain(target, [row])) oilAnswers.set(target.id, answered as number);
      const water = target.water;
      if (askWaterAgain(target, [row])) waterAnswers.set(target.id, water as WaterAnswer);
      await touch(db, target);
      await db.cooks.put(target);
    }
    await touch(db, from);
    await db.cooks.put(from);
    return { original: found.row, index: found.index, askers, parts: kept, oilAnswers, waterAnswers };
  });
  if (!done) return undefined;

  return () =>
    inCooks(db, async () => {
      // Only while every part is still where it went, unchanged: otherwise putting the whole row
      // back could count some of it twice (a part's pot may already be saved).
      const cooks = new Map<Id, CookDraft>();
      for (const id of new Set([fromId, ...done.parts.map((part) => part.cookId)])) {
        const cook = await db.cooks.get(id);
        if (!cook) return;
        cooks.set(id, cook);
      }
      for (const part of done.parts) {
        const current = rowIn(cooks.get(part.cookId) as CookDraft, part.row.id);
        if (!current || fingerprint(current.row) !== fingerprint(part.row)) return;
      }
      for (const part of done.parts) {
        const cook = cooks.get(part.cookId) as CookDraft;
        cook.ingredients = cook.ingredients.filter((row) => row.id !== part.row.id);
      }
      // The answers those parts dropped stand again, unless one was given since.
      for (const [id, tbsp] of done.oilAnswers) {
        const cook = cooks.get(id) as CookDraft;
        cook.oilTbsp ??= tbsp;
      }
      for (const [id, water] of done.waterAnswers) {
        const cook = cooks.get(id) as CookDraft;
        cook.water ??= water;
      }
      const from = cooks.get(fromId) as CookDraft;
      from.ingredients = insertAt(from.ingredients, done.index, done.original).map((row) =>
        done.askers.includes(row.id) && row.duplicateOf === undefined ? { ...row, duplicateOf: done.original.id } : row,
      );
      for (const cook of [...cooks.values()].sort((a, b) => Number(a.id === fromId) - Number(b.id === fromId))) {
        await touch(db, cook);
        await db.cooks.put(cook);
      }
    });
}

/** "Move to…": the row, as it is, goes to another cook. No new AI call. */
export function moveRowIn(db: KiraMakanDb, fromId: Id, rowId: Id, toId: Id): Promise<Undo | undefined> {
  if (fromId === toId) return Promise.resolve(undefined);
  return distributeRow(db, fromId, rowId, (row) => [{ cookId: toId, row: withoutDuplicateMark(row) }]);
}

/**
 * "Split between pots": each pot's share of the row, which must add up to the whole (grams for a
 * row with a weight, fractions of 1 otherwise: see splitUnit). A share of 0 leaves that pot out,
 * this one included. Throws a RangeError when the shares don't add up or name a pot twice.
 */
export function splitRowIn(db: KiraMakanDb, fromId: Id, rowId: Id, shares: readonly CookShare[]): Promise<Undo | undefined> {
  const wanted = shares.filter((s) => s.share !== 0);
  if (new Set(wanted.map((s) => s.cookId)).size !== wanted.length) {
    return Promise.reject(new RangeError('Each pot can have one share'));
  }
  return distributeRow(db, fromId, rowId, (row) => {
    const parts = splitRowParts(
      withoutDuplicateMark(row),
      wanted.map((s) => s.share),
    );
    return parts.map((part, i) => ({ cookId: (wanted[i] as CookShare).cookId, row: part }));
  });
}

// ---------------------------------------------------------------------------
// The check, and servings
// ---------------------------------------------------------------------------

/** "Cooking oil or ghee": tablespoons on top of the rows (0 = none, or no more); undefined unanswers it. */
export async function setOilAnswerIn(db: KiraMakanDb, cookId: Id, tbsp: number | undefined): Promise<void> {
  if (tbsp !== undefined && !(Number.isFinite(tbsp) && tbsp >= 0 && tbsp <= MAX_OIL_TBSP)) {
    throw new RangeError(`Oil must be 0–${MAX_OIL_TBSP} tbsp: ${tbsp}`);
  }
  await changeCook(db, cookId, (cook) => {
    if (tbsp === undefined) delete cook.oilTbsp;
    else cook.oilTbsp = tbsp;
    return true;
  });
}

export async function setWaterAnswerIn(db: KiraMakanDb, cookId: Id, water: WaterAnswer | undefined): Promise<void> {
  await changeCook(db, cookId, (cook) => {
    if (water === undefined) delete cook.water;
    else cook.water = water;
    return true;
  });
}

/** The − and + on the servings screen: a whole number kept within 1–30. The pot's total never moves. */
export async function setServingsIn(db: KiraMakanDb, cookId: Id, servings: number): Promise<void> {
  const clamped = clampServings(servings);
  if (clamped === undefined) throw new RangeError(`Servings must be a number: ${servings}`);
  await changeCook(db, cookId, (cook) => {
    cook.servings = clamped;
    // Setting the number answers "the photo and the ingredients disagree"; an earlier choice of weight stands.
    if (cook.potEstimate) cook.weightChoice ??= 'manual';
    return true;
  });
}

/**
 * "Use the photo" or "Use the ingredients" (the middle of their range ÷ a typical serving). False
 * when there's no pot reading, or the ingredients can't predict a weight.
 */
export async function chooseCookedWeightIn(db: KiraMakanDb, cookId: Id, choice: 'photo' | 'ingredients'): Promise<boolean> {
  const chosen = await changeCook(db, cookId, (cook) => {
    const check = cookedWeightCheck(cook);
    const servings = choice === 'photo' ? check.photoServings : check.ingredientServings;
    if (servings === undefined) return undefined;
    cook.servings = servings;
    cook.weightChoice = choice;
    return true;
  });
  return chosen ?? false;
}

function rememberHandled(cook: CookDraft, food: string): void {
  const name = food.trim();
  const ignored = cook.ignoredFoods ?? [];
  if (name && !ignored.some((other) => other.toLowerCase() === name.toLowerCase())) cook.ignoredFoods = [...ignored, name];
}

/** "Ignore" on a food the pot photo shows but the list doesn't. */
export async function ignoreFoodIn(db: KiraMakanDb, cookId: Id, food: string): Promise<void> {
  await changeCook(db, cookId, (cook) => {
    rememberHandled(cook, food);
    return true;
  });
}

/**
 * "Add" on such a food: typed rows for it (with an amount when you give one). The total grows and
 * the servings stay. The food stops being asked about even if the reader names it differently.
 */
export async function addNotInListFoodIn(db: KiraMakanDb, cookId: Id, food: string, amount = ''): Promise<CookIngredient[]> {
  const added = await changeCook(db, cookId, (cook) => {
    const rows = typedRows(`${amount} ${food}`.trim(), newId);
    if (rows.length === 0) return undefined;
    cook.ingredients.push(...rows);
    askOilAgain(cook, rows);
    askWaterAgain(cook, rows);
    rememberHandled(cook, food);
    return rows;
  });
  return added ?? [];
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** Forgets the pot reading and the servings that came with it. */
function clearPotEstimate(cook: CookDraft): void {
  delete cook.potEstimate;
  delete cook.servings;
  delete cook.weightChoice;
}

/**
 * Adds a photo, waiting to be read. The camera's file is stored first, then shrunk (if that
 * fails the file stays). A new pot photo replaces the one before it, with its reading and
 * servings: a late answer about the old photo is then dropped. Resolves with the photo's id once
 * shrunk, or undefined when the cook is gone. The row shows as soon as the file is stored.
 */
export async function addPhotoIn(
  db: KiraMakanDb,
  cookId: Id,
  file: Blob,
  kind: CookPhotoKind,
  deps: { prepare?: PreparePhoto } = {},
): Promise<Id | undefined> {
  const id = newId();
  // The queue waits for this before reading the photo.
  const prepared = beginPreparing(id);
  try {
    const added = await inCooks(db, async () => {
      const cook = await db.cooks.get(cookId);
      if (!cook) return false;
      await touch(db, cook);
      if (kind === 'pot') {
        const earlier = await db.cookPhotos.where('cookId').equals(cookId).filter((p) => p.kind === 'pot').primaryKeys();
        await db.cookPhotos.bulkDelete(earlier);
        clearPotEstimate(cook);
      }
      // The touch's stamp is later than every earlier one, so photos keep their order.
      await db.cookPhotos.add({ id, cookId, kind, blob: file, thumb: file, status: 'waiting', createdAt: cook.updatedAt });
      await db.cooks.put(cook);
      return true;
    });
    if (!added) return undefined;
    try {
      const small = await (deps.prepare ?? prepareCookPhoto)(file);
      await db.cookPhotos.update(id, { blob: small.blob, thumb: small.thumb });
    } catch {
      // The camera's file is saved: it can be read as it is.
    }
    return id;
  } finally {
    prepared();
  }
}

/** Try again: a failed photo waits to be read once more. */
export function retryPhotoIn(db: KiraMakanDb, photoId: Id): Promise<boolean> {
  return inCooks(db, async () => {
    const photo = await db.cookPhotos.get(photoId);
    if (!photo || photo.status !== 'failed') return false;
    const next: CookPhoto = { ...photo, status: 'waiting' };
    delete next.error;
    delete next.retryAt;
    await db.cookPhotos.put(next);
    const cook = await db.cooks.get(photo.cookId);
    if (cook) {
      await touch(db, cook);
      await db.cooks.put(cook);
    }
    return true;
  });
}

/**
 * Removes a photo. A result still on its way is dropped. Rows already read from it stay (they
 * are removed like any row). Removing the pot photo takes its reading and servings with it.
 */
export function removePhotoIn(db: KiraMakanDb, photoId: Id): Promise<void> {
  return inCooks(db, async () => {
    const photo = await db.cookPhotos.get(photoId);
    if (!photo) return;
    await db.cookPhotos.delete(photoId);
    const cook = await db.cooks.get(photo.cookId);
    if (!cook) return;
    if (cook.potEstimate?.photoId === photoId) clearPotEstimate(cook);
    await touch(db, cook);
    await db.cooks.put(cook);
  });
}

/**
 * "Type it instead": the typed rows replace an ingredient photo, in one transaction. When the
 * text gives no rows the photo stays, and nothing changes.
 */
export function typeInsteadIn(db: KiraMakanDb, photoId: Id, text: string): Promise<CookIngredient[]> {
  return inCooks(db, async () => {
    const photo = await db.cookPhotos.get(photoId);
    if (!photo || photo.kind !== 'ingredient' || photo.status === 'done') return [];
    const cook = await db.cooks.get(photo.cookId);
    if (!cook) return [];
    const rows = typedRows(text, newId, givenName(cook));
    if (rows.length === 0) return [];
    cook.ingredients.push(...rows);
    askOilAgain(cook, rows);
    askWaterAgain(cook, rows);
    await touch(db, cook);
    await db.cooks.put(cook);
    await db.cookPhotos.delete(photoId);
    return rows;
  });
}

/**
 * Moves an ingredient photo that hasn't given its rows yet (waiting, being read or failed) to
 * another cook; whatever is read from it arrives there. A photo already read moves row by row
 * (moveRowIn), and a pot photo belongs to the pot it shows. False when it can't be moved.
 */
export function movePhotoIn(db: KiraMakanDb, photoId: Id, toCookId: Id): Promise<boolean> {
  return inCooks(db, async () => {
    const photo = await db.cookPhotos.get(photoId);
    if (!photo || photo.kind !== 'ingredient' || photo.status === 'done' || photo.cookId === toCookId) return false;
    const [from, to] = await Promise.all([db.cooks.get(photo.cookId), db.cooks.get(toCookId)]);
    if (!to) return false;
    await db.cookPhotos.update(photoId, { cookId: toCookId });
    await touch(db, to);
    await db.cooks.put(to);
    if (from) {
      await touch(db, from);
      await db.cooks.put(from);
    }
    return true;
  });
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

/** The cook can't be saved yet; `problem` says what's in the way. */
export class CookSaveError extends Error {
  override readonly name = 'CookSaveError';
  readonly problem: CookSaveProblem;

  constructor(problem: CookSaveProblem) {
    super(`The cook can't be saved yet: ${problem.code}`);
    this.problem = problem;
  }
}

export interface SaveCookDeps {
  /** The pot's small picture, as a data URL (default makeSyncThumb: at most 16,000 characters). */
  makeThumb?: (source: Blob) => Promise<string | undefined>;
}

/**
 * Save to fridge: the pot is written and the cook and its photos deleted in one transaction, so
 * a second tap finds no cook and makes no second pot (it resolves undefined). The pot holds the
 * effective ingredients (the oil answer included). With a pot reading it is dated the day the pot
 * photo was taken, with its picture and cooked weight (not the weight if you chose the
 * ingredients' one); with servings set by hand it is dated today and needs a name of its own.
 * Throws a CookSaveError while something is unfinished, and a RangeError for servings outside 1–30.
 */
export async function saveCookAsPotIn(
  db: KiraMakanDb,
  cookId: Id,
  opts: { servings: number },
  deps: SaveCookDeps = {},
): Promise<Pot | undefined> {
  const before = await readCookIn(db, cookId);
  if (!before) return undefined;
  // Drawing the picture takes longer than a transaction stays open, so it comes first.
  const picturedId = before.cook.potEstimate?.photoId;
  const picture = before.photos.find((photo) => photo.id === picturedId);
  const thumb = picture ? await (deps.makeThumb ?? makeSyncThumb)(picture.thumb).catch(() => undefined) : undefined;

  return db.transaction('rw', [db.cooks, db.cookPhotos, db.pots, db.profile], async () => {
    const cook = await db.cooks.get(cookId);
    if (!cook) return undefined;
    const photos = await db.cookPhotos.where('cookId').equals(cookId).toArray();
    const problem = cookSaveProblem(cook, photos);
    if (problem) throw new CookSaveError(problem);

    const ingredients = effectiveIngredients(cook).map(potIngredientOf);
    const estimate = cook.potEstimate;
    const input: NewPotInput = {
      name: cook.name,
      recipeText: recipeTextOf(ingredients),
      ingredients,
      servings: opts.servings,
      cookedOn: estimate ? todayFor(await db.profile.get('me'), new Date(estimate.takenAt)) : await getToday(db),
    };
    if (estimate) {
      if (cook.weightChoice !== 'ingredients') input.cookedGrams = estimate.cookedGrams.likely;
      if (thumb !== undefined && estimate.photoId === picturedId) input.thumb = thumb;
    }
    const pot = await createPotIn(db, input);
    await db.cookPhotos.where('cookId').equals(cookId).delete();
    await db.cooks.delete(cookId);
    return pot;
  });
}
