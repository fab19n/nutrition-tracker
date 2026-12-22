/**
 * Reading a photo of a menu: the contract between the menu screen and ./menuClient.ts. The endpoint
 * declares the same shapes in supabase/functions/estimate/menu.ts; menuClient.test.ts holds the two
 * together.
 */
import type { MealItem } from '@/domain/types';
import type { EstimateOptions } from './types';

export type MenuDishKind = 'main' | 'side' | 'drink';

export interface MenuDish {
  kind: MenuDishKind;
  /** The printed price (of the whole plate when it's for sharing), or null. */
  priceRm: number | null;
  /** Served for the table: the item is one person's share. */
  shared: boolean;
  /** 'menu' when the menu itself prints the calories. */
  kcalFrom: 'menu' | 'estimate';
  /** Pieces or sticks one order gives, as printed, for a dish counted that way; else null. The item has it already. */
  count: number | null;
  /** One person's portion, ready for Review. Its name is the dish's. */
  item: MealItem;
}

export interface MenuRead {
  /** False when the photo shows something else; there are no dishes then. */
  isMenu: boolean;
  dishes: MenuDish[];
  /** The photo has more dishes than are listed. */
  more: boolean;
}

export interface MenuReader {
  /** Sends only the photo. Rejects with EstimateUnavailableError, or the abort reason when cancelled. */
  readMenu: (photo: Blob, options?: EstimateOptions) => Promise<MenuRead>;
}
