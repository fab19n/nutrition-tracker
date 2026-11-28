/**
 * Test only: cooks to start from, a fake AI behind the real photo queue, a fake camera, and a
 * host that feeds a step the live cook as the cooking screen does.
 */
import { act, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createCook } from '@/cook/actions';
import { weighedMacros, weightText } from '@/cook/ingredients';
import { useCook } from '@/cook/hooks';
import { createCookQueue } from '@/cook/queue';
import type { CookDraft, CookIngredient, CookPhoto } from '@/cook/types';
import { db } from '@/db/db';
import type { Id, IngredientGroup } from '@/domain/types';
import type { CookReader, IngredientRead, PotRead } from '@/estimate/cookTypes';
import { queueSlot } from './stepQueueMock';

export function Host({ cookId, children }: { cookId: Id; children: (cook: CookDraft, photos: CookPhoto[]) => ReactNode }) {
  const found = useCook(cookId);
  if (found.status !== 'ready') return <p>cook {found.status}</p>;
  return <>{children(found.cook, found.photos)}</>;
}

export function row(
  name: string,
  grams: number | undefined,
  kcalPer100: number,
  group: IngredientGroup,
  patch: Partial<CookIngredient> = {},
): CookIngredient {
  const per100g = { kcal: kcalPer100, proteinG: kcalPer100 / 10, carbsG: kcalPer100 / 20, fatG: kcalPer100 / 25 };
  return {
    id: crypto.randomUUID(),
    name,
    amount: grams === undefined ? '' : weightText(grams),
    macros: weighedMacros(per100g, grams),
    source: 'aiGuess',
    per100g,
    group,
    ...(grams === undefined ? {} : { grams, gramsFrom: 'scale' as const }),
    ...patch,
  };
}

/** 1,000 g chicken (2,000 kcal) and 200 g santan (400 kcal): cooked, 750–1,050 g with no water. */
export const curryRows = (): CookIngredient[] => [row('Ayam', 1000, 200, 'meat'), row('Santan', 200, 200, 'liquid')];

export async function seedCook(patch: Partial<CookDraft> = {}): Promise<Id> {
  const cook = await createCook();
  await db.cooks.put({ ...cook, name: 'Chicken curry', nameFrom: 'user', ingredients: curryRows(), water: 'none', ...patch });
  return cook.id;
}

export const storedCook = async (id: Id): Promise<CookDraft> => {
  const cook = await db.cooks.get(id);
  if (!cook) throw new Error('No cook');
  return cook;
};

/** A photo row written straight in, in whatever state the test wants. */
export async function seedPhoto(cookId: Id, patch: Partial<CookPhoto> = {}): Promise<Id> {
  const id = crypto.randomUUID();
  const blob = new Blob(['photo'], { type: 'image/jpeg' });
  await db.cookPhotos.add({
    id,
    cookId,
    kind: 'pot',
    blob,
    thumb: blob,
    status: 'waiting',
    createdAt: new Date().toISOString(),
    ...patch,
  });
  return id;
}

export function potRead(patch: Partial<PotRead> = {}): PotRead {
  return {
    isCookedFood: true,
    dishName: 'Ayam masak lemak',
    cookedGrams: { low: 900, likely: 1000, high: 1100 },
    servingGrams: 250,
    basis: 'Judged from the pan and the ladle.',
    notInList: [],
    confidence: 'medium',
    ...patch,
  };
}

/** A cook whose pot photo has been read (as the queue leaves it). */
export async function seedEstimate(patch: Partial<CookDraft> = {}, read: Partial<PotRead> = {}, servings = 4): Promise<Id> {
  const id = await seedCook({ oilTbsp: 0, ...patch });
  const photoId = await seedPhoto(id, { status: 'done' });
  await db.cooks.update(id, { potEstimate: { ...potRead(read), photoId, takenAt: new Date().toISOString() }, servings });
  return id;
}

export interface AiCall {
  kind: 'ingredient' | 'pot';
  answer: (value: PotRead | IngredientRead) => void;
  fail: (error: unknown) => void;
}

export interface FakeQueueEnv {
  online: boolean;
  signedOut: boolean;
  configured: boolean;
}

/** The real queue, reading through a reader that waits for the test to answer. */
export function startFakeQueue(env: Partial<FakeQueueEnv> = {}) {
  const state: FakeQueueEnv = { online: true, signedOut: false, configured: true, ...env };
  const calls: AiCall[] = [];
  const ask = <T,>(kind: AiCall['kind'], signal: AbortSignal | undefined) =>
    new Promise<T>((resolve, reject) => {
      calls.push({ kind, answer: resolve as AiCall['answer'], fail: reject });
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  const reader: CookReader = {
    readIngredients: (_request, options) => ask<IngredientRead>('ingredient', options?.signal),
    readPot: (_request, options) => ask<PotRead>('pot', options?.signal),
  };
  const queue = createCookQueue({
    db,
    reader,
    online: () => state.online,
    signedOut: () => state.signedOut,
    configured: () => state.configured,
    locks: null,
    win: undefined,
    doc: undefined,
    shrink: async (blob) => blob,
  });
  queueSlot.queue = queue;
  queue.start();
  return {
    calls,
    queue,
    /** Changes what the queue sees and lets it look again. */
    async set(patch: Partial<FakeQueueEnv>) {
      Object.assign(state, patch);
      await act(async () => {
        queue.kick();
      });
    },
  };
}

export async function stopFakeQueue(): Promise<void> {
  await queueSlot.queue?.dispose();
  queueSlot.queue = null;
}

/** The camera handing back a shot. */
export function takeShot(input: HTMLElement): File {
  const file = new File(['shot'], 'pot.jpg', { type: 'image/jpeg' });
  fireEvent.change(input, { target: { files: [file] } });
  return file;
}
