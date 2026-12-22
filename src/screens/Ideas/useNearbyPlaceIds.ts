import { useEffect, useState } from 'react';
import { useProfile } from '@/db/hooks';
import { IDEAS_NEARBY_METRES, placesNear } from '@/db/logging';
import type { Id } from '@/domain/types';
import { usePositionLookup, useRecentPlaces } from '@/screens/Log/hooks';

/** Ideas wait this long for a position, then show without one. */
export const NEARBY_WAIT_MS = 1_500;

/**
 * The saved Places near you, settled once per visit: undefined until then. A position that comes
 * later is left for the next visit, so the cards never change places under your finger. Asks for
 * a position only when you allowed location and some Place has a saved spot.
 */
export function useNearbyPlaceIds(): Id[] | undefined {
  const profile = useProfile();
  const places = useRecentPlaces()?.places;
  const wanted = profile?.useLocation === true && places?.some((p) => p.coords) === true;
  const lookup = usePositionLookup(wanted);
  const [waited, setWaited] = useState(false);
  const [settled, setSettled] = useState<Id[] | undefined>(undefined);

  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), NEARBY_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  if (settled) return settled;
  const ready = waited || (profile !== undefined && places !== undefined && (!wanted || lookup.done));
  if (!ready) return undefined;
  const ids = lookup.position && places ? placesNear(places, lookup.position, IDEAS_NEARBY_METRES).map((p) => p.id) : [];
  setSettled(ids);
  return ids;
}
