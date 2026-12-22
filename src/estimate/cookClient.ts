/**
 * Cook a meal's client for the estimate endpoint (design/cook-a-meal-spec.md §4; the contract is
 * cookTypes.ts). Same endpoint, sign-in, cancelling and errors as meals (aiClient.ts).
 *
 * Only what the contract lists is sent: the photo, the dish name, ingredient names and weights and
 * the water answer. Each request is built field by field, so a caller passing whole cook rows
 * never sends the rest of them, and a photo goes under a fixed name, never its file's.
 *
 * An answer without the right `kind` comes from an older deployed function, which reads any photo
 * as a meal: 'outdatedServer'. A 400 stays 'http', since an older and a current function only
 * refuse a photo for the same reasons.
 */
import type { IngredientGroup, Macros } from '@/domain/types';
import { ESTIMATE_PHOTO_TIMEOUT_MS, callEstimateEndpoint, type AiClientConfig } from './aiClient';
import type { CookReader, IngredientPhotoRequest, IngredientRead, PotPhotoRequest, PotRead, ReadConfidence, ReadFood } from './cookTypes';
import { EstimateUnavailableError } from './errors';
import type { EstimateOptions } from './types';

/** The same limits the endpoint holds its answers to (supabase/functions/estimate/cook.ts). */
const MAX_KCAL_PER_100G = 900;
const MAX_FOOD_GRAMS = 50_000;

const CONFIDENCES: readonly ReadConfidence[] = ['high', 'medium', 'low'];
const GRAMS_FROM: readonly ReadFood['gramsFrom'][] = ['label', 'scale', 'count', 'eye'];
const GROUPS: readonly IngredientGroup[] = ['meat', 'fish', 'rawGrain', 'driedLegume', 'leafyVeg', 'otherVeg', 'liquid', 'oil', 'other'];

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

/** A dish name worth sending, as the `dishName` field or nothing. */
function dishNameField(name: string | undefined): { dishName?: string } {
  const trimmed = name?.trim();
  return trimmed ? { dishName: trimmed } : {};
}

function gramsField(grams: number | undefined): { grams?: number } {
  return grams !== undefined && Number.isFinite(grams) && grams > 0 ? { grams } : {};
}

function ingredientPayload({ dishName, already }: IngredientPhotoRequest): Record<string, unknown> {
  return {
    kind: 'ingredient',
    ...dishNameField(dishName),
    already: already.map(({ ref, name, grams }) => ({ ref, name, ...gramsField(grams) })),
  };
}

function potPayload({ dishName, ingredients, water }: PotPhotoRequest): Record<string, unknown> {
  return {
    kind: 'pot',
    ...dishNameField(dishName),
    ingredients: ingredients.map(({ name, grams, amount }) => {
      const weight = gramsField(grams);
      // The typed amount stands in for a weight, so a weighed row doesn't send it.
      return weight.grams === undefined && amount?.trim() ? { name, amount: amount.trim() } : { name, ...weight };
    }),
    ...(water ? { water } : {}),
  };
}

/** A photo and its request, as the endpoint reads them. */
export function multipart(payload: Record<string, unknown>, photo: Blob, photoName: string): { body: BodyInit; headers: Record<string, string> } {
  const form = new FormData();
  form.append('request', JSON.stringify(payload));
  form.append('photo', photo, photoName);
  // No Content-Type: the browser adds the multipart boundary.
  return { body: form, headers: { Accept: 'application/json' } };
}

// ---------------------------------------------------------------------------
// What comes back
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function positive(value: unknown): number | undefined {
  return nonNegative(value) || undefined;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.find((option) => option === value) ?? fallback;
}

function badResponse(message: string): EstimateUnavailableError {
  return new EstimateUnavailableError('badResponse', message);
}

/** The answer to a request of this kind. Anything else is what an older function would send back. */
export function answerOfKind(body: unknown, kind: 'ingredient' | 'pot' | 'menu'): Json {
  if (!isRecord(body)) throw badResponse('The estimate response is not an object.');
  if (body.kind !== kind) {
    throw new EstimateUnavailableError('outdatedServer', `The estimate endpoint didn't answer as "${kind}": it needs deploying again.`);
  }
  return body;
}

/** A weight, or null: an absurd one is dropped so the row asks, rather than counting it. */
function weightOrNull(value: unknown): number | null {
  const grams = positive(value);
  return grams !== undefined && grams <= MAX_FOOD_GRAMS ? grams : null;
}

function parsePer100g(value: unknown): Macros | undefined {
  if (!isRecord(value)) return undefined;
  const kcal = nonNegative(value.kcal);
  if (kcal === undefined) return undefined;
  const upTo = (n: unknown) => Math.min(nonNegative(n) ?? 0, 100);
  return { kcal: Math.min(kcal, MAX_KCAL_PER_100G), proteinG: upTo(value.proteinG), carbsG: upTo(value.carbsG), fatG: upTo(value.fatG) };
}

/** A food needs a name and kcal per 100 g; every other field has a cautious default. */
function parseFood(value: unknown, refs: ReadonlySet<string>): ReadFood | undefined {
  if (!isRecord(value)) return undefined;
  const name = text(value.name);
  const per100g = parsePer100g(value.per100g);
  if (!name || !per100g) return undefined;
  const count = positive(value.count);
  const duplicateOf = text(value.duplicateOf);
  return {
    name,
    gramsSeen: weightOrNull(value.gramsSeen),
    packGrams: weightOrNull(value.packGrams),
    gramsFrom: oneOf(value.gramsFrom, GRAMS_FROM, 'eye'),
    count: count !== undefined && Math.round(count) >= 1 ? Math.round(count) : null,
    per100g,
    per100From: value.per100From === 'label' ? 'label' : 'estimate',
    group: oneOf(value.group, GROUPS, 'other'),
    duplicateOf: duplicateOf !== undefined && refs.has(duplicateOf) ? duplicateOf : null,
    confidence: oneOf(value.confidence, CONFIDENCES, 'low'),
  };
}

/** Unreadable foods are dropped one by one; an empty list is a real answer (no food in the photo). */
function parseIngredientRead(body: unknown, request: IngredientPhotoRequest): IngredientRead {
  const answer = answerOfKind(body, 'ingredient');
  if (!Array.isArray(answer.foods)) throw badResponse('The estimate response has no foods.');
  const refs = new Set(request.already.map((row) => row.ref));
  const foods = answer.foods.flatMap((raw) => parseFood(raw, refs) ?? []);
  if (answer.foods.length > 0 && foods.length === 0) throw badResponse('None of the foods could be read.');
  return { foods };
}

/**
 * Cooked food needs a likely weight and a serving weight; without them there's nothing to split.
 * A photo of anything else carries zeros.
 */
function parsePotRead(body: unknown): PotRead {
  const answer = answerOfKind(body, 'pot');
  if (typeof answer.isCookedFood !== 'boolean') throw badResponse("The estimate response doesn't say whether this is cooked food.");
  const read = {
    dishName: text(answer.dishName) ?? '',
    basis: text(answer.basis) ?? '',
    confidence: oneOf(answer.confidence, CONFIDENCES, 'low'),
  };
  if (!answer.isCookedFood) {
    return { ...read, isCookedFood: false, cookedGrams: { low: 0, likely: 0, high: 0 }, servingGrams: 0, notInList: [] };
  }
  const weights = isRecord(answer.cookedGrams) ? answer.cookedGrams : {};
  const likely = weightOrNull(weights.likely);
  const servingGrams = weightOrNull(answer.servingGrams);
  if (likely === null || servingGrams === null) throw badResponse('The estimate response has no cooked or serving weight.');
  return {
    ...read,
    isCookedFood: true,
    cookedGrams: {
      low: Math.min(weightOrNull(weights.low) ?? likely, likely),
      likely,
      high: Math.max(weightOrNull(weights.high) ?? likely, likely),
    },
    servingGrams,
    notInList: Array.isArray(answer.notInList) ? answer.notInList.flatMap((food) => text(food) ?? []) : [],
  };
}

// ---------------------------------------------------------------------------
// The reader
// ---------------------------------------------------------------------------

/**
 * A CookReader backed by the endpoint. Each read waits up to 45 s, fails with
 * EstimateUnavailableError (see callEstimateEndpoint, plus 'outdatedServer'), and rejects with the
 * abort reason when cancelled. The endpoint and session are looked up at each call.
 */
export function createCookReader(config: AiClientConfig = {}): CookReader {
  const read = <T>(
    options: EstimateOptions | undefined,
    payload: () => Record<string, unknown>,
    photo: Blob,
    photoName: string,
    parse: (json: unknown) => T,
  ): Promise<T> =>
    callEstimateEndpoint(
      { ...config, ...(options?.signal ? { signal: options.signal } : {}) },
      { timeoutMs: ESTIMATE_PHOTO_TIMEOUT_MS, request: () => multipart(payload(), photo, photoName), read: parse },
    );

  return {
    readIngredients: (request, options) =>
      read(options, () => ingredientPayload(request), request.photo, 'ingredient-photo', (json) => parseIngredientRead(json, request)),
    readPot: (request, options) => read(options, () => potPayload(request), request.photo, 'pot-photo', parsePotRead),
  };
}

/** The app's reader. */
export const cookReader: CookReader = createCookReader();
