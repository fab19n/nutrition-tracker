/**
 * The app's queue of meals waiting for their estimate (./pendingQueue.ts), over the app database and
 * the shared session. useBootstrap (src/app/bootstrap.ts) starts it. When a meal gets its estimate a
 * toast says so, unless another one is up: its Undo matters more.
 */
import { isAuthConfigured, readSession, watchSession } from '@/auth/session';
import { hasStoredSession } from '@/auth/supabase';
import { db } from '@/db/db';
import { fmtApprox, roundTo10 } from '@/domain/format';
import { mealMacros } from '@/domain/meal';
import type { MealLog } from '@/domain/types';
import { useUiStore } from '@/state/ui';
import { createPendingQueue, type PendingQueue } from './pendingQueue';

let queue: PendingQueue | null = null;

function sayEstimated(meal: MealLog): void {
  const { toast, showToast } = useUiStore.getState();
  if (!toast) showToast(`Estimated ${meal.name} · ${fmtApprox(roundTo10(mealMacros(meal).kcal))} kcal`);
}

export function startPendingEstimates(): void {
  queue ??= createPendingQueue({
    db,
    signedOut: () => isAuthConfigured() && readSession().status !== 'signedIn' && !hasStoredSession(),
    watchSession: (listener) => watchSession(() => listener()),
    onEstimated: sayEstimated,
  });
  queue.start();
}

/** Tests only: stop and forget the queue. */
export async function resetPendingEstimatesForTests(): Promise<void> {
  const current = queue;
  queue = null;
  await current?.dispose();
}
