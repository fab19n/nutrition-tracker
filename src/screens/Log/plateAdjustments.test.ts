import { recurringItems } from '@/domain/insights/summaries';
import { itemFromCatalogue, setSharedBy } from '@/domain/meal';
import type { MealLog } from '@/domain/types';
import { byId, trayDishes } from '@/data/catalogue';
import { emptySelection, keepAdjustments, plateItems, selectionFromItems } from './plate';

describe('keepAdjustments', () => {
  const [chicken, fish] = trayDishes().map((dish) => dish.id) as [string, string];
  const plate = plateItems({ ...emptySelection(), counts: { [chicken]: 1, [fish]: 1 } }, [chicken, fish]);
  const reviewed = plate.map((item) =>
    item.catalogueId === chicken ? { ...item, quantity: 0.5 } : item.catalogueId === fish ? setSharedBy(item, 2) : { ...item, quantity: 2 },
  );
  const dish = (items: typeof plate, id: string) => items.find((i) => i.catalogueId === id);

  it('keeps the amounts and splits set on Review', () => {
    const rebuilt = keepAdjustments(plateItems(selectionFromItems(reviewed), [chicken, fish]), reviewed);
    expect(dish(rebuilt, chicken)?.quantity).toBe(0.5);
    expect(dish(rebuilt, fish)?.sharedBy).toBe(2);
    expect([rebuilt[0]?.quantity, rebuilt.at(-1)?.quantity]).toEqual([2, 2]);
  });

  it('follows the tile once its count changes', () => {
    const counts = { ...selectionFromItems(reviewed).counts, [chicken]: 2 as const };
    const rebuilt = keepAdjustments(plateItems({ ...selectionFromItems(reviewed), counts }, [chicken, fish]), reviewed);
    expect(dish(rebuilt, chicken)?.quantity).toBe(2);
  });
});

it('counts one glass of a drink for 2 people, not two', () => {
  const tea = byId('teh-tarik');
  if (!tea) throw new Error('teh-tarik is missing');
  const meal = { id: 'm', finished: 'all', items: [setSharedBy(itemFromCatalogue(tea, { quantity: 2 }), 2)] } as unknown as MealLog;
  const [row] = recurringItems([meal, meal, meal], 7);
  expect(row?.count).toBe(3);
  expect(row?.avgKcal).toBe(Math.round((tea.variants[tea.defaultVariant]?.macros.kcal ?? 0)));
});
