/**
 * The menu reader's client for the estimate endpoint (contract: menuTypes.ts). Same endpoint,
 * sign-in, cancelling and errors as meals (aiClient.ts), and the same check for an older deployed
 * function as Cook a meal (answerOfKind). Only the photo is sent: no Place, budget or diary.
 */
import { callEstimateEndpoint, type AiClientConfig } from './aiClient';
import { parseItem } from './aiResponse';
import { answerOfKind, multipart } from './cookClient';
import { EstimateUnavailableError } from './errors';
import type { MenuDish, MenuDishKind, MenuRead, MenuReader } from './menuTypes';

/** A full page of dishes takes longer to write out than a plate does to look at. */
export const MENU_TIMEOUT_MS = 90_000;

const KINDS: readonly MenuDishKind[] = ['main', 'side', 'drink'];

function parseDish(value: unknown, newId: () => string): MenuDish | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const dish = value as Record<string, unknown>;
  const item = parseItem(dish.item, newId);
  // Every dish has calories; one at zero that isn't a drink (kopi o kosong) is a misread.
  if (!item || (item.unitMacros.kcal === 0 && dish.kind !== 'drink')) return undefined;
  const amount = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
  return {
    kind: KINDS.find((kind) => kind === dish.kind) ?? 'main',
    priceRm: amount(dish.priceRm),
    shared: dish.shared === true,
    kcalFrom: dish.kcalFrom === 'menu' ? 'menu' : 'estimate',
    count: amount(dish.count),
    // Our own id: the list is keyed by it, so two dishes must never share one.
    item: { ...item, id: newId() },
  };
}

/** Unreadable dishes are dropped one by one, and the list then says it isn't the whole menu. */
function parseMenuRead(body: unknown, newId: () => string): MenuRead {
  const answer = answerOfKind(body, 'menu');
  if (typeof answer.isMenu !== 'boolean' || !Array.isArray(answer.dishes)) {
    throw new EstimateUnavailableError('badResponse', 'The estimate response has no dishes.');
  }
  if (!answer.isMenu) return { isMenu: false, dishes: [], more: false };
  const dishes = answer.dishes.flatMap((raw) => parseDish(raw, newId) ?? []);
  if (answer.dishes.length > 0 && dishes.length === 0) {
    throw new EstimateUnavailableError('badResponse', 'None of the dishes could be read.');
  }
  return { isMenu: true, dishes, more: answer.more === true || dishes.length < answer.dishes.length };
}

/** What readAnyRequest (supabase/functions/estimate/cook.ts) answers to a kind it doesn't know. */
export const UNKNOWN_KIND = 'Unknown kind of estimate.';

/**
 * A function from before menus refuses the kind (one from before Cook a meal answers as a meal
 * instead, which answerOfKind catches). Any other 400 is about this request, or Claude's own: a photo
 * it can't read, or the credit running out.
 */
function explain(error: unknown): unknown {
  if (!(error instanceof EstimateUnavailableError) || error.detail !== UNKNOWN_KIND) return error;
  return new EstimateUnavailableError('outdatedServer', "The estimate endpoint doesn't know menus: it needs deploying again.", { cause: error, status: 400 });
}

export function createMenuReader(config: AiClientConfig = {}): MenuReader {
  const newId = config.newId ?? (() => globalThis.crypto.randomUUID());
  return {
    readMenu: (photo, options) =>
      callEstimateEndpoint(
        { ...config, ...(options?.signal ? { signal: options.signal } : {}) },
        { timeoutMs: MENU_TIMEOUT_MS, request: () => multipart({ kind: 'menu' }, photo, 'menu-photo'), read: (json) => parseMenuRead(json, newId) },
      ).catch((error: unknown) => {
        throw explain(error);
      }),
  };
}

/** The app's reader. */
export const menuReader: MenuReader = createMenuReader();
