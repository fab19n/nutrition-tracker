/**
 * The rules for a cook's ingredient rows (design/cook-a-meal-spec.md §2, §3.3, §3.4, §4). Pure,
 * so the screens, the cook store and the photo queue share one answer to each question.
 *
 * - A row with `per100g` is weight-based: macros are per100g × grams ÷ 100. Without grams it
 *   counts as zero and "needs amount". A row without `per100g` was typed and read by the offline
 *   catalogue, and its macros stand on their own.
 * - The AI gives per-100 g values, never totals: the arithmetic is all here.
 * - The oil answered before the pot photo is a row of its own that is derived, never stored.
 *   effectiveIngredients(draft) is the list that totals, the pot request and the saved pot use.
 */
import { normaliseName } from '@/data/catalogue';
import type { Id, IngredientGroup, Macros, PotIngredient } from '@/domain/types';
import type { PotPhotoRequest, IngredientPhotoRequest, ReadFood } from '@/estimate/cookTypes';
import {
  MAX_INGREDIENT_GRAMS,
  OIL_GRAMS_PER_TBSP,
  RICE_CUP_GRAMS,
  oilIngredient,
  parseRecipeLine,
  quantityText,
  recipeTotal,
  splitRecipe,
  weighedMacros,
  weightText,
  withIngredientKcal,
} from '@/estimate/recipe';
import { applyIngredientEdit } from '@/screens/Pots/potModel';
import type { IngredientEdit } from '@/components/IngredientRow/IngredientRow';
import type { CookDraft, CookIngredient } from './types';

export { OIL_GRAMS_PER_TBSP, RICE_CUP_GRAMS, weighedMacros, weightText };
export type { IngredientEdit };

/** The most one row can weigh. */
export const MAX_ROW_GRAMS = MAX_INGREDIENT_GRAMS;
/** The longest ingredient name kept. */
export const MAX_ROW_NAME = 80;

// ---------------------------------------------------------------------------
// Weights
// ---------------------------------------------------------------------------

/** A weight-based row with no weight yet: it counts as zero, and the cook can't finish. */
export function needsAmount(row: Pick<CookIngredient, 'per100g' | 'grams'>): boolean {
  return row.per100g !== undefined && row.grams === undefined;
}

/** A pack, bottle, tin or sack: the row asks "How much went in?" (answered or not). */
export function asksHowMuch(row: Pick<CookIngredient, 'per100g' | 'packGrams'>): boolean {
  return row.per100g !== undefined && row.packGrams !== undefined && row.packGrams > 0;
}

export type PackChoice = 'all' | 'half' | 'quarter';

/** The "How much went in?" chips, in order (All · ½ · ¼). Typed grams are the fourth answer. */
export const PACK_CHOICES: readonly PackChoice[] = ['all', 'half', 'quarter'];
export const PACK_SHARES: Readonly<Record<PackChoice, number>> = { all: 1, half: 0.5, quarter: 0.25 };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** The grams a pack chip means; undefined for a row with no pack. */
export function packChoiceGrams(row: Pick<CookIngredient, 'packGrams'>, choice: PackChoice): number | undefined {
  if (row.packGrams === undefined || !(row.packGrams > 0)) return undefined;
  return round1(row.packGrams * PACK_SHARES[choice]);
}

/** The chip a row's weight matches, so it shows as selected; undefined for typed grams or no weight. */
export function selectedPackChoice(row: Pick<CookIngredient, 'packGrams' | 'grams'>): PackChoice | undefined {
  if (row.grams === undefined) return undefined;
  return PACK_CHOICES.find((choice) => packChoiceGrams(row, choice) === row.grams);
}

/** Raw rice measured by the rice cooker's cup (180 ml, about 150 g). */
export function riceCupGrams(cups: number): number {
  return round1(cups * RICE_CUP_GRAMS);
}

/** A weight you could have typed: more than nothing, at most MAX_ROW_GRAMS. */
export function isRowGrams(grams: number): boolean {
  return Number.isFinite(grams) && grams >= 0.1 && grams <= MAX_ROW_GRAMS;
}

/**
 * The row with the weight you gave it (or, with undefined, waiting for one again). The weight is
 * then yours ('typed'), which also settles a "Check" chip. Only for weight-based rows: a row
 * without per100g is changed through its amount text (editCookRow).
 */
export function withRowGrams(row: CookIngredient, grams: number | undefined): CookIngredient {
  if (!row.per100g) throw new RangeError(`"${row.name}" has no per-100 g values to weigh`);
  if (grams === undefined) {
    const next: CookIngredient = { ...row, amount: '', macros: weighedMacros(row.per100g, undefined) };
    delete next.grams;
    delete next.gramsFrom;
    return next;
  }
  if (!isRowGrams(grams)) throw new RangeError(`A weight must be over 0 and at most ${MAX_ROW_GRAMS} g: ${grams}`);
  const rounded = round1(grams);
  return { ...row, grams: rounded, gramsFrom: 'typed', amount: weightText(rounded), macros: weighedMacros(row.per100g, rounded) };
}

/**
 * The row with a pack chip's share of its pack. Choosing the share doesn't make the pack's size
 * yours: when that was judged by eye or counted, the weight stays "about" (and keeps its Check
 * chip). Throws a RangeError for a row with no pack.
 */
export function withPackChoice(row: CookIngredient, choice: PackChoice): CookIngredient {
  const grams = packChoiceGrams(row, choice);
  if (grams === undefined) throw new RangeError(`"${row.name}" has no pack to take a share of`);
  const next = withRowGrams(row, grams);
  return row.packFrom === 'eye' || row.packFrom === 'count' ? { ...next, gramsFrom: row.packFrom } : next;
}

/** A kcal figure you typed. It moves the per-100 g values too, so a later weight change keeps it. */
export function withRowKcal(row: CookIngredient, kcal: number): CookIngredient {
  return withIngredientKcal(row, kcal);
}

/** The row editor's name, amount and kcal applied to a cook's row (see applyIngredientEdit). */
export function editCookRow(row: CookIngredient, edit: IngredientEdit): CookIngredient {
  const named = { ...edit, name: edit.name.trim().slice(0, MAX_ROW_NAME) };
  return applyIngredientEdit(row, named, false, { weights: true }) ?? row;
}

// ---------------------------------------------------------------------------
// "Check" this weight
// ---------------------------------------------------------------------------

/** How wrong a weight judged by eye is assumed to be. A starting value. */
export const CHECK_ERROR_SHARE = 0.25;
/** An error that moves the pot by this much is worth a look. A starting value. */
export const CHECK_MIN_KCAL = 100;

/**
 * Whether a row shows "about" and a Check chip: its weight was judged by eye, and being 25% out
 * would move the pot by 100 kcal or more. Confirming or changing the weight settles it.
 */
export function needsCheck(row: Pick<CookIngredient, 'gramsFrom' | 'grams' | 'macros'>): boolean {
  return row.gramsFrom === 'eye' && row.grams !== undefined && row.macros.kcal * CHECK_ERROR_SHARE >= CHECK_MIN_KCAL;
}

// ---------------------------------------------------------------------------
// Rows from a photo
// ---------------------------------------------------------------------------

function finiteOrZero(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function cleanPer100g(per: Macros): Macros {
  return {
    kcal: finiteOrZero(per.kcal),
    proteinG: finiteOrZero(per.proteinG),
    carbsG: finiteOrZero(per.carbsG),
    fatG: finiteOrZero(per.fatG),
  };
}

/** A weight from the AI: kept when it's a usable one, else the row asks. */
function readGrams(grams: number | null): number | undefined {
  return grams !== null && isRowGrams(grams) ? round1(grams) : undefined;
}

/**
 * "A bottle of oil or a sack of rice has no default and must be answered" (spec §3.3). The prompt
 * tells the AI to give no weight for one; this holds when it gives one anyway, because taken as
 * the amount used it adds thousands of kcal. A weight off a scale was measured, so it stands.
 * Starting values.
 */
const SUPPLY = {
  /** A pack this full (a share of its size) is the supply itself, not what was taken from it. */
  fullShare: 0.9,
  /** Oil: any full container over this… */
  oilPackedGrams: 100,
  /** …or this much with no container size at all. */
  oilGrams: 500,
  /** Rice, dhal, flour, sugar: this much, loose or a full pack. */
  dryGrams: 1000,
  /** What makes an 'other' food a dry supply such as flour or sugar. */
  dryKcalPer100g: 300,
} as const;

function looksLikeSupply(food: ReadFood, grams: number, pack: number | undefined): boolean {
  if (food.gramsFrom === 'scale') return false;
  const full = pack !== undefined && grams >= pack * SUPPLY.fullShare;
  if (food.group === 'oil') return pack === undefined ? grams >= SUPPLY.oilGrams : full && grams > SUPPLY.oilPackedGrams;
  const dry =
    food.group === 'rawGrain' || food.group === 'driedLegume' || (food.group === 'other' && food.per100g.kcal >= SUPPLY.dryKcalPer100g);
  return dry && grams >= SUPPLY.dryGrams && (pack === undefined || full);
}

export interface ReadRowsOptions {
  /** The cook photo they were read from. */
  photoId: Id;
  /** The refs sent as `already`, back to row ids (ingredientRequestRows). */
  refs: ReadonlyMap<string, Id>;
  /** The rows the cook has now: a "may repeat" mark pointing anywhere else is dropped. */
  rows: readonly Pick<CookIngredient, 'id'>[];
  makeId: () => Id;
}

/**
 * A photo's foods as cook rows. The weight seen is the amount used; without one the row asks, and
 * so it does for what looks like a whole supply (looksLikeSupply).
 */
export function rowsFromRead(foods: readonly ReadFood[], opts: ReadRowsOptions): CookIngredient[] {
  const present = new Set(opts.rows.map((row) => row.id));
  return foods.map((food) => {
    const per100g = cleanPer100g(food.per100g);
    const seen = readGrams(food.gramsSeen);
    let pack = readGrams(food.packGrams);
    const supply = seen !== undefined && looksLikeSupply(food, seen, pack);
    // What was seen is then the pack, so "All" is still one tap when it really did all go in.
    if (supply) pack ??= seen;
    const grams = supply ? undefined : seen;
    const row: CookIngredient = {
      id: opts.makeId(),
      name: food.name.trim().slice(0, MAX_ROW_NAME) || 'Ingredient',
      amount: grams === undefined ? '' : weightText(grams),
      macros: weighedMacros(per100g, grams),
      source: food.per100From === 'label' ? 'label' : 'aiGuess',
      per100g,
      group: food.group,
      confidence: food.confidence,
      photoId: opts.photoId,
    };
    if (grams !== undefined) {
      row.grams = grams;
      row.gramsFrom = food.gramsFrom;
    }
    if (pack !== undefined) {
      row.packGrams = pack;
      row.packFrom = food.gramsFrom;
    }
    if (food.count !== null && Number.isFinite(food.count) && food.count >= 1) row.count = Math.round(food.count);
    const repeats = food.duplicateOf === null ? undefined : opts.refs.get(food.duplicateOf);
    if (repeats !== undefined && present.has(repeats)) row.duplicateOf = repeats;
    return row;
  });
}

/**
 * The rows already added, as an ingredient request sends them: short references ("r1") instead of
 * ids, and the map back from them.
 */
export function ingredientRequestRows(rows: readonly CookIngredient[]): {
  already: IngredientPhotoRequest['already'];
  refs: Map<string, Id>;
} {
  const refs = new Map<string, Id>();
  const already = rows.map((row, index) => {
    const ref = `r${index + 1}`;
    refs.set(ref, row.id);
    return row.grams === undefined ? { ref, name: row.name } : { ref, name: row.name, grams: row.grams };
  });
  return { already, refs };
}

/** What went in, as a pot request sends it: names with grams, or the typed amount without a weight. */
export function potRequestIngredients(rows: readonly CookIngredient[]): PotPhotoRequest['ingredients'] {
  return rows.map((row) => {
    if (row.grams !== undefined) return { name: row.name, grams: row.grams };
    return row.amount ? { name: row.name, amount: row.amount } : { name: row.name };
  });
}

// ---------------------------------------------------------------------------
// Typed rows
// ---------------------------------------------------------------------------

/**
 * "Type it": rows read by the offline ingredient reader. A row gets a weight and a food group
 * only where the text says them reliably (see recipe.ts). Empty when nothing could be read.
 */
export function typedRows(text: string, makeId: () => Id, dishName?: string): CookIngredient[] {
  return splitRecipe(text, { weights: true, makeId: () => makeId(), ...(dishName ? { title: dishName } : {}) });
}

// ---------------------------------------------------------------------------
// "Same one, or more?"
// ---------------------------------------------------------------------------

export type DuplicateAnswer = 'same' | 'more';

/** Rows without the one removed, and no row left asking whether it repeats it. */
export function withoutRow(rows: readonly CookIngredient[], rowId: Id): CookIngredient[] {
  return rows
    .filter((row) => row.id !== rowId)
    .map((row) => {
      if (row.duplicateOf !== rowId) return row;
      const next = { ...row };
      delete next.duplicateOf;
      return next;
    });
}

/** The row with no open "Same one, or more?" question. */
export function withoutDuplicateMark(row: CookIngredient): CookIngredient {
  const next = { ...row };
  delete next.duplicateOf;
  return next;
}

/** "Same one" drops the new row (it was already counted); "More" keeps it and stops asking. */
export function answerDuplicateRows(rows: readonly CookIngredient[], rowId: Id, answer: DuplicateAnswer): CookIngredient[] {
  if (answer === 'same') return withoutRow(rows, rowId);
  return rows.map((row) => (row.id === rowId ? withoutDuplicateMark(row) : row));
}

/** The row a "Same one, or more?" question points at, while there is one to ask about. */
export function duplicateOfRow(row: CookIngredient, rows: readonly CookIngredient[]): CookIngredient | undefined {
  return row.duplicateOf === undefined ? undefined : rows.find((other) => other.id === row.duplicateOf);
}

// ---------------------------------------------------------------------------
// Split between pots
// ---------------------------------------------------------------------------

/** How a row's shares are counted: grams when it has a weight, else fractions of the whole (0–1). */
export function splitUnit(row: Pick<CookIngredient, 'grams'>): 'grams' | 'fraction' {
  return row.grams !== undefined && row.grams > 0 ? 'grams' : 'fraction';
}

/** How far the shares may be from the whole: half a gram, or a percent of a row split by fraction. */
const SPLIT_SLACK = { grams: 0.5, fraction: 0.01 } as const;

/** "2 biji" × ½ → "1 biji"; text that doesn't start with a number is said to be a share of itself. */
function shareText(amount: string, fraction: number): string {
  if (!amount) return '';
  const match = /^(\d+(?:\.\d+)?)?(?:\s*([½¼¾]))?(?![\d.,/⁄½¼¾-])(.*)$/s.exec(amount);
  const glyphs: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75 };
  const quantity = match ? Number(match[1] ?? 0) + (glyphs[match[2] ?? ''] ?? 0) : 0;
  if (match && quantity > 0) return `${quantityText(quantity * fraction)}${match[3] ?? ''}`;
  const half = parseRecipeLine(amount);
  const what = half.quantity === undefined ? amount : `(${amount})`;
  return `${quantityText(fraction)} of ${what}`;
}

/** Whether a row can be split: a weight-based one needs a weight, or a pack to share out. */
export function canSplit(row: Pick<CookIngredient, 'per100g' | 'grams' | 'packGrams'>): boolean {
  return !needsAmount(row) || asksHowMuch(row);
}

/**
 * One part of a row: `fraction` of it. A weighed part's grams are exact; the rest scales. `pack` is
 * this part's share of a pack nobody has answered for yet.
 */
function partOf(row: CookIngredient, fraction: number, grams: number | undefined, pack: number | undefined): CookIngredient {
  const next: CookIngredient = { ...row, macros: { ...row.macros } };
  if (row.per100g) next.per100g = { ...row.per100g };
  delete next.count;
  if (fraction < 1) {
    // A part of a weight already answered mustn't offer "All" of the pack again.
    if (grams !== undefined) {
      delete next.packGrams;
      delete next.packFrom;
      delete next.packShare;
    } else if (pack !== undefined) {
      // Parts of an unanswered pack still ask, and "All" then means this dish's share of it.
      next.packGrams = pack;
      next.packShare = true;
    }
  }
  if (grams !== undefined) {
    next.grams = grams;
    next.amount = weightText(grams);
  } else if (!row.per100g) {
    // (A weight-based row waiting for its weight keeps its amount: each part still asks.)
    next.amount = shareText(row.amount, fraction);
  }
  if (row.per100g) {
    next.macros = weighedMacros(row.per100g, grams);
  } else {
    next.macros = {
      kcal: Math.round(row.macros.kcal * fraction),
      proteinG: round1(row.macros.proteinG * fraction),
      carbsG: round1(row.macros.carbsG * fraction),
      fatG: round1(row.macros.fatG * fraction),
    };
  }
  return next;
}

/**
 * The parts of a row split into `shares` (in splitUnit(row)). The shares must be positive and add
 * up to the whole; the biggest absorbs any rounding, so the weights add up exactly. A pack still
 * waiting for its amount is shared out the same way. Parts keep the row's id: the caller gives the
 * ones that move new ids. Throws a RangeError for a row that has nothing to share (canSplit).
 */
export function splitRowParts(row: CookIngredient, shares: readonly number[]): CookIngredient[] {
  if (!canSplit(row)) throw new RangeError(`"${row.name}" needs an amount before it can be split`);
  const unit = splitUnit(row);
  const whole = unit === 'grams' ? (row.grams ?? 0) : 1;
  if (shares.length === 0 || shares.some((s) => !Number.isFinite(s) || s <= 0)) throw new RangeError('Each share must be more than 0');
  const sum = shares.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - whole) > SPLIT_SLACK[unit] + 1e-9) {
    throw new RangeError(unit === 'grams' ? `The shares must add up to ${whole} g (they make ${sum} g)` : 'The shares must add up to the whole row');
  }
  const biggest = shares.indexOf(Math.max(...shares));
  const rounded = unit === 'grams' ? shares.map(round1) : [...shares];
  rounded[biggest] = whole - rounded.reduce((a, b, i) => (i === biggest ? a : a + b), 0);
  if (unit === 'grams') rounded[biggest] = round1(rounded[biggest] ?? 0);
  if (rounded.some((s) => !(s > 0))) throw new RangeError('Each share must be more than 0');
  const packs = needsAmount(row) ? sharedPack(row.packGrams ?? 0, rounded) : undefined;
  return rounded.map((share, i) => partOf(row, share / whole, unit === 'grams' ? share : undefined, packs?.[i]));
}

/** A pack's size shared out by fractions of 1, to 0.1 g; the biggest share absorbs the rounding. */
function sharedPack(packGrams: number, fractions: readonly number[]): number[] {
  const biggest = fractions.indexOf(Math.max(...fractions));
  const packs = fractions.map((fraction) => round1(packGrams * fraction));
  packs[biggest] = round1(packGrams - packs.reduce((a, b, i) => (i === biggest ? a : a + b), 0));
  return packs;
}

// ---------------------------------------------------------------------------
// The oil answer, and what goes into the pot
// ---------------------------------------------------------------------------

/** The derived oil row's id. It exists only in effectiveIngredients and in a saved pot. */
export const OIL_ROW_ID = 'cook-oil';
/** "Cooking oil or ghee: None · 1 · 2 · 4 tbsp · other". */
export const OIL_ANSWER_CHOICES = [0, 1, 2, 4] as const;
export const MAX_OIL_TBSP = 50;

/** The row the oil answer adds, or undefined for no answer, none, or "no more". */
export function oilAnswerRow(draft: Pick<CookDraft, 'oilTbsp'>): CookIngredient | undefined {
  const tbsp = draft.oilTbsp;
  if (tbsp === undefined || !(tbsp > 0)) return undefined;
  const oil = oilIngredient(tbsp, OIL_ROW_ID);
  const grams = round1(tbsp * OIL_GRAMS_PER_TBSP);
  const per100g: Macros = {
    kcal: (oil.macros.kcal * 100) / grams,
    proteinG: (oil.macros.proteinG * 100) / grams,
    carbsG: (oil.macros.carbsG * 100) / grams,
    fatG: (oil.macros.fatG * 100) / grams,
  };
  return { ...oil, grams, per100g, gramsFrom: 'typed', group: 'oil' };
}

/** Everything that went in: the rows plus the oil from the check. Totals, the pot request and the saved pot use this. */
export function effectiveIngredients(draft: Pick<CookDraft, 'ingredients' | 'oilTbsp'>): CookIngredient[] {
  const oil = oilAnswerRow(draft);
  return oil ? [...draft.ingredients, oil] : draft.ingredients;
}

/** The pot's total. Nothing about the cooked photo or the servings changes it. */
export function cookTotal(draft: Pick<CookDraft, 'ingredients' | 'oilTbsp'>): Macros {
  return recipeTotal(effectiveIngredients(draft));
}

export type HiddenIngredient = 'oil' | 'santan' | 'sugar';

/** What the check before the pot photo asks about, as it reads in a row's name. */
const HIDDEN_WORDS: Readonly<Record<HiddenIngredient, RegExp>> = {
  oil: /\b(oil|minyak|ghee)\b/i,
  santan: /\b(santan|coconut (milk|cream))\b/i,
  sugar: /\b(sugar(?! snap)|gula)\b/i,
};

/** Groups that rule a name match out: "sardines in oil" is fish. */
const NOT_HIDDEN: ReadonlySet<IngredientGroup> = new Set<IngredientGroup>(['meat', 'fish', 'rawGrain', 'driedLegume', 'leafyVeg', 'otherVeg']);

function isListed(row: CookIngredient, kind: HiddenIngredient): boolean {
  if (kind === 'oil' && (row.isOil === true || row.group === 'oil')) return true;
  if (row.group !== undefined && NOT_HIDDEN.has(row.group)) return false;
  return HIDDEN_WORDS[kind].test(row.name);
}

/**
 * Rows already holding oil or ghee, santan or sugar. Where there are some, the check shows them
 * and asks "Any more?", so nothing is counted twice.
 */
export function listedHiddenIngredients(rows: readonly CookIngredient[]): Record<HiddenIngredient, CookIngredient[]> {
  return {
    oil: rows.filter((row) => isListed(row, 'oil')),
    santan: rows.filter((row) => isListed(row, 'santan')),
    sugar: rows.filter((row) => isListed(row, 'sugar')),
  };
}

/**
 * Plain water typed or photographed as a row, with a weight. The water question shows it and asks
 * only about the rest, so the same water isn't counted twice. Water with no weight isn't listed:
 * the cooked-weight check counts it as nothing, so the answer has to cover it. Coconut water has
 * kcal, so it isn't plain water.
 */
export function listedWater(rows: readonly CookIngredient[]): CookIngredient[] {
  return rows.filter(
    (row) =>
      (row.group === undefined || row.group === 'liquid') &&
      (row.grams ?? 0) > 0 &&
      row.macros.kcal === 0 &&
      /\b(air|water|ais|ice)\b/i.test(row.name),
  );
}

/**
 * Call when rows join a dish, as askOilAgain. The water answer is on top of the rows, so water that
 * arrives may be the water already answered for: the answer is dropped and the check asks again
 * ("Any more water besides this?"). "None" stands. True when it dropped one.
 */
export function askWaterAgain(draft: Pick<CookDraft, 'water'>, added: readonly CookIngredient[]): boolean {
  if (draft.water === undefined || draft.water === 'none' || listedWater(added).length === 0) return false;
  delete draft.water;
  return true;
}

/**
 * Call when rows join a dish. The oil answer is on top of the rows, so a new oil row may be that
 * same oil: the answer is dropped and the check asks again ("Any more?"). "None" stands, as it
 * adds nothing. True when it dropped one.
 */
export function askOilAgain(draft: Pick<CookDraft, 'oilTbsp'>, added: readonly CookIngredient[]): boolean {
  if (!((draft.oilTbsp ?? 0) > 0) || listedHiddenIngredients(added).oil.length === 0) return false;
  delete draft.oilTbsp;
  return true;
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

/** The row as a pot keeps it: nothing that only mattered while cooking. */
export function potIngredientOf(row: CookIngredient): PotIngredient {
  const ingredient: PotIngredient = { id: row.id, name: row.name, amount: row.amount, macros: { ...row.macros }, source: row.source };
  if (row.isOil) ingredient.isOil = true;
  if (row.grams !== undefined) ingredient.grams = row.grams;
  if (row.per100g) ingredient.per100g = { ...row.per100g };
  if (row.gramsFrom) ingredient.gramsFrom = row.gramsFrom;
  if (row.group) ingredient.group = row.group;
  if (row.roughGuess) ingredient.roughGuess = true;
  return ingredient;
}

/** The pot's recipe as a line of text: "900 g Ayam, 1 tin Santan". */
export function recipeTextOf(rows: readonly Pick<PotIngredient, 'name' | 'amount'>[]): string {
  return rows.map((row) => (row.amount && !isNameInAmount(row) ? `${row.amount} ${row.name}` : row.name)).join(', ');
}

/** The spice allowance's amount is the words typed, which say more than its name. */
function isNameInAmount(row: Pick<PotIngredient, 'name' | 'amount'>): boolean {
  return normaliseName(row.amount).includes(normaliseName(row.name));
}
