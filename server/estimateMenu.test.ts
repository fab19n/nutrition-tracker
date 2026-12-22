// @vitest-environment node
// Menu photos on the server (supabase/functions/estimate/menu.ts): request, prompt, cleanup, call.
import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { readAnyRequest, runEstimate } from '../supabase/functions/estimate/cook';
import { EstimateError, type CatalogueEntry } from '../supabase/functions/estimate/core';
import { buildMenuPrompt, cleanMenu, MAX_DISHES, ParsedMenu } from '../supabase/functions/estimate/menu';

const CATALOGUE: CatalogueEntry[] = [
  {
    id: 'nasi-lemak',
    name: 'Nasi lemak',
    aliases: [],
    category: 'rice',
    unit: 'a plate',
    variants: [
      { id: 'small', label: 'Small', macros: { kcal: 400, proteinG: 10, carbsG: 50, fatG: 17 } },
      { id: 'normal', label: 'Normal', macros: { kcal: 600, proteinG: 15, carbsG: 75, fatG: 26 } },
    ],
    defaultVariant: 1,
    uncertainty: 0.15,
  },
  {
    id: 'satay',
    name: 'Satay',
    aliases: [],
    category: 'protein',
    unit: 'sticks',
    variants: [5, 10].map((n) => ({ id: `${n}`, label: `${n} sticks`, macros: { kcal: 46 * n, proteinG: 4 * n, carbsG: n, fatG: 2 * n } })),
    defaultVariant: 1,
    uncertainty: 0.15,
  },
];

type Parsed = Parameters<typeof cleanMenu>[0];
type Dish = Parsed['dishes'][number];

function dish(patch: Partial<Dish> = {}): Dish {
  return {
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
    ...patch,
  };
}

const clean = (dishes: Dish[], patch: Partial<Parsed> = {}) => cleanMenu({ isMenu: true, dishes, more: false, ...patch }, CATALOGUE);

function menuRequest(photo: File | null): Request {
  const form = new FormData();
  form.append('request', JSON.stringify({ kind: 'menu', place: { name: 'Secret cafe' }, text: 'ignored' }));
  if (photo) form.append('photo', photo);
  return new Request('http://x/api/estimate', { method: 'POST', body: form });
}

describe('a menu request', () => {
  it('is the photo and nothing else', async () => {
    const photo = new File([new Uint8Array([1, 2, 3])], 'menu.jpg', { type: 'image/jpeg' });
    expect(await readAnyRequest(menuRequest(photo))).toStrictEqual({ kind: 'menu', image: { mediaType: 'image/jpeg', base64: 'AQID' } });
  });

  it('needs a photo', async () => {
    await expect(readAnyRequest(menuRequest(null))).rejects.toMatchObject({ status: 400, code: 'bad_request' } satisfies Partial<EstimateError>);
  });
});

describe('cleanMenu', () => {
  it('prices a catalogue dish from the catalogue, under its printed name', () => {
    const { dishes } = clean([dish({ name: 'Nasi Lemak Biasa', catalogueId: 'nasi-lemak', estimate: null, priceRm: 4.5, confidence: 'high' })]);
    expect(dishes[0]).toMatchObject({
      kind: 'main',
      priceRm: 4.5,
      kcalFrom: 'estimate',
      item: { name: 'Nasi Lemak Biasa', catalogueId: 'nasi-lemak', source: 'catalogue', selectedVariant: 1, unitMacros: { kcal: 600 }, quantity: 1 },
    });
  });

  it("gives any other dish the reader's estimate, with portion chips", () => {
    const { dishes, more } = clean([dish()]);
    expect(dishes[0]?.item).toMatchObject({ source: 'aiGuess', unitMacros: { kcal: 520, proteinG: 38 }, uncertainty: 0.3, portionGrams: 350, selectedVariant: 1 });
    expect(dishes[0]?.item.variants?.map((v) => v.label)).toEqual(['Small', 'Normal', 'Big']);
    expect(more).toBe(false);
  });

  it('treats an invented catalogue id as unknown', () => {
    expect(clean([dish({ catalogueId: 'made-up' })]).dishes[0]?.item).toMatchObject({ source: 'aiGuess', unitMacros: { kcal: 520 } });
  });

  it('takes calories the menu prints, keeping the proportions of the macros', () => {
    const { dishes } = clean([
      dish({ printedKcal: 1040 }),
      dish({ name: 'Nasi lemak', catalogueId: 'nasi-lemak', estimate: null, printedKcal: 300 }),
      dish({ name: 'Mystery bowl', estimate: null, printedKcal: 450 }),
    ]);
    expect(dishes.map((d) => [d.kcalFrom, d.item.source, d.item.unitMacros, d.item.uncertainty])).toEqual([
      ['menu', 'aiGuess', { kcal: 1040, proteinG: 76, carbsG: 60, fatG: 52 }, 0.1],
      ['menu', 'aiGuess', { kcal: 300, proteinG: 8, carbsG: 38, fatG: 13 }, 0.1],
      ['menu', 'aiGuess', { kcal: 450, proteinG: 0, carbsG: 0, fatG: 0 }, 0.1],
    ]);
    expect(dishes[1]?.item).not.toHaveProperty('catalogueId');
    expect(dishes[1]?.item.variants?.[dishes[1].item.selectedVariant ?? -1]?.macros).toEqual(dishes[1]?.item.unitMacros);
  });

  it('counts the pieces an order gives, as a typed meal does', () => {
    const satay = (count: number | null) => {
      const item = clean([dish({ name: 'Satay ayam', catalogueId: 'satay', estimate: null, count })]).dishes[0]!.item;
      return Math.round(item.unitMacros.kcal * item.quantity);
    };
    expect([satay(20), satay(1), satay(null)]).toEqual([920, 46, 460]);
    // The count goes along only where it was used.
    expect(clean([dish({ name: 'Satay', catalogueId: 'satay', count: 20 }), dish({ count: 3 }), dish({ name: 'Nasi lemak', catalogueId: 'nasi-lemak', count: 2 })]).dishes.map((d) => d.count)).toEqual([20, null, null]);
  });

  it("prices a shared plate as one person's share, never the catalogue's plate", () => {
    const plate = { catalogueId: 'nasi-lemak', shared: true };
    expect(clean([dish({ ...plate, estimate: { kcal: 150, proteinG: 9, carbsG: 9, fatG: 9 } })]).dishes[0]?.item).toMatchObject({ source: 'aiGuess', unitMacros: { kcal: 150 } });
    expect(clean([dish({ ...plate, estimate: null })])).toEqual({ isMenu: true, dishes: [], more: true });
  });

  it('keeps a drink with no calories', () => {
    const { dishes, more } = clean([dish({ name: 'Chinese tea', kind: 'drink', estimate: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 } })]);
    expect(dishes[0]?.item.unitMacros.kcal).toBe(0);
    expect(more).toBe(false);
  });

  it('leaves out a dish without usable numbers, and says so', () => {
    const { dishes, more } = clean([
      dish(),
      dish({ name: 'No estimate', estimate: null }),
      dish({ name: 'Zero', estimate: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 } }),
      dish({ name: 'Whole pig', estimate: { kcal: 40_000, proteinG: 1, carbsG: 1, fatG: 1 } }),
    ]);
    expect(dishes.map((d) => d.item.name)).toEqual(['Grilled salmon']);
    expect(more).toBe(true);
  });

  it('lists a dish once, unless its price says it is another', () => {
    const { dishes, more } = clean([dish(), dish({ name: 'grilled  SALMON' }), dish({ priceRm: 45 }), dish({ name: ' \n ' })]);
    expect(dishes.map((d) => d.priceRm)).toEqual([32, 45]);
    expect(more).toBe(false);
  });

  it('tidies odd kinds, prices and names', () => {
    const { dishes } = clean([dish({ kind: 'Dessert', priceRm: -3, name: 'Line one\nline two', confidence: '?' }), dish({ kind: 'DRINK', priceRm: 9.499, shared: true })]);
    expect(dishes[0]).toMatchObject({ kind: 'main', priceRm: null, shared: false, item: { name: 'Line one line two', uncertainty: 0.4 } });
    expect(dishes[1]).toMatchObject({ kind: 'drink', priceRm: 9.5, shared: true });
  });

  it('stops at the limit and says there are more', () => {
    const { dishes, more } = clean(Array.from({ length: MAX_DISHES + 1 }, (_, i) => dish({ name: `Dish ${i}` })));
    expect(dishes).toHaveLength(MAX_DISHES);
    expect(more).toBe(true);
    expect(clean([dish()], { more: true }).more).toBe(true);
  });

  it('has no dishes when the photo is something else', () => {
    expect(clean([dish()], { isMenu: false, more: true })).toEqual({ isMenu: false, dishes: [], more: false });
  });
});

describe('the call', () => {
  it('sends the photo with the menu prompt and the catalogue, at low effort, and answers as "menu"', async () => {
    const calls: { system: string; output_config: { effort: string }; messages: { content: { type: string }[] }[] }[] = [];
    const client = {
      beta: {
        messages: {
          parse: async (args: (typeof calls)[number]) => {
            calls.push(args);
            return { stop_reason: 'end_turn', parsed_output: { isMenu: true, dishes: [dish()], more: false }, model: 'm', usage: { input_tokens: 5, output_tokens: 6 } };
          },
        },
      },
    } as unknown as Anthropic;
    // The meal prompt the servers keep ready is not the menu's.
    const out = await runEstimate({ kind: 'menu', image: { mediaType: 'image/jpeg', base64: 'AQID' } }, { client, catalogue: CATALOGUE, systemPrompt: 'MEAL PROMPT' });
    expect(calls[0]?.system).toBe(buildMenuPrompt(CATALOGUE));
    expect(calls[0]?.system).toContain('nasi-lemak');
    expect(calls[0]?.output_config.effort).toBe('low');
    expect(calls[0]?.messages[0]?.content.map((c) => c.type)).toEqual(['image', 'text']);
    expect(out).toMatchObject({ kind: 'menu', isMenu: true, more: false, dishes: [{ item: { name: 'Grilled salmon' } }], usage: { inputTokens: 5, outputTokens: 6 } });
  });

  it('accepts what the schema describes', () => {
    expect(ParsedMenu.safeParse({ isMenu: true, dishes: [dish()], more: false }).success).toBe(true);
  });
});
