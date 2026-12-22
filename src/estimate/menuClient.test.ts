// @vitest-environment node
// The menu client against the real endpoint code with only Claude faked, then against odd answers.
import type Anthropic from '@anthropic-ai/sdk';
import { createRateLimiter } from '../../supabase/functions/estimate/auth';
import { readAnyRequest, runEstimate } from '../../supabase/functions/estimate/cook';
import { createEstimateHandler } from '../../supabase/functions/estimate/handler';
import type { MenuDish as ServerDish, MenuReading } from '../../supabase/functions/estimate/menu';
import { createMenuReader, UNKNOWN_KIND } from './menuClient';
import type { MenuDish, MenuRead } from './menuTypes';

const PHOTO = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });

/** Both sides declare the shapes; the item is checked field by field instead (parseItem). */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const SHAPES_MATCH: [Same<Omit<ServerDish, 'item'>, Omit<MenuDish, 'item'>>, Same<Omit<MenuReading, 'dishes'>, Omit<MenuRead, 'dishes'>>] = [true, true];

const parsedDish = {
  name: 'Grilled salmon',
  kind: 'main',
  priceRm: 32,
  shared: false,
  grams: 350,
  catalogueId: null,
  variantLabel: null,
  count: null,
  estimate: { kcal: 520, proteinG: 38, carbsG: 30, fatG: 26 },
  printedKcal: null,
  confidence: 'medium',
};

function against(answer: unknown, status = 200) {
  return createMenuReader({
    url: 'http://estimate.test',
    isOnline: () => true,
    auth: null,
    fetch: async () => new Response(JSON.stringify(answer), { status, headers: { 'content-type': 'application/json' } }),
  });
}

const item = (name: string, kcal: number) => ({ id: 'same', name, unitMacros: { kcal, proteinG: 1, carbsG: 1, fatG: 1 }, quantity: 1, uncertainty: 0.2, source: 'aiGuess' });

describe('the menu reader', () => {
  it('sends only the photo and brings the dishes back', async () => {
    expect(SHAPES_MATCH).toEqual([true, true]);
    const client = {
      beta: { messages: { parse: async () => ({ stop_reason: 'end_turn', parsed_output: { isMenu: true, dishes: [parsedDish], more: true }, model: 'm', usage: { input_tokens: 1, output_tokens: 1 } }) } },
    } as unknown as Anthropic;
    const handle = createEstimateHandler({
      verify: async () => ({ email: 'me@example.com' }),
      estimate: (input) => runEstimate(input, { client, catalogue: [] }),
      limiter: createRateLimiter({ limit: 5, windowMs: 60_000, now: () => 0 }),
      settings: () => ({ allowedEmails: 'me@example.com', allowedOrigins: '' }),
    });
    let sent: FormData | undefined;
    const reader = createMenuReader({
      url: 'http://estimate.test/functions/v1/estimate',
      isOnline: () => true,
      auth: { getAccessToken: async () => 'jwt' },
      fetch: async (input, init) => {
        sent = init?.body as FormData;
        return handle(new Request(input, init));
      },
    });
    const menu = await reader.readMenu(PHOTO);
    expect(sent?.get('request')).toBe('{"kind":"menu"}');
    expect([...(sent?.keys() ?? [])]).toEqual(['request', 'photo']);
    expect(menu).toMatchObject({ isMenu: true, more: true });
    expect(menu.dishes).toMatchObject([
      { kind: 'main', priceRm: 32, shared: false, kcalFrom: 'estimate', item: { name: 'Grilled salmon', unitMacros: { kcal: 520, proteinG: 38 }, source: 'aiGuess', selectedVariant: 1 } },
    ]);
  });

  it('drops dishes it cannot read, gives each its own id, and says the list is short', async () => {
    const menu = await against({
      kind: 'menu',
      isMenu: true,
      more: false,
      dishes: [{ kind: 'main', item: item('A', 300) }, { kind: 'snack', priceRm: 'five', item: item('B', 200) }, { item: { name: 'No numbers' } }, null, { kind: 'main', item: item('Zero', 0) }, { kind: 'drink', item: item('Teh o kosong', 0) }],
    }).readMenu(PHOTO);
    expect(menu.dishes.map((d) => [d.item.name, d.kind, d.priceRm])).toEqual([
      ['A', 'main', null],
      ['B', 'main', null],
      ['Teh o kosong', 'drink', null],
    ]);
    expect(new Set(menu.dishes.map((d) => d.item.id)).size).toBe(3);
    expect(menu.more).toBe(true);
  });

  it('knows a photo of something else', async () => {
    expect(await against({ kind: 'menu', isMenu: false, dishes: [], more: false }).readMenu(PHOTO)).toEqual({ isMenu: false, dishes: [], more: false });
  });

  it.each([
    ['an older function reading it as a meal', { items: [], questions: [], unmatched: [], method: 'ai' }, 200, 'outdatedServer'],
    ['a function that refuses the kind', { error: UNKNOWN_KIND, code: 'bad_request' }, 400, 'outdatedServer'],
    ['credit used up', { error: 'Your credit balance is too low', code: 'bad_request' }, 400, 'http'],
    ['a refusal without words', {}, 400, 'http'],
    ['an answer without dishes', { kind: 'menu', isMenu: true }, 200, 'badResponse'],
    ['only unreadable dishes', { kind: 'menu', isMenu: true, dishes: [{}], more: false }, 200, 'badResponse'],
    ['the hourly limit', { code: 'rate_limited' }, 429, 'rateLimited'],
  ])('reports %s', async (_what, body, status, reason) => {
    await expect(against(body, status).readMenu(PHOTO)).rejects.toMatchObject({ reason });
  });

  it('knows the words a function uses to refuse a kind', async () => {
    const request = new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"later"}' });
    await expect(readAnyRequest(request)).rejects.toMatchObject({ status: 400, message: UNKNOWN_KIND });
  });
});
