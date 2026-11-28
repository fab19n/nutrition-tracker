/**
 * Test only: stands in for src/cook/appQueue, so a test can run the real photo queue over a fake
 * reader and online state. It must import nothing from the app (vi.mock's factory loads it).
 */
import { useSyncExternalStore } from 'react';
import type { CookQueue, CookQueueState } from '@/cook/queue';
import type { Id } from '@/domain/types';

export const queueSlot: { queue: CookQueue | null } = { queue: null };

const IDLE: CookQueueState = {};
const noop = (): void => undefined;

const subscribe = (listener: () => void) => queueSlot.queue?.subscribe(listener) ?? noop;
const getState = () => queueSlot.queue?.getState() ?? IDLE;

export function appQueueMock() {
  return {
    useCookQueueState: () => useSyncExternalStore(subscribe, getState, getState),
    subscribeCookQueue: subscribe,
    getCookQueueState: getState,
    startCookQueue: () => queueSlot.queue?.start(),
    kickCookQueue: () => queueSlot.queue?.kick(),
    retryCookPhoto: (photoId: Id) => queueSlot.queue?.retry(photoId) ?? Promise.resolve(false),
    stopCookQueue: async () => {
      await queueSlot.queue?.stop();
    },
    resumeCookQueue: () => queueSlot.queue?.resume(),
    resetCookQueueForTests: async () => {
      await queueSlot.queue?.dispose();
    },
  };
}
