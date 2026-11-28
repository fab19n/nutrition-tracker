/** Live reads of the cooks in progress, for screens. */
import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { db } from '@/db/db';
import type { Id } from '@/domain/types';
import { listOpenCooksIn, readCookIn, type CookWithPhotos } from './cooks';
import type { CookDraft } from './types';

/**
 * The cooks with something in them, the one used last first (so [0] is "Continue cooking");
 * undefined while loading. The order changes with every visit: tabs that should stay put can sort
 * by startedAt. A blank cook you're on isn't listed.
 */
export function useOpenCooks(): CookDraft[] | undefined {
  return useLiveQuery(() => listOpenCooksIn(db), []);
}

export type CookLookup =
  | { status: 'loading' }
  /** No such cook: discarded, saved, or a stale address. */
  | { status: 'missing' }
  | ({ status: 'ready' } & CookWithPhotos);

const LOADING: CookLookup = { status: 'loading' };

/** One cook with its photos (oldest first), as they are at one moment. */
export function useCook(cookId: Id | undefined): CookLookup {
  const found = useLiveQuery(async () => ({ id: cookId, data: cookId ? await readCookIn(db, cookId) : undefined }), [cookId]);
  return useMemo<CookLookup>(() => {
    // Just after the id changes the query still holds the last cook's answer.
    if (!found || found.id !== cookId) return LOADING;
    return found.data ? { status: 'ready', ...found.data } : { status: 'missing' };
  }, [found, cookId]);
}
