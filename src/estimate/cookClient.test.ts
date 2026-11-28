import type { AiClientConfig } from './aiClient';
import { cookReader, createCookReader } from './cookClient';
import type { IngredientPhotoRequest, PotPhotoRequest } from './cookTypes';
import { EstimateUnavailableError } from './errors';

/** Stands in for the Supabase session (src/auth/session.ts): unconfigured unless a test says so. */
const session = vi.hoisted(() => ({
  configured: false,
  getAccessToken: vi.fn<() => Promise<string | null>>(async () => null),
}));

vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  isAuthConfigured: () => session.configured,
  getAccessToken: () => session.getAccessToken(),
}));

const URL = 'https://estimate.test/api/estimate';
const PHOTO = new Blob(['jpeg bytes'], { type: 'image/jpeg' });

const FOOD = {
  name: 'Chicken, bone-in',
  gramsSeen: 1000,
  packGrams: 1000,
  gramsFrom: 'label',
  count: 8,
  per100g: { kcal: 190, proteinG: 17.5, carbsG: 0, fatG: 13 },
  per100From: 'estimate',
  group: 'meat',
  duplicateOf: 'row-1',
  confidence: 'high',
};

const USAGE = { inputTokens: 900, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 };
const INGREDIENT_BODY = { kind: 'ingredient', foods: [FOOD], model: 'claude-sonnet-5-5', usage: USAGE };

const POT_BODY = {
  kind: 'pot',
  isCookedFood: true,
  dishName: 'Chicken curry',
  cookedGrams: { low: 1200, likely: 1500, high: 1800 },
  servingGrams: 180,
  basis: 'A medium pot about half full, judged against the ladle.',
  notInList: ['Potatoes'],
  confidence: 'medium',
  model: 'claude-sonnet-5-5',
  usage: USAGE,
};

/** What a function from before Cook a meal answers to any photo: it reads it as a meal. */
const OLD_MEAL_BODY = {
  items: [{ id: 'a1', name: 'Raw chicken', unitMacros: { kcal: 400, proteinG: 40, carbsG: 0, fatG: 25 }, quantity: 1, source: 'aiGuess' }],
  questions: [],
  unmatched: ['Raw chicken'],
  method: 'ai',
  mealName: 'Raw chicken',
  model: 'claude-sonnet-5-5',
  usage: USAGE,
};

const ASK_INGREDIENT: IngredientPhotoRequest = { photo: PHOTO, dishName: 'Chicken curry', already: [{ ref: 'row-1', name: 'Chicken', grams: 500 }] };
const ASK_POT: PotPhotoRequest = { photo: PHOTO, dishName: 'Chicken curry', ingredients: [{ name: 'Chicken', grams: 1000 }], water: 'cups' };

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

const answering = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  vi.fn<typeof fetch>(async () => jsonResponse(body, status, headers));

function reader(fetchImpl: typeof fetch, extra: AiClientConfig = {}) {
  return createCookReader({ url: URL, fetch: fetchImpl, isOnline: () => true, auth: null, ...extra });
}

/** A request that never answers until it's aborted. */
const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });

async function failure(promise: Promise<unknown>): Promise<EstimateUnavailableError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EstimateUnavailableError) return error;
    throw error;
  }
  throw new Error('Expected the read to fail');
}

function sent(fetchMock: ReturnType<typeof answering>) {
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  const form = init?.body as FormData;
  return { url, init, form, request: JSON.parse(String(form.get('request'))) as unknown };
}

/** Both reads, for what they share. */
const BOTH = [
  ['readIngredients', (r: ReturnType<typeof createCookReader>, signal?: AbortSignal) => r.readIngredients(ASK_INGREDIENT, signal ? { signal } : {}), INGREDIENT_BODY],
  ['readPot', (r: ReturnType<typeof createCookReader>, signal?: AbortSignal) => r.readPot(ASK_POT, signal ? { signal } : {}), POT_BODY],
] as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  session.configured = false;
  session.getAccessToken.mockReset();
  session.getAccessToken.mockImplementation(async () => null);
});

describe('what is sent', () => {
  it('posts an ingredient photo as multipart with only what the contract lists', async () => {
    const fetchMock = answering(INGREDIENT_BODY);
    // A caller passing whole cook rows, and a camera file with a telling name.
    const row = { ref: 'row-1', name: 'Chicken', grams: 500, macros: { kcal: 900 }, packGrams: 1000, photoId: 'p1' };
    const photo = new File(['jpeg'], 'IMG_kitchen_at_home.jpg', { type: 'image/jpeg' });
    const request = { photo, dishName: '  Chicken curry ', already: [row, { ref: 'row-2', name: 'Oil' }], cookId: 'c1' };
    await reader(fetchMock).readIngredients(request);

    const { url, init, form, request: payload } = sent(fetchMock);
    expect(url).toBe(URL);
    expect(init?.method).toBe('POST');
    expect([...form.keys()].sort()).toEqual(['photo', 'request']);
    expect(payload).toStrictEqual({
      kind: 'ingredient',
      dishName: 'Chicken curry',
      already: [
        { ref: 'row-1', name: 'Chicken', grams: 500 },
        { ref: 'row-2', name: 'Oil' },
      ],
    });
    expect((form.get('photo') as File).name).toBe('ingredient-photo');
    expect((form.get('photo') as File).type).toBe('image/jpeg');
    expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
  });

  it('leaves out a blank dish name and weights that are not weights', async () => {
    const fetchMock = answering(INGREDIENT_BODY);
    await reader(fetchMock).readIngredients({
      photo: PHOTO,
      dishName: '   ',
      already: [
        { ref: 'a', name: 'A', grams: Number.NaN },
        { ref: 'b', name: 'B', grams: 0 },
        { ref: 'c', name: 'C', grams: -1 },
      ],
    });
    expect(sent(fetchMock).request).toStrictEqual({
      kind: 'ingredient',
      already: [
        { ref: 'a', name: 'A' },
        { ref: 'b', name: 'B' },
        { ref: 'c', name: 'C' },
      ],
    });
  });

  it('posts a pot photo with names, weights, a typed amount only without a weight, and the water answer', async () => {
    const fetchMock = answering(POT_BODY);
    const rows = [
      { name: 'Chicken', grams: 1000, amount: '1 kg', per100g: { kcal: 190 } },
      { name: 'Onion', amount: ' 2 big ' },
      { name: 'Salt', amount: '' },
    ];
    await reader(fetchMock).readPot({ photo: PHOTO, ingredients: rows, water: 'more' });

    const { form, request } = sent(fetchMock);
    expect(request).toStrictEqual({
      kind: 'pot',
      ingredients: [{ name: 'Chicken', grams: 1000 }, { name: 'Onion', amount: '2 big' }, { name: 'Salt' }],
      water: 'more',
    });
    expect((form.get('photo') as File).name).toBe('pot-photo');
  });

  it('leaves the water out until it is answered', async () => {
    const fetchMock = answering(POT_BODY);
    await reader(fetchMock).readPot({ photo: PHOTO, ingredients: [] });
    expect(sent(fetchMock).request).toStrictEqual({ kind: 'pot', ingredients: [] });
  });

  it('sends the access token and the publishable key, as for a meal', async () => {
    const fetchMock = answering(POT_BODY);
    await reader(fetchMock, { auth: { getAccessToken: async () => 'jwt', apiKey: 'key' } }).readPot(ASK_POT);
    const headers = new Headers(sent(fetchMock).init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer jwt');
    expect(headers.get('apikey')).toBe('key');
  });
});

describe('what comes back', () => {
  it('returns the foods in the contract shape and nothing else', async () => {
    const body = { ...INGREDIENT_BODY, foods: [{ ...FOOD, seen: 'x', totalKcal: 1900 }] };
    const out = await reader(answering(body)).readIngredients(ASK_INGREDIENT);
    expect(out).toStrictEqual({ foods: [FOOD] });
  });

  it('accepts an empty list: the photo had no food in it', async () => {
    expect(await reader(answering({ ...INGREDIENT_BODY, foods: [] })).readIngredients(ASK_INGREDIENT)).toStrictEqual({ foods: [] });
  });

  it('reads a food defensively, with a cautious default for each doubtful field', async () => {
    const doubtful = {
      name: '  Cooking oil ',
      gramsSeen: -5,
      packGrams: 900_000,
      gramsFrom: 'typed',
      count: 0.2,
      per100g: { kcal: 9000, proteinG: -1, carbsG: 'x', fatG: 400 },
      per100From: 'pack',
      group: 'sauce',
      duplicateOf: 'not-sent',
      confidence: 'sure',
    };
    const { foods } = await reader(answering({ ...INGREDIENT_BODY, foods: [doubtful] })).readIngredients(ASK_INGREDIENT);
    expect(foods).toStrictEqual([
      {
        name: 'Cooking oil',
        gramsSeen: null,
        packGrams: null,
        gramsFrom: 'eye',
        count: null,
        per100g: { kcal: 900, proteinG: 0, carbsG: 0, fatG: 100 },
        per100From: 'estimate',
        group: 'other',
        duplicateOf: null,
        confidence: 'low',
      },
    ]);
  });

  it('drops the foods it cannot use and keeps the rest', async () => {
    const foods = [FOOD, { ...FOOD, name: ' ' }, { ...FOOD, per100g: undefined }, { ...FOOD, per100g: { proteinG: 3 } }, 'food', null];
    const out = await reader(answering({ ...INGREDIENT_BODY, foods })).readIngredients(ASK_INGREDIENT);
    expect(out.foods).toHaveLength(1);
  });

  it.each([
    ['no list of foods', { kind: 'ingredient' }],
    ['foods that are not a list', { kind: 'ingredient', foods: FOOD }],
    ['only unreadable foods', { kind: 'ingredient', foods: [{ name: 'x' }] }],
    ['an answer that is not an object', [INGREDIENT_BODY]],
    ['null', null],
  ])('calls %s a bad response', async (_what, body) => {
    expect((await failure(reader(answering(body)).readIngredients(ASK_INGREDIENT))).reason).toBe('badResponse');
  });

  it('returns the pot reading in the contract shape, without kind, model or usage', async () => {
    const out = await reader(answering(POT_BODY)).readPot(ASK_POT);
    const { kind: _kind, model: _model, usage: _usage, ...reading } = POT_BODY;
    expect(out).toStrictEqual(reading);
  });

  it('keeps the cooked range in order and fills missing words', async () => {
    const body = { kind: 'pot', isCookedFood: true, cookedGrams: { low: 1900, likely: 1500 }, servingGrams: 150, notInList: ['  Eggs ', '', 4] };
    expect(await reader(answering(body)).readPot(ASK_POT)).toStrictEqual({
      isCookedFood: true,
      dishName: '',
      cookedGrams: { low: 1500, likely: 1500, high: 1500 },
      servingGrams: 150,
      basis: '',
      notInList: ['Eggs'],
      confidence: 'low',
    });
  });

  it('returns a photo that is not cooked food as that, with no weights', async () => {
    const body = { ...POT_BODY, isCookedFood: false, basis: 'Raw vegetables.' };
    expect(await reader(answering(body)).readPot(ASK_POT)).toMatchObject({
      isCookedFood: false,
      cookedGrams: { low: 0, likely: 0, high: 0 },
      servingGrams: 0,
      notInList: [],
      basis: 'Raw vegetables.',
    });
  });

  it.each([
    ['no word on cooked food', { ...POT_BODY, isCookedFood: undefined }],
    ['"false" as text', { ...POT_BODY, isCookedFood: 'false' }],
    ['no cooked weight', { ...POT_BODY, cookedGrams: undefined }],
    ['a zero likely weight', { ...POT_BODY, cookedGrams: { low: 0, likely: 0, high: 0 } }],
    ['an absurd likely weight', { ...POT_BODY, cookedGrams: { low: 1, likely: 1e9, high: 1e9 } }],
    ['no serving weight', { ...POT_BODY, servingGrams: 0 }],
  ])('calls a pot reading with %s a bad response', async (_what, body) => {
    expect((await failure(reader(answering(body)).readPot(ASK_POT))).reason).toBe('badResponse');
  });

  it.each(BOTH)('%s calls a body that is not JSON a bad response', async (_name, read) => {
    const html = vi.fn<typeof fetch>(async () => new Response('<html>', { status: 200 }));
    expect((await failure(read(reader(html)))).reason).toBe('badResponse');
  });
});

describe('an older deployed function', () => {
  it.each(BOTH)('%s reads its meal answer (200, no kind) as outdatedServer, never as a result', async (_name, read) => {
    expect((await failure(read(reader(answering(OLD_MEAL_BODY))))).reason).toBe('outdatedServer');
    // A plate it saw nothing in is still no answer to this question.
    expect((await failure(read(reader(answering({ ...OLD_MEAL_BODY, items: [] }))))).reason).toBe('outdatedServer');
  });

  it('is outdated when the kind is a different one', async () => {
    expect((await failure(reader(answering(POT_BODY)).readIngredients(ASK_INGREDIENT))).reason).toBe('outdatedServer');
    expect((await failure(reader(answering(INGREDIENT_BODY)).readPot(ASK_POT))).reason).toBe('outdatedServer');
    expect((await failure(reader(answering({ ...POT_BODY, kind: 'meal' })).readPot(ASK_POT))).reason).toBe('outdatedServer');
  });

  // Old and new functions refuse a photo for the same reasons, so a 400 can't be told apart.
  it.each(BOTH)('%s reads a 400 as an HTTP failure with its status', async (_name, read) => {
    const error = await failure(read(reader(answering({ error: 'Unsupported image type.', code: 'bad_request' }, 400))));
    expect(error).toMatchObject({ reason: 'http', status: 400 });
  });
});

describe('when the read cannot run', () => {
  it.each(BOTH)('%s is unavailable without an endpoint, offline or signed out, sending nothing', async (_name, read) => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubEnv('VITE_ESTIMATE_URL', '');
    expect((await failure(read(createCookReader({ fetch: fetchMock })))).reason).toBe('notConfigured');
    expect((await failure(read(reader(fetchMock, { isOnline: () => false })))).reason).toBe('offline');
    expect((await failure(read(reader(fetchMock, { auth: { getAccessToken: async () => null } })))).reason).toBe('notSignedIn');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'notSignedIn'],
    [403, 'forbidden'],
    [413, 'http'],
    [422, 'http'],
    [500, 'http'],
    [502, 'http'],
    [503, 'http'],
  ] as const)('maps a %i to %s', async (status, reason) => {
    const error = await failure(reader(answering({ error: 'no' }, status)).readIngredients(ASK_INGREDIENT));
    expect(error).toMatchObject({ reason, status });
  });

  it.each(BOTH)('%s reports the hourly limit with its Retry-After', async (_name, read) => {
    const error = await failure(read(reader(answering({ code: 'rateLimited' }, 429, { 'Retry-After': '900' }))));
    expect(error).toMatchObject({ reason: 'rateLimited', status: 429, retryAfterSeconds: 900 });
  });

  it('is a network failure when the endpoint cannot be reached', async () => {
    const down = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('Failed to fetch')));
    expect((await failure(reader(down).readPot(ASK_POT))).reason).toBe('network');
  });

  it.each(BOTH)('%s waits 45 seconds before giving up', async (_name, read) => {
    vi.useFakeTimers();
    let settled = false;
    const pending = failure(read(reader(hangingFetch))).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).reason).toBe('timeout');
  });

  it('takes a configured timeout', async () => {
    expect((await failure(reader(hangingFetch, { timeoutMs: 20 }).readPot(ASK_POT))).reason).toBe('timeout');
  });

  it.each(BOTH)("%s rejects with the signal's reason when cancelled, not as unavailable", async (_name, read) => {
    const controller = new AbortController();
    const pending = read(reader(hangingFetch), controller.signal);
    const why = new Error('photo removed');
    controller.abort(why);
    await expect(pending).rejects.toBe(why);

    const fetchMock = vi.fn<typeof fetch>();
    await expect(read(reader(fetchMock), controller.signal)).rejects.toBe(why);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('cookReader', () => {
  it("looks up the app's endpoint and session at each read", async () => {
    const fetchMock = answering(POT_BODY);
    vi.stubGlobal('fetch', fetchMock);
    expect((await failure(cookReader.readPot(ASK_POT))).reason).toBe('notConfigured');

    vi.stubEnv('VITE_ESTIMATE_URL', '/api/estimate');
    await expect(cookReader.readPot(ASK_POT)).resolves.toMatchObject({ servingGrams: 180 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/estimate');

    session.configured = true;
    session.getAccessToken.mockImplementation(async () => 'user-jwt');
    await cookReader.readPot(ASK_POT);
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Bearer user-jwt');
  });
});
