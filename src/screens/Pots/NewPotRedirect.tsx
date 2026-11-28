import { Navigate, useLocation } from 'react-router';
import { PATHS } from '@/app/paths';

/**
 * The old New pot address (`/more/pots/new`, with `?recipe=<potId>` for Cook again): pots are made
 * by cooking a meal now, so it leads there, in place of this history entry.
 */
export default function NewPotRedirect() {
  const { search, state, key } = useLocation();
  // Replacing the entry gives it a key, so an address opened directly says there's nothing behind.
  const passed = key === 'default' ? { ...(state as object | null), noBack: true } : state;
  return <Navigate to={{ pathname: PATHS.cookNew, search }} state={passed} replace />;
}
