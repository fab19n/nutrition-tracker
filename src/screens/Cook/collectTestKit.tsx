/**
 * Test only, for the cooking screen and its collecting step: a router, cooks to start from, a
 * stand-in for the app's queue state, the real photo queue over a fake AI, and a fake camera.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { vi } from 'vitest';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { createCook } from '@/cook/actions';
import { weighedMacros, weightText } from '@/cook/ingredients';
import { createCookQueue, type CookQueue, type CookQueueState } from '@/cook/queue';
import type { CookDraft, CookIngredient, CookPhoto } from '@/cook/types';
import { db } from '@/db/db';
import type { Id } from '@/domain/types';
import type { CookReader, IngredientRead, ReadFood } from '@/estimate/cookTypes';
import CookScreen from './CookScreen';

export const SLOW = { timeout: 4000 };

/**
 * fake-indexeddb under jsdom hands a stored Blob back as a plain object, which the real
 * createObjectURL refuses (a phone gives a Blob back). Call it in beforeEach.
 */
export function fakeObjectUrls(): void {
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:photo');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
}

/** What useCookQueueState gives while appQueue is mocked. */
export function createQueueStateMock() {
  let state: CookQueueState = {};
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: CookQueueState) {
      state = next;
      act(() => {
        for (const listener of [...listeners]) listener();
      });
    },
    reset() {
      state = {};
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function Probe({ name }: { name: string }) {
  const location = useLocation();
  return (
    <div>
      <p>
        {name} at {location.pathname}
        {location.search}
      </p>
      <p data-testid="probe-state">{JSON.stringify(location.state)}</p>
    </div>
  );
}

/** The cooking screen on its real path, starting at `entries` (the last one shown). */
export function renderCook(entries: string[], options: { strict?: boolean } = {}) {
  const router = createMemoryRouter(
    [
      { path: '/', element: <Probe name="Today" /> },
      { path: '/cook/:cookId', element: <CookScreen /> },
      { path: '/log/pots', element: <Probe name="Plate" /> },
      { path: '/more/pots', element: <Probe name="Pots" /> },
      { path: '/more/pots/:id', element: <Probe name="Pot" /> },
      { path: '/more/settings', element: <Probe name="Settings" /> },
    ],
    { initialEntries: entries, initialIndex: entries.length - 1 },
  );
  const app = <RouterProvider router={router} />;
  const view = render(options.strict ? <StrictMode>{app}</StrictMode> : app);
  return { router, ...view };
}

export const pathOf = (router: ReturnType<typeof renderCook>['router']): string =>
  `${router.state.location.pathname}${router.state.location.search}`;

export function weighed(name: string, grams: number | undefined, kcalPer100: number, patch: Partial<CookIngredient> = {}): CookIngredient {
  const per100g = { kcal: kcalPer100, proteinG: kcalPer100 / 10, carbsG: kcalPer100 / 20, fatG: kcalPer100 / 25 };
  return {
    id: crypto.randomUUID(),
    name,
    amount: grams === undefined ? '' : weightText(grams),
    macros: weighedMacros(per100g, grams),
    source: 'aiGuess',
    per100g,
    group: 'meat',
    ...(grams === undefined ? {} : { grams, gramsFrom: 'scale' as const }),
    ...patch,
  };
}

/** A row without a weight, as recipes saved before Cook a meal have. */
export function textRow(name: string, amount: string, kcal: number): CookIngredient {
  return { id: crypto.randomUUID(), name, amount, macros: { kcal, proteinG: 10, carbsG: 10, fatG: 5 }, source: 'catalogue' };
}

/** A new cook with a name (unless it's '') and rows. */
export async function seedCook(name: string, ingredients: CookIngredient[] = [], patch: Partial<CookDraft> = {}): Promise<CookDraft> {
  const made = await createCook();
  const cook: CookDraft = { ...made, ...(name ? { name, nameFrom: 'user' as const } : {}), ingredients, ...patch };
  // A blank cook is picked up again by the next createCook, so each seed must have something.
  await db.cooks.put(cook);
  return cook;
}

/** A photo written straight in, in whatever state the test wants. */
export async function seedPhoto(cookId: Id, patch: Partial<CookPhoto> = {}): Promise<Id> {
  const id = patch.id ?? crypto.randomUUID();
  const blob = new Blob(['photo'], { type: 'image/jpeg' });
  await db.cookPhotos.add({
    cookId,
    kind: 'ingredient',
    blob,
    thumb: blob,
    status: 'waiting',
    createdAt: new Date().toISOString(),
    ...patch,
    id,
  });
  return id;
}

export const storedCook = async (id: Id): Promise<CookDraft> => {
  const cook = await db.cooks.get(id);
  if (!cook) throw new Error('No cook');
  return cook;
};

export const storedRows = async (id: Id): Promise<CookIngredient[]> => (await storedCook(id)).ingredients;

/** The ingredient or photo row (a list item) with this name. */
export const findRow = (name: string | RegExp) => screen.findByRole('listitem', { name }, SLOW);

/** The camera handing back a shot. */
export function takeShot(): File {
  const file = new File(['shot'], 'ayam.jpg', { type: 'image/jpeg' });
  fireEvent.change(screen.getByLabelText('Ingredient photo'), { target: { files: [file] } });
  return file;
}

export function food(name: string, patch: Partial<ReadFood> = {}): ReadFood {
  return {
    name,
    gramsSeen: 500,
    packGrams: null,
    gramsFrom: 'scale',
    count: null,
    per100g: { kcal: 200, proteinG: 18, carbsG: 0, fatG: 14 },
    per100From: 'estimate',
    group: 'meat',
    duplicateOf: null,
    confidence: 'high',
    ...patch,
  };
}

export interface AiCall {
  answer: (value: IngredientRead) => void;
  fail: (error: unknown) => void;
}

/** The real photo queue, reading through a reader that waits for the test to answer. */
export function startFakeAi(): { calls: AiCall[]; queue: CookQueue } {
  const calls: AiCall[] = [];
  const reader: CookReader = {
    readIngredients: (_request, options) =>
      new Promise((resolve, reject) => {
        calls.push({ answer: resolve, fail: reject });
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
    readPot: () => Promise.reject(new Error('No pot photos here')),
  };
  const queue = createCookQueue({ db, reader, locks: null, win: undefined, doc: undefined, shrink: async (blob) => blob });
  queue.start();
  return { calls, queue };
}
