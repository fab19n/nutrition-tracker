/**
 * The app's cook photo queue (./queue), built on first use over the app database, the estimate
 * endpoint's cook client and the shared session. useBootstrap (src/app/bootstrap.ts) starts it;
 * screens use the wrappers here and in ./actions and never build a queue themselves.
 *
 * Without an estimate endpoint it asks nothing ('notConfigured'). Building it loads nothing:
 * supabase-js loads only when a photo is actually sent, or for a stored session.
 */
import { useSyncExternalStore } from 'react';
import { isAuthConfigured, readSession, watchSession } from '@/auth/session';
import { hasStoredSession } from '@/auth/supabase';
import { db } from '@/db/db';
import type { Id } from '@/domain/types';
import { readEstimateUrl } from '@/estimate/aiClient';
import { cookReader } from '@/estimate/cookClient';
import { createCookQueue, type CookQueue, type CookQueueState } from './queue';

export type { CookQueueBlock, CookQueueState } from './queue';

/** No session and none stored to load one from. In local dev (no Supabase) there's nothing to sign in to. */
function signedOut(): boolean {
  return isAuthConfigured() && readSession().status !== 'signedIn' && !hasStoredSession();
}

let queue: CookQueue | null = null;

function getQueue(): CookQueue {
  queue ??= createCookQueue({
    db,
    reader: cookReader,
    configured: () => readEstimateUrl() !== undefined,
    signedOut,
    session: {
      key: () => {
        const session = readSession();
        return `${session.status}:${session.userId ?? ''}`;
      },
      watch: (listener) => watchSession(() => listener()),
    },
  });
  return queue;
}

/** Starts reading waiting photos, once. It then resumes on its own: online, back to the app, sign-in. */
export function startCookQueue(): void {
  getQueue().start();
}

/** Looks again, lifting a pause after an error (not a rate limit). For when you come to the cooking screen. */
export function kickCookQueue(): void {
  getQueue().kick();
}

/** Try again on a failed photo. */
export function retryCookPhoto(photoId: Id): Promise<boolean> {
  return getQueue().retry(photoId);
}

/** Cancels the reading in flight and waits (Delete everything). Every stopCookQueue() needs a resumeCookQueue(). */
export function stopCookQueue(): Promise<void> {
  return getQueue().stop();
}

export function resumeCookQueue(): void {
  getQueue().resume();
}

/** For useSyncExternalStore, with getCookQueueState. */
export function subscribeCookQueue(listener: () => void): () => void {
  return getQueue().subscribe(listener);
}

export function getCookQueueState(): CookQueueState {
  return getQueue().getState();
}

/** What the queue is doing, and why it isn't reading (`blocked`), live. */
export function useCookQueueState(): CookQueueState {
  return useSyncExternalStore(subscribeCookQueue, getCookQueueState, getCookQueueState);
}

/** Tests only: stop and forget the queue, so the next call builds a new one. */
export async function resetCookQueueForTests(): Promise<void> {
  const current = queue;
  queue = null;
  await current?.dispose();
}
