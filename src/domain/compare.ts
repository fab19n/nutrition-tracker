/**
 * "Salmon or burger?" (S36): two to four meals side by side against what's left today. The fit
 * rule is the one meal ideas use (fitFor), so the same meal can't fit in one place and not in the
 * other. The answer only states facts: which fit, which has the most protein, which is lightest.
 */
import { normaliseName } from '@/data/catalogue';
import { fmtApprox, fmtGrams, fmtInt, roundTo10 } from '@/domain/format';
import { fitFor } from '@/domain/suggestions';

/** Each meal may need its own AI estimate, so a comparison stops here. */
export const MAX_COMPARED = 4;

/** Estimates this close are the same meal for choosing by. */
const SAME_KCAL = 50;
const SAME_KCAL_SHARE = 0.1;
const SAME_PROTEIN_G = 5;

const BETWEEN = /\s*\n\s*|\s+(?:or|atau|vs\.?|versus)\s+/gi;

const AMOUNT = '(?:\\d+|(?:one|two|three|four|satu|dua|tiga|empat)\\b)';
/** Nothing but the amount ("2 or 3 roti canai"), or one that belongs to the words before it ("with 2 or 3 pieces"). */
const OPENS_WITH_AMOUNT = new RegExp(`^(?:.*\\s(?:with|dengan|for|untuk|share|shared|kongsi)\\s+)?${AMOUNT}$`, 'i');
const STARTS_WITH_AMOUNT = new RegExp(`^${AMOUNT}`, 'i');
/** "roti canai 2 or 3": the second amount is all there is before the next meal. */
const ONLY_AMOUNT = new RegExp(`^${AMOUNT}\\s*(?:$|[,;?\\n]|(?:or|atau|vs\\.?|versus)\\s)`, 'i');
const ENDS_IN_AMOUNT = new RegExp(`\\s${AMOUNT}$`, 'i');

/** "with or without egg", "2 or 3 roti canai" and "roti canai dua atau tiga" are one meal, not two. */
function joinsOneMeal(before: string, after: string): boolean {
  if (/\b(?:with|dengan)$/i.test(before) && /^(?:without|tanpa)\b/i.test(after)) return true;
  if (OPENS_WITH_AMOUNT.test(before) && STARTS_WITH_AMOUNT.test(after)) return true;
  return ENDS_IN_AMOUNT.test(before) && ONLY_AMOUNT.test(after);
}

/** "nasi lemak with egg" or "without egg": the second is the same dish, so it gets the dish's name. */
function withDish(part: string, previous: string | undefined): string {
  const dish = /^(?:without|tanpa)\b/i.test(part) ? previous?.match(/^(.+?)\s+(?:with|dengan)\s/i)?.[1] : undefined;
  return dish ? `${dish} ${part}` : part;
}

function tidy(part: string): string {
  return part.replace(/^[\s,;]*(?:(?:or|atau|vs\.?|versus)\s+)?(?:either\s+)?/i, '').replace(/[\s,;?]+$/, '');
}

/** "Grilled salmon or beef burger?" → ["Grilled salmon", "beef burger"]. The same meal twice counts once. */
export function splitMeals(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (const match of text.matchAll(BETWEEN)) {
    const end = match.index + match[0].length;
    // A new line always starts another meal.
    if (!match[0].includes('\n') && joinsOneMeal(text.slice(start, match.index).trimEnd(), text.slice(end))) continue;
    parts.push(text.slice(start, match.index));
    start = end;
  }
  parts.push(text.slice(start));
  const seen = new Set<string>();
  const tidied = parts.map(tidy);
  return tidied.map((part, i) => withDish(part, tidied[i - 1])).filter((part) => {
    const key = normaliseName(part);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface ComparableMeal {
  name: string;
  /** Best guess, not rounded, so it fits exactly when the "After this" line says it does. */
  kcal: number;
  /** Undefined when the meal's protein isn't known. */
  proteinG?: number;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}` : (names[0] ?? '');
}

/** The lightest meal and any too close to it to call; none when that's all of them. */
function lightestOf(meals: readonly ComparableMeal[]): ComparableMeal[] {
  const low = Math.min(...meals.map((m) => m.kcal));
  const group = meals.filter((m) => m.kcal - low < Math.max(SAME_KCAL, m.kcal * SAME_KCAL_SHARE));
  return group.length < meals.length ? group : [];
}

/** The meal with the most protein and any too close to it to call; none when that's all, or some isn't known. */
function mostProteinOf(meals: readonly ComparableMeal[]): ComparableMeal[] {
  if (meals.some((m) => m.proteinG === undefined)) return [];
  const high = Math.max(...meals.map((m) => m.proteinG ?? 0));
  const group = meals.filter((m) => high - (m.proteinG ?? 0) < SAME_PROTEIN_G);
  return group.length < meals.length ? group : [];
}

/** What sets the meals apart, or undefined when they come out about the same. */
function difference(meals: readonly ComparableMeal[]): string | undefined {
  const light = lightestOf(meals);
  const protein = mostProteinOf(meals);
  const names = (group: readonly ComparableMeal[]) => joinNames(group.map((m) => m.name));
  const many = (group: readonly ComparableMeal[], one: string, more: string) => (group.length > 1 ? more : one);
  const lightWords = `${many(light, 'is', 'are')} the lightest (${fmtApprox(roundTo10(Math.min(...light.map((m) => m.kcal))))} kcal)`;
  if (protein.length === 0) return light.length > 0 ? `${names(light)} ${lightWords}` : undefined;
  const most = `${names(protein)} ${many(protein, 'has', 'have')} the most protein (~${fmtGrams(Math.max(...protein.map((m) => m.proteinG ?? 0)))})`;
  if (light.length === 0) return most;
  const same = light.length === protein.length && light.every((m) => protein.includes(m));
  return same ? `${most} and ${lightWords}` : `${most}, and ${names(light)} ${lightWords}`;
}

function aboutTheSame(meals: readonly ComparableMeal[]): string {
  return meals.every((m) => m.proteinG !== undefined) ? 'come out about the same' : 'come out about the same in calories';
}

/** The meals' difference as a sentence of its own. */
function differenceSentence(meals: readonly ComparableMeal[]): string {
  return `${difference(meals) ?? `They ${aboutTheSame(meals)}`}.`;
}

/**
 * The comparison in a sentence or two, or undefined with fewer than two meals to compare.
 * `left` is null when there's no budget today; `missing` when another meal couldn't be estimated.
 */
export function compareVerdict(meals: readonly ComparableMeal[], left: number | null, missing = false): string | undefined {
  if (meals.length < 2) return undefined;
  if (left === null) return differenceSentence(meals);
  const fitting = meals.filter((m) => fitFor(m.kcal, left) === 'fits');
  const [only] = fitting;
  if (!only) return `${meals.length === 2 ? 'Neither fits' : 'None of them fits'} in what's left today. ${differenceSentence(meals)}`;
  if (fitting.length === 1) return missing ? `${only.name} fits in what's left today.` : `Only ${only.name} fits in what's left today.`;
  if (fitting.length === meals.length) return `${meals.length === 2 ? 'Both fit' : `All ${fmtInt(meals.length)} fit`}. ${differenceSentence(meals)}`;
  // The rest is about the ones that fit: a meal that doesn't may well have more protein.
  const count = `${fmtInt(fitting.length)} of ${fmtInt(meals.length)} fit`;
  const between = difference(fitting);
  return between ? `${count}. Of those, ${between}.` : `${count}, and those ${aboutTheSame(fitting)}.`;
}
