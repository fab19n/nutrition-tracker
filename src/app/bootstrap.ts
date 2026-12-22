import { useEffect, useState } from 'react';
import { startCookQueue } from '@/cook/appQueue';
import { syncDemoClock } from '@/db/actions';
import { useHasProfile } from '@/db/hooks';
import { startPendingEstimates } from '@/estimate/appPendingQueue';
import { requestPersistentStorage } from './storage';

/**
 * True once start-up work is done: the clock is pinned (or unpinned) to match the stored
 * profile, so demo mode never shows the real date for a frame (ARCHITECTURE §6.0, §9).
 * A failed read still lets the app render; the screens show their own loading or empty states.
 *
 * Once a profile exists (right after setup or the demo load, and on every later start) it also
 * asks the browser to keep the local data (./storage). That never blocks or delays start-up.
 *
 * Once ready it also starts the cook photo queue (@/cook/appQueue): photos taken while offline or
 * signed out are read now, and later when the connection returns, you come back to the app or sign
 * in. Nor does that hold anything up. The queue of meals logged without their AI estimate
 * (@/estimate/appPendingQueue) starts beside it, on the same terms.
 */
export function useBootstrap(): boolean {
  const [ready, setReady] = useState(false);
  const hasProfile = useHasProfile();

  useEffect(() => {
    let alive = true;
    syncDemoClock()
      .catch(() => false)
      .then(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (hasProfile === true) void requestPersistentStorage();
  }, [hasProfile]);

  // After the clock is settled, so what the queue stores is stamped by it. Starting twice is safe,
  // and it never stops: a screen leaving doesn't stop photos being read.
  useEffect(() => {
    if (!ready) return;
    startCookQueue();
    startPendingEstimates();
  }, [ready]);

  return ready;
}
