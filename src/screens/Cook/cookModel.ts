/**
 * Wording and small rules for the cooking screen's collecting step (design/cook-a-meal-spec.md
 * §3.2, §3.3, §5). Pure, so they're tested on their own. The rules about a cook itself are the
 * engine's (src/cook).
 */
import { PACK_CHOICES, asksHowMuch, needsAmount, packChoiceGrams, weightText, type PackChoice } from '@/cook/ingredients';
import type { CookQueueBlock } from '@/cook/queue';
import type { CookBlocker } from '@/cook/state';
import type { CookIngredient, CookPhoto, CookPhotoError } from '@/cook/types';
import { fmtApprox, fmtInt, fmtRelativeDay, fmtTime, roundTo10 } from '@/domain/format';
import type { GramsFrom, Id, LogicalDay } from '@/domain/types';

export const TYPE_PLACEHOLDER = '500 g ayam, 1 tin santan, 2 sudu minyak…';

/** On a typed row the offline reader had no figure for: it mustn't pass for an estimate of the food. */
export const ROUGH_GUESS_NOTE = 'Not in the catalogue. A rough guess: check the kcal or photograph the packet.';

/** "1 photo", "2 photos". */
export function countText(n: number, word: string): string {
  return `${fmtInt(n)} ${word}${n === 1 ? '' : 's'}`;
}

export function ingredientCountText(n: number): string {
  return n === 0 ? 'No ingredients yet' : countText(n, 'ingredient');
}

/** "started yesterday", "started Wed", "started Wed 7 Oct"; nothing for a dish started today. */
export function startedText(startedOn: LogicalDay, today: LogicalDay): string | undefined {
  if (startedOn === today) return undefined;
  const day = fmtRelativeDay(startedOn, today);
  return `started ${day === 'Yesterday' || day === 'Tomorrow' ? day.toLowerCase() : day}`;
}

/** "~350 kcal"; a row still waiting for its weight says it counts as nothing. */
export function rowKcalText(row: CookIngredient): string {
  return needsAmount(row) ? '0 kcal for now' : `${fmtApprox(roundTo10(row.macros.kcal))} kcal`;
}

const WEIGHT_SOURCE: Readonly<Record<GramsFrom, string>> = {
  label: 'from the label',
  scale: 'from the scale',
  count: 'counted',
  eye: 'judged by eye',
  typed: 'your figure',
};

/** A weight nobody measured or wrote down reads as an estimate. */
export function isEstimatedWeight(row: Pick<CookIngredient, 'gramsFrom'>): boolean {
  return row.gramsFrom !== 'label' && row.gramsFrom !== 'scale' && row.gramsFrom !== 'typed';
}

/** "about 900 g". */
export function aboutWeight(grams: number): string {
  return `about ${weightText(grams)}`;
}

/** "about 900 g · judged by eye", "4 pieces · about 600 g · counted", "1 tin", "No weight yet". */
export function weightLine(row: CookIngredient): string {
  if (needsAmount(row)) return row.count ? `${countText(row.count, 'piece')} · no weight yet` : 'No weight yet';
  if (row.grams === undefined) return row.amount || 'No amount yet';
  const weight = isEstimatedWeight(row) ? aboutWeight(row.grams) : weightText(row.grams);
  const parts = [weight];
  if (row.count) parts.unshift(countText(row.count, 'piece'));
  if (row.gramsFrom) parts.push(WEIGHT_SOURCE[row.gramsFrom]);
  return parts.join(' · ');
}

/** Raw rice, which can be measured by the cup (spec §3.3). */
export function isRawRice(row: Pick<CookIngredient, 'group' | 'name'>): boolean {
  return row.group === 'rawGrain' && /\b(rice|beras|pulut|basmati|basmathi)\b/i.test(row.name);
}

export const PACK_LABEL: Readonly<Record<PackChoice, string>> = { all: 'All', half: '½', quarter: '¼' };
const PACK_SPOKEN: Readonly<Record<PackChoice, string>> = { all: 'All of it', half: 'Half', quarter: 'A quarter' };

/** The pack chips of a row that has a pack, with what each one means. */
export function packOptions(row: CookIngredient): { choice: PackChoice; label: string; spoken: string; grams: number }[] {
  if (!asksHowMuch(row)) return [];
  return PACK_CHOICES.flatMap((choice) => {
    const grams = packChoiceGrams(row, choice);
    if (grams === undefined || grams < 0.1) return [];
    return [{ choice, label: PACK_LABEL[choice], spoken: `${PACK_SPOKEN[choice]}, ${aboutWeight(grams)}`, grams }];
  });
}

/** "900", "900 g", "1,200", "1.5 kg", "7,5" → grams; undefined for anything else. */
export function parseNumberInput(text: string): number | undefined {
  let cleaned = text.trim().toLowerCase().replace(/\s+/g, '').replace(/^~/, '');
  let factor = 1;
  if (cleaned.endsWith('kg')) {
    factor = 1000;
    cleaned = cleaned.slice(0, -2);
  } else if (cleaned.endsWith('g') || cleaned.endsWith('%')) {
    cleaned = cleaned.slice(0, -1);
  }
  // "1,200" is twelve hundred; "7,5" is seven and a half.
  cleaned = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(cleaned) ? cleaned.replace(/,/g, '') : cleaned.replace(',', '.');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return undefined;
  const n = Number(cleaned) * factor;
  return Number.isFinite(n) ? n : undefined;
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** What went wrong with a photo, in plain words. */
export const PHOTO_ERROR_TEXT: Readonly<Record<CookPhotoError, string>> = {
  notConfigured: "AI estimates aren't set up in this app.",
  offline: 'You were offline.',
  notSignedIn: 'You need to be signed in to read photos.',
  forbidden: "This account can't use AI estimates.",
  timeout: 'Reading it took too long.',
  network: "Couldn't reach the estimator.",
  http: 'The estimator had a problem.',
  badResponse: "The estimator's answer couldn't be read.",
  rateLimited: "You've reached the hourly limit for AI estimates. Try again a little later.",
  outdatedServer: 'The estimator needs updating before it can read this.',
  noFood: 'No food found in this photo.',
  notCookedFood: "This doesn't look like cooked food.",
  notSaved: "The answer couldn't be saved on this phone. Free up some space, then try again.",
};

export interface QueueNotice {
  /** The lead, in bold. */
  lead: string;
  text: string;
  /** 'settings' opens Settings (sign in, or switch AI on); 'retry' asks again now. */
  action?: 'settings' | 'retry';
}

/** Why photos aren't being read, for the one banner. `retryAt` is epoch ms on the real clock. */
export function queueNotice(blocked: CookQueueBlock, retryAt: number | undefined, timeZone: string | undefined): QueueNotice {
  const at = retryAt === undefined ? undefined : fmtTime(new Date(retryAt), timeZone);
  switch (blocked) {
    case 'offline':
      return { lead: "You're offline.", text: "Photos are kept and read when you're back online." };
    case 'notSignedIn':
      return { lead: 'Sign in to read photos.', text: 'Sign in under Settings. Your photos are kept.', action: 'settings' };
    case 'aiOff':
      return { lead: 'AI estimates are off.', text: 'Turn them on in Settings to read photos, or type your ingredients.', action: 'settings' };
    case 'notConfigured':
      return { lead: "AI estimates aren't set up.", text: 'Type your ingredients instead.' };
    case 'rateLimited':
      return {
        lead: 'Hourly photo limit reached.',
        text: at ? `Reading starts again by itself at about ${at}.` : 'Reading starts again by itself a little later.',
      };
    case 'unreachable':
      return {
        lead: "Can't reach the estimator.",
        text: at ? `It tries again by itself at about ${at}.` : 'It tries again by itself soon.',
        action: 'retry',
      };
    case 'forbidden':
      return { lead: "This account can't use AI estimates.", text: 'Type your ingredients instead.' };
    case 'outdatedServer':
      return { lead: 'The estimator needs updating before it can read photos.', text: 'Type your ingredients instead.' };
  }
}

/** "Photo 2": ingredient photos are numbered oldest first, so rows can be told apart. */
export function photoNumbers(photos: readonly CookPhoto[]): Map<Id, number> {
  const numbers = new Map<Id, number>();
  for (const photo of photos) if (photo.kind === 'ingredient') numbers.set(photo.id, numbers.size + 1);
  return numbers;
}

// ---------------------------------------------------------------------------
// "Done cooking"
// ---------------------------------------------------------------------------

export interface BlockerLine {
  key: string;
  text: string;
  /** The element on the screen it's about. */
  target?: string;
}

export const rowElementId = (rowId: Id): string => `cook-row-${rowId}`;
export const photoElementId = (photoId: Id): string => `cook-photo-${photoId}`;

/** What is left before the dish can be finished, one line each. `aiBlocked`: nothing can be read right now. */
export function blockerLines(
  blockers: readonly CookBlocker[],
  rows: readonly CookIngredient[],
  aiBlocked: boolean,
): BlockerLine[] {
  const lines: BlockerLine[] = [];
  const pending = blockers.flatMap((b) => (b.kind === 'photoPending' ? [b.photoId] : []));
  const failed = blockers.flatMap((b) => (b.kind === 'photoFailed' ? [b.photoId] : []));
  if (pending.length > 0) {
    const one = pending.length === 1;
    const what = `${countText(pending.length, 'photo')} ${one ? "isn't" : "aren't"} read yet.`;
    const next = aiBlocked
      ? `Type ${one ? 'it' : 'them'} instead, or remove ${one ? 'it' : 'them'}.`
      : `Wait for ${one ? 'it' : 'them'}, or remove ${one ? 'it' : 'them'}.`;
    lines.push({ key: 'pending', text: `${what} ${next}`, target: photoElementId(pending[0] as Id) });
  }
  if (failed.length > 0) {
    lines.push({
      key: 'failed',
      text: `${countText(failed.length, 'photo')} couldn't be read. Try again, type it instead or remove it.`,
      target: photoElementId(failed[0] as Id),
    });
  }
  for (const blocker of blockers) {
    if (blocker.kind !== 'needsAmount') continue;
    const name = rows.find((row) => row.id === blocker.rowId)?.name ?? 'an ingredient';
    lines.push({ key: blocker.rowId, text: `Say how much ${name} went in.`, target: rowElementId(blocker.rowId) });
  }
  // With photos still to settle, their own lines already say what to do.
  if (pending.length === 0 && failed.length === 0 && blockers.some((b) => b.kind === 'noIngredients')) {
    lines.push({ key: 'none', text: 'Add at least one ingredient. Snap a photo or type it.' });
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Split between pots
// ---------------------------------------------------------------------------

/** Shares are typed as grams, or as percent of a row that has no weight. */
export type SplitUnit = 'grams' | 'fraction';

export const PERCENT = 100;

function amountOf(unit: SplitUnit, value: number): string {
  return unit === 'grams' ? weightText(value) : `${fmtInt(value)}%`;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** What the other dishes leave for this one, as typed text. */
export function remainderText(others: readonly string[], whole: number): string {
  let rest = whole;
  for (const text of others) rest -= parseNumberInput(text) ?? 0;
  return String(Math.max(0, round1(rest)));
}

export interface SplitCheck {
  /** The live line under the fields. */
  status: string;
  /** Why it can't be split yet; absent when it can. */
  error?: string;
  /** Per field, in the engine's unit (grams, or fractions of 1). Present without an error. */
  shares?: number[];
}

/** The typed shares must add up to the whole row, and at least two dishes need one. */
export function checkSplit(unit: SplitUnit, texts: readonly string[], whole: number): SplitCheck {
  const values = texts.map((text) => (text.trim() === '' ? 0 : parseNumberInput(text)));
  if (values.some((v) => v === undefined || (v > 0 && v < 0.1))) {
    return { status: 'Use numbers only.', error: 'Use numbers only.' };
  }
  const numbers = values as number[];
  const sum = numbers.reduce((a, b) => a + b, 0);
  // The engine allows half a gram, or one percent, of rounding.
  const slack = unit === 'grams' ? 0.5 : 1;
  const total = amountOf(unit, whole);
  if (Math.abs(sum - whole) > slack + 1e-9) {
    const gap = amountOf(unit, round1(Math.abs(whole - sum)));
    const status = sum < whole ? `${gap} still to share.` : `${gap} too much.`;
    return { status, error: `The shares must add up to ${total}. ${status}` };
  }
  const status = `The shares add up to ${total}.`;
  if (numbers.filter((v) => v > 0).length < 2) return { status, error: 'Give at least two dishes a share.' };
  return { status, shares: unit === 'grams' ? numbers : numbers.map((v) => v / PERCENT) };
}
