import { byId } from '@/data/catalogue';
import type { CatalogueItem, MealItem } from '@/domain/types';

/**
 * The extras still worth offering under an item (chilli flakes on pan mee): its catalogue
 * add-ons, minus any already on the meal, so a pill disappears once tapped.
 */
export function addOnsFor(item: MealItem, items: readonly MealItem[]): CatalogueItem[] {
  const ids = item.catalogueId ? (byId(item.catalogueId)?.addOns ?? []) : [];
  if (ids.length === 0) return [];
  const onMeal = new Set(items.flatMap((i) => (i.catalogueId ? [i.catalogueId] : [])));
  return ids.flatMap((id) => {
    const food = byId(id);
    return food && !onMeal.has(id) ? [food] : [];
  });
}
