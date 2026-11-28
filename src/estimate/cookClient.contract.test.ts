// @vitest-environment node
// The app's cook reader against the real endpoint code, with only Claude faked: the two sides
// declare the same shapes separately (the function has no app imports), so this holds them together.
// Node's fetch classes, so the multipart body is really encoded and decoded.
import type Anthropic from '@anthropic-ai/sdk';
import { createRateLimiter } from '../../supabase/functions/estimate/auth';
import { runEstimate, type IngredientInput, type PotInput, type PotReading, type ReadFood as ServerFood } from '../../supabase/functions/estimate/cook';
import { createEstimateHandler } from '../../supabase/functions/estimate/handler';
import { createCookReader } from './cookClient';
import type { IngredientPhotoRequest, PotPhotoRequest, PotRead, ReadFood } from './cookTypes';

const PHOTO = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });

/** The app and the function agree on the shapes, both ways round: checked by the typecheck. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const SHAPES_MATCH: [
  Same<ServerFood, ReadFood>,
  Same<PotReading, PotRead>,
  // What is sent, as the function types what it reads.
  Same<IngredientInput['already'], IngredientPhotoRequest['already']>,
  Same<PotInput['ingredients'], PotPhotoRequest['ingredients']>,
  Same<Required<PotInput>['water'], Required<PotPhotoRequest>['water']>,
] = [true, true, true, true, true];

function endpoint(parsed: unknown, limit = 10) {
  const asked: { system: string; messages: { content: { type: string; text?: string }[] }[] }[] = [];
  const client = {
    beta: {
      messages: {
        parse: async (args: (typeof asked)[number]) => {
          asked.push(args);
          return { stop_reason: 'end_turn', parsed_output: parsed, model: 'claude-sonnet-5-5', usage: { input_tokens: 1, output_tokens: 1 } };
        },
      },
    },
  } as unknown as Anthropic;
  const handle = createEstimateHandler({
    verify: async () => ({ email: 'me@example.com' }),
    estimate: (input) => runEstimate(input, { client, catalogue: [] }),
    limiter: createRateLimiter({ limit, windowMs: 90_000, now: () => 0 }),
    settings: () => ({ allowedEmails: 'me@example.com', allowedOrigins: '' }),
  });
  const reader = createCookReader({
    url: 'http://estimate.test/functions/v1/estimate',
    isOnline: () => true,
    auth: { getAccessToken: async () => 'jwt' },
    fetch: (input, init) => handle(new Request(input, init)),
  });
  return { reader, asked };
}

describe('cook reader against the endpoint', () => {
  it('matches the shapes', () => {
    expect(SHAPES_MATCH).toEqual([true, true, true, true, true]);
  });

  it('carries an ingredient photo there and its foods back', async () => {
    const { reader, asked } = endpoint({
      foods: [
        {
          seen: 'A bottle of oil',
          name: 'Cooking oil',
          group: 'oil',
          count: null,
          packGrams: 920,
          gramsFrom: 'label',
          gramsSeen: null,
          per100From: 'label',
          per100g: { kcal: 900, proteinG: 0, carbsG: 0, fatG: 100 },
          duplicateOf: 'row-1',
          confidence: 'high',
        },
      ],
    });
    const out = await reader.readIngredients({ photo: PHOTO, dishName: 'Sambal', already: [{ ref: 'row-1', name: 'Oil', grams: 30 }] });
    expect(out.foods).toStrictEqual([
      {
        name: 'Cooking oil',
        gramsSeen: null,
        packGrams: 920,
        gramsFrom: 'label',
        count: null,
        per100g: { kcal: 900, proteinG: 0, carbsG: 0, fatG: 100 },
        per100From: 'label',
        group: 'oil',
        duplicateOf: 'row-1',
        confidence: 'high',
      },
    ]);
    const text = asked[0]?.messages[0]?.content[1]?.text;
    expect(text).toContain('Dish name: "Sambal"');
    expect(text).toContain('{"ref":"row-1","name":"Oil","grams":30}');
  });

  it('carries a pot photo there and its reading back', async () => {
    const reading = {
      isCookedFood: true,
      dishName: 'Dhal',
      servingGrams: 150,
      cookedGrams: { low: 900, likely: 1100, high: 1300 },
      basis: 'Judged from the ladle.',
      notInList: ['Potatoes'],
      confidence: 'medium',
    };
    const { reader, asked } = endpoint({ seen: 'A pot', ...reading });
    const out = await reader.readPot({ photo: PHOTO, ingredients: [{ name: 'Toor dhal', grams: 200 }, { name: 'Onion', amount: '1 big' }], water: 'cups' });
    expect(out).toStrictEqual(reading);
    const text = asked[0]?.messages[0]?.content[1]?.text;
    expect(text).toContain('{"name":"Onion","amount":"1 big"}');
    expect(text).toContain('Water added: 1–2 cups');
  });

  it("passes the endpoint's Retry-After through", async () => {
    const { reader } = endpoint({ foods: [] }, 1);
    await reader.readIngredients({ photo: PHOTO, already: [] });
    await expect(reader.readIngredients({ photo: PHOTO, already: [] })).rejects.toMatchObject({ reason: 'rateLimited', retryAfterSeconds: 90 });
  });
});
