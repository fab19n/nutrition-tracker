/** What Make my plate (/log/pots) accepts in router state. Everything is optional. */
import type { Id, Instant, MealSlot } from '@/domain/types';

export interface LogPotsNavState {
  /** A pot saved a moment ago: it starts at 1 serving even if its pot photo was taken before today. */
  savedPotId?: Id;
  /** The meal's time, slot and Home Place, when they were picked in the Log sheet. */
  eatenAt?: Instant;
  slot?: MealSlot;
  placeId?: Id;
}

/** Router state survives reloads and can hold anything: only what has the right shape is read. */
export function logPotsState(value: unknown): LogPotsNavState {
  if (typeof value !== 'object' || value === null) return {};
  const raw = value as Partial<Record<keyof LogPotsNavState, unknown>>;
  const state: LogPotsNavState = {};
  if (typeof raw.savedPotId === 'string') state.savedPotId = raw.savedPotId;
  if (typeof raw.eatenAt === 'string' && !Number.isNaN(Date.parse(raw.eatenAt))) state.eatenAt = raw.eatenAt;
  if (typeof raw.slot === 'string') state.slot = raw.slot as MealSlot;
  if (typeof raw.placeId === 'string') state.placeId = raw.placeId;
  return state;
}
