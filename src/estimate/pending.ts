/**
 * Finishing an estimate that couldn't run when the meal was logged (offline, mostly): what to ask
 * the AI for a meal's pending items, and how its answer takes their place. Pure; the queue
 * (./pendingQueue.ts) does it for saved meals and Review's "Estimate now" for the one on screen.
 */
import { setSharedBy, sharedByOf } from '@/domain/meal';
import type { Id, LogMethod, MealItem, MealSlot } from '@/domain/types';
import { GUESS_NORMAL_INDEX } from './local/guess';
import { estimateLocally } from './localEstimator';
import { PHOTO_PLACEHOLDER_NAME } from './service';
import { likeness } from './sharing';
import type { EstimateRequest } from './types';

/** The parts of a meal, or of a review draft, an estimate needs. */
export interface PendingMeal {
  items: readonly MealItem[];
  /** What was typed, or the photo's caption. */
  text?: string | undefined;
  /** Its photo, which may not be on this phone. */
  photoId?: Id | undefined;
  /** 'photo': the words are a caption, even on a copy that has no photo. */
  method?: LogMethod | undefined;
  placeId?: Id | undefined;
  slot?: MealSlot | undefined;
}

export interface PendingPictures {
  photo?: Blob | undefined;
  label?: Blob | undefined;
}

export function hasPendingItems(meal: Pick<PendingMeal, 'items'>): boolean {
  return meal.items.some((item) => item.pendingEstimate);
}

function sizeWords(item: MealItem): string | undefined {
  const label = item.variants?.[item.selectedVariant ?? -1]?.label.toLocaleLowerCase();
  return label ? `${label} portion` : undefined;
}

/** The size chip picked while waiting, in words: the AI's items have chips of their own. */
function pickedSize(item: MealItem): string | undefined {
  if (!item.edited || item.selectedVariant === item.original?.selectedVariant) return undefined;
  const size = sizeWords(item);
  return size && item.name !== PHOTO_PLACEHOLDER_NAME ? `${item.name}: ${size}` : size;
}

/** An item in words that keep its amount: "3 Kuih zzqx", "Durian crepe (big portion)". */
function inWords(item: MealItem): string {
  const size = item.selectedVariant !== undefined && item.selectedVariant !== GUESS_NORMAL_INDEX ? sizeWords(item) : undefined;
  return `${item.quantity === 1 ? '' : `${item.quantity} `}${item.name}${size ? ` (${size})` : ''}`;
}

/**
 * What to ask for the pending items, or undefined when there's nothing left to read them from. The
 * words are the ones typed only while they still say what is on the meal: a dish you took off, or
 * settled, isn't asked for again.
 */
export function pendingRequest(meal: PendingMeal, pictures: PendingPictures): EstimateRequest | undefined {
  const pending = meal.items.filter((item) => item.pendingEstimate);
  if (pending.length === 0) return undefined;
  const { photo, label } = pictures;
  const seen = photo !== undefined || label !== undefined;
  const unseen = pending.some((item) => item.name === PHOTO_PLACEHOLDER_NAME);
  // The caption alone ("extra spicy") says nothing about a plate only the photo shows.
  if (!seen && (unseen || meal.photoId || meal.method === 'photo')) return undefined;

  const text = meal.text?.trim() ?? '';
  const typed = unseen || !text ? [] : estimateLocally({ text }, { personal: [] }).items;
  const key = (item: MealItem): string => `${item.name.toLowerCase()}×${item.quantity}`;
  const asTyped = unseen || (text !== '' && typed.map(key).join('|') === pending.map(key).join('|'));

  let asked: string[];
  if (asTyped) asked = [text, ...pending.flatMap((item) => pickedSize(item) ?? [])];
  else if (!seen) asked = pending.map(inWords);
  else {
    // The photo shows the amount, and also what you took off.
    const kept = new Set(meal.items.map((item) => item.name.toLowerCase()));
    const gone = typed.filter((item) => !kept.has(item.name.toLowerCase())).map((item) => `no ${item.name}`);
    asked = [...pending.map((item) => pickedSize(item) ?? item.name), ...gone];
  }
  const words = asked.filter(Boolean).join(', ');
  if (!seen && !words) return undefined;

  const req: EstimateRequest = {};
  if (photo) req.photo = photo;
  if (label) req.label = label;
  if (words) req[seen ? 'caption' : 'text'] = words;
  if (meal.placeId) req.placeId = meal.placeId;
  if (meal.slot) req.slot = meal.slot;
  return req;
}

/** The pending item an answer is for, when its name says so. */
function askedFor(item: MealItem, pending: readonly MealItem[]): MealItem | undefined {
  const scores = pending.map((p) => likeness(p.name, new Set(p.catalogueId ? [p.catalogueId] : []), item));
  const best = Math.max(0, ...scores);
  return best > 0 ? pending[scores.indexOf(best)] : undefined;
}

/** The split chosen while waiting wins over the one read from the words again. */
function keepSharing(found: readonly MealItem[], pending: readonly MealItem[]): MealItem[] {
  const chosen = new Set(pending.map(sharedByOf));
  if (chosen.size === 1) {
    const people = sharedByOf(pending[0] ?? {});
    const anyShared = found.some((item) => sharedByOf(item) > 1);
    return found.map((item) => (people === 1 || !anyShared || sharedByOf(item) > 1 ? setSharedBy(item, people) : item));
  }
  return found.map((item) => {
    const from = askedFor(item, pending);
    return from ? setSharedBy(item, sharedByOf(from)) : item;
  });
}

/**
 * The meal's items with the AI's in place of the pending ones, where the first of those was. Items
 * you added or settled yourself stay, and the same food isn't added a second time. `asked` is the
 * meal as it was when the AI was asked: a pending item taken off since then stays off.
 */
export function withEstimated(items: readonly MealItem[], found: readonly MealItem[], asked: readonly MealItem[] = items): MealItem[] {
  const at = items.findIndex((item) => item.pendingEstimate);
  if (at < 0 || found.length === 0) return [...items];
  const settled = items.filter((item) => !item.pendingEstimate);
  const isSettled = (item: MealItem): boolean =>
    settled.some((s) => (s.catalogueId !== undefined ? s.catalogueId === item.catalogueId : s.name.toLowerCase() === item.name.toLowerCase()));
  const pending = items.filter((item) => item.pendingEstimate);
  const waited = asked.filter((item) => item.pendingEstimate);
  const isGone = (item: MealItem): boolean => {
    const from = askedFor(item, waited);
    return from !== undefined && !items.some((i) => i.id === from.id);
  };
  const fresh = keepSharing(
    found.filter((item) => !isSettled(item) && !isGone(item)),
    pending,
  );
  // All of it is on the meal already; otherwise what still waits had no answer, and keeps waiting.
  if (fresh.length === 0) return found.some(isSettled) ? settled : [...items];
  const before = items.slice(0, at).filter((item) => !item.pendingEstimate);
  return [...before, ...fresh, ...items.slice(at).filter((item) => !item.pendingEstimate)];
}

/**
 * An older copy of a saved meal (an edit that was open, an undo) brought up to date with the estimate
 * the meal got meanwhile, so saving it doesn't put the rough guess back. `opened` is the meal the
 * copy was made from, and `others` more items that aren't the answer's. Undefined when there is
 * nothing to catch up on.
 */
export function catchUp(
  items: readonly MealItem[],
  stored: readonly MealItem[],
  opened: readonly MealItem[],
  others: readonly MealItem[] = [],
): MealItem[] | undefined {
  if (!items.some((item) => item.pendingEstimate) || stored.some((item) => item.pendingEstimate)) return undefined;
  const known = new Set([...opened, ...others].map((item) => item.id));
  const found = stored.filter((item) => !known.has(item.id));
  return found.length > 0 ? withEstimated(items, found, opened) : undefined;
}
