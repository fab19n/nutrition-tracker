/**
 * The link between a meal and the pots its servings came out of (design/cook-a-meal-spec.md §6.3).
 *
 * Each item carries its own link (`MealItem.fromPot`): the servings it actually took, which can
 * be less than its quantity. Meals saved before that carry one link on the meal itself
 * (`MealLog.fromPot`). Nothing writes it any more, and it's only read here, so the rest of the
 * app deals with item links alone.
 *
 * The database helpers expect to run inside a transaction that includes `db.pots`.
 */
import type { KiraMakanDb } from '@/db/db';
import { getPot, takePotServings } from '@/db/repo/pots';
import { compareDays } from '@/domain/day';
import type { Id, LogicalDay, MealItem, MealLog, PotLink } from '@/domain/types';

// ---------------------------------------------------------------------------
// Reading links
// ---------------------------------------------------------------------------

/** Rows come from sync and backups too: a broken link must never reach a pot's count. */
function isPotLink(value: unknown): value is PotLink {
  if (typeof value !== 'object' || value === null) return false;
  const { potId, servings } = value as Partial<PotLink>;
  return typeof potId === 'string' && potId !== '' && typeof servings === 'number' && Number.isFinite(servings) && servings > 0;
}

/**
 * A copy of the item with no pot link, for wherever an item is copied into something else: a
 * copy took nothing out of a pot, so deleting it must not put anything back.
 */
export function withoutPotLink(item: MealItem): MealItem {
  const { fromPot: _fromPot, ...rest } = item;
  return rest;
}

/**
 * The item an old meal-level link belongs to. Such a meal was one pot serving, so it's the only
 * item. An edit made by an older version may have added others: the pot's item is the one still
 * named like the meal, else the first.
 */
function legacyItemIndex(meal: Pick<MealLog, 'name' | 'items'>): number {
  return Math.max(
    0,
    meal.items.findIndex((item) => item.name === meal.name),
  );
}

/**
 * The meal with every pot link on its item and none on the meal. An old meal-level link moves to
 * its pot item; where items already have links, those are the truth and the old one is dropped.
 * Returns the meal itself when it has no meal-level link.
 */
export function withItemLinks(meal: MealLog): MealLog {
  if (meal.fromPot === undefined) return meal;
  const { fromPot: legacy, ...rest } = meal;
  if (!isPotLink(legacy) || meal.items.some((item) => isPotLink(item.fromPot))) return rest;
  const target = legacyItemIndex(meal);
  return {
    ...rest,
    items: meal.items.map((item, i) => (i === target ? { ...item, fromPot: { potId: legacy.potId, servings: legacy.servings } } : item)),
  };
}

export interface ItemPotLink extends PotLink {
  itemId: Id;
}

/** Every pot link of a meal, in item order, whichever way the meal stores it. */
export function potLinksOf(meal: MealLog): ItemPotLink[] {
  return withItemLinks(meal).items.flatMap((item) =>
    isPotLink(item.fromPot) ? [{ itemId: item.id, potId: item.fromPot.potId, servings: item.fromPot.servings }] : [],
  );
}

// ---------------------------------------------------------------------------
// Moving servings
// ---------------------------------------------------------------------------

/** Halves add up exactly; other amounts mustn't leave 0.0000001 of a serving behind. */
function tidy(servings: number): number {
  return Math.round(servings * 1e6) / 1e6;
}

/**
 * Takes up to `servings` out of a pot that's still in the fridge on `day` (cooked, not cleared,
 * not finished). Returns how many it took: 0 when the pot is gone, cleared or empty.
 */
export async function takeFromPot(db: KiraMakanDb, potId: Id, servings: number, day: LogicalDay): Promise<number> {
  const before = await getPot(db, potId);
  if (!before || before.servingsLeft <= 0 || servings <= 0) return 0;
  if (compareDays(before.cookedOn, day) > 0 || compareDays(before.expiresOn, day) < 0) return 0;
  const after = await takePotServings(db, potId, servings);
  return after ? tidy(before.servingsLeft - after.servingsLeft) : 0;
}

/**
 * Puts servings back in a pot (never above the pot's total), cleared or not. Returns how many
 * went back: 0 when the pot was deleted or is already full.
 */
export async function returnToPot(db: KiraMakanDb, potId: Id, servings: number): Promise<number> {
  const before = await getPot(db, potId);
  if (!before || servings <= 0) return 0;
  const after = await takePotServings(db, potId, -servings);
  return after ? tidy(after.servingsLeft - before.servingsLeft) : 0;
}

/**
 * Puts all of a meal's pot servings back. Returns what each pot really got, which is what an
 * undo has to take out again.
 */
export async function returnMealToPots(db: KiraMakanDb, meal: MealLog): Promise<PotLink[]> {
  const returned: PotLink[] = [];
  for (const { potId, servings } of potLinksOf(meal)) {
    const back = await returnToPot(db, potId, servings);
    if (back > 0) returned.push({ potId, servings: back });
  }
  return returned;
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

/** One change an edit made to a pot: positive put servings back, negative took them. */
export interface PotChange {
  potId: Id;
  delta: number;
}

export interface ReconciledItems {
  /** The edited items, carrying the links they really have now. */
  items: MealItem[];
  /** What happened to the pots, in order (revertPotChanges takes it back). */
  changes: PotChange[];
}

/**
 * Settles the pots for an edit of a meal. Items are matched by id against the stored meal, and
 * the stored link is the only one believed: whatever link an edited item arrives with is ignored.
 *
 * - An item that's gone (removed, or swapped for another) puts its servings back.
 * - A changed quantity moves the same difference on the link, kept between 0 and the new
 *   quantity. Taking more is limited to what the pot has, and only while it's in the fridge on
 *   the meal's day (`day`). An unchanged quantity leaves the link alone.
 * - A deleted pot is left alone.
 */
export async function reconcilePotLinks(
  db: KiraMakanDb,
  stored: MealLog,
  edited: readonly MealItem[],
  day: LogicalDay,
): Promise<ReconciledItems> {
  const meal = withItemLinks(stored);
  const quantities = new Map(meal.items.map((item) => [item.id, item.quantity]));
  const unclaimed = new Map(potLinksOf(meal).map((link) => [link.itemId, link]));
  const items = edited.map(withoutPotLink);

  const kept = items.flatMap((item, index) => {
    const link = unclaimed.get(item.id);
    if (!link) return [];
    // Claimed once: a second item with the same id gets no link.
    unclaimed.delete(item.id);
    const before = quantities.get(item.id) ?? item.quantity;
    const moved = tidy(Math.min(item.quantity, Math.max(0, link.servings + item.quantity - before)));
    const wanted = item.quantity === before || !Number.isFinite(moved) ? link.servings : moved;
    return [{ index, link, wanted }];
  });

  const changes: PotChange[] = [];
  const giveBack = async (potId: Id, servings: number): Promise<void> => {
    const back = await returnToPot(db, potId, servings);
    if (back > 0) changes.push({ potId, delta: back });
  };

  // Everything going back goes first, so one line of the meal can hand servings to another.
  for (const link of unclaimed.values()) await giveBack(link.potId, link.servings);
  for (const { link, wanted } of kept) {
    if (wanted < link.servings) await giveBack(link.potId, tidy(link.servings - wanted));
  }
  for (const { index, link, wanted } of kept) {
    let servings = wanted;
    if (wanted > link.servings) {
      const taken = await takeFromPot(db, link.potId, tidy(wanted - link.servings), day);
      if (taken > 0) changes.push({ potId: link.potId, delta: -taken });
      servings = tidy(link.servings + taken);
    }
    const item = items[index];
    if (item && servings > 0) items[index] = { ...item, fromPot: { potId: link.potId, servings } };
  }
  return { items, changes };
}

/** Undoes an edit's pot changes, newest first, so each pot goes back through the counts it had. */
export async function revertPotChanges(db: KiraMakanDb, changes: readonly PotChange[]): Promise<void> {
  for (const { potId, delta } of [...changes].reverse()) await takePotServings(db, potId, delta);
}
