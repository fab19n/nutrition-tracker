import { useEffect, useRef, useState } from 'react';
import { db } from '@/db/db';
import { loadEstimateContext } from '@/db/logging';
import { getProfile } from '@/db/repo';
import { normaliseName } from '@/data/catalogue';
import type { LogicalDay, PersonalItem } from '@/domain/types';
import { EstimateUnavailableError } from '@/estimate/errors';
import { estimateLocally } from '@/estimate/localEstimator';
import { menuReader } from '@/estimate/menuClient';
import type { MenuDish, MenuRead } from '@/estimate/menuTypes';
import type { AiSkipReason } from '@/estimate/types';
import { FAIL_NOTE, SIGN_IN_HINT } from '@/screens/Log/estimateNotes';
import { compressMenu } from '@/screens/Log/photo';
import { useUiStore } from '@/state/ui';

export type MenuState =
  | { status: 'idle' }
  | { status: 'reading' }
  /** A photo was read on this visit. */
  | { status: 'done' }
  /** `retry`: the same photo may work on another try. */
  | { status: 'failed'; note: string; retry: boolean };

const NOT_A_MENU = "Couldn't find any dishes in this photo. Try one page, straight on and in good light.";

const NOTES: Partial<Record<AiSkipReason, string>> = {
  ...FAIL_NOTE,
  offline: "You're offline. A menu can be read once you're back online.",
  notSignedIn: SIGN_IN_HINT,
  forbidden: "This account can't use AI estimates.",
  notConfigured: "AI estimates aren't set up in this app.",
  timeout: 'Reading the menu took too long. One page or section at a time is quicker.',
};
/** Nothing changes for these by asking again from this screen. */
const FINAL: readonly AiSkipReason[] = ['forbidden', 'notConfigured'];

function failure(error: unknown): MenuState {
  const reason = error instanceof EstimateUnavailableError ? error.reason : undefined;
  return { status: 'failed', note: (reason && NOTES[reason]) ?? "Couldn't read this menu.", retry: !(reason && FINAL.includes(reason)) };
}

/**
 * A dish you've already corrected keeps your numbers, as it does when typed: only when the printed
 * name is exactly the one you corrected, and for as many pieces as the menu says. Calories the menu prints for it, and a share of a plate
 * for the table, say more about this one.
 */
export function withYourCorrections(dish: MenuDish, personal: PersonalItem[], newId: () => string): MenuDish {
  if (dish.kcalFrom === 'menu' || dish.shared) return dish;
  const local = estimateLocally({ text: dish.count === null ? dish.item.name : `${dish.count} ${dish.item.name}` }, { personal }, newId);
  const [yours] = local.items;
  if (!yours || local.items.length > 1 || local.unmatched.length > 0) return dish;
  if (yours.source !== 'yourCorrection' || normaliseName(yours.name) !== normaliseName(dish.item.name)) return dish;
  return { ...dish, item: yours };
}

/** Reads a menu photo and keeps the answer for the day in the UI store. The photo itself is never stored. */
export function useMenuReader(day: LogicalDay | undefined) {
  const setMenu = useUiStore((s) => s.setMenu);
  const [state, setState] = useState<MenuState>({ status: 'idle' });
  const running = useRef<AbortController | null>(null);
  const photo = useRef<Blob | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  const read = async (file: Blob) => {
    if (!day) return;
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    const settle = (next: MenuState, menu?: MenuRead) => {
      if (controller.signal.aborted) return;
      if (menu) setMenu({ day, read: menu });
      setState(next);
    };
    photo.current = file;
    // A menu already on screen stays until there's a new one: it was paid for.
    setState({ status: 'reading' });
    try {
      const profile = await getProfile(db);
      if (profile?.aiEstimates === 'off') {
        settle({ status: 'failed', note: 'AI estimates are off in Settings, and a menu needs them.', retry: true });
        return;
      }
      const small = await compressMenu(file);
      if (controller.signal.aborted) return;
      const menu = await menuReader.readMenu(small, { signal: controller.signal });
      if (!menu.isMenu || menu.dishes.length === 0) {
        settle({ status: 'failed', note: NOT_A_MENU, retry: false });
        return;
      }
      const { personal } = await loadEstimateContext(db);
      const newId = () => globalThis.crypto.randomUUID();
      settle({ status: 'done' }, { ...menu, dishes: menu.dishes.map((dish) => withYourCorrections(dish, personal, newId)) });
    } catch (error) {
      settle(failure(error));
    }
  };

  return {
    state,
    read: (file: Blob) => void read(file),
    retry: () => {
      if (photo.current) void read(photo.current);
    },
    cancel: () => {
      running.current?.abort();
      setState({ status: 'idle' });
    },
  };
}
