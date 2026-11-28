/**
 * F13 · cook a meal, end to end through the app's real routes, sheets, database and photo queue.
 * Only the AI is fake: a CookReader that waits for the test to answer (nothing goes on the
 * network, and `fetch` fails the flow if anything tries). The camera is a change on the file input.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { resetCookQueueForTests } from '@/cook/appQueue';
import { db } from '@/db/db';
import { potLinksOf } from '@/db/potLinks';
import { createPot } from '@/db/pots';
import { DEMO_IDS } from '@/db/seed/demo';
import type { MealLog, Pot } from '@/domain/types';
import type { IngredientPhotoRequest, IngredientRead, PotPhotoRequest, PotRead, ReadFood } from '@/estimate/cookTypes';
import { resetUiState } from '@/state/ui';
import { setOnline } from '@/test/network';
import { findDialog, findHero, setupFlows, SLOW, startApp } from './harness';

type AiCall =
  | { kind: 'ingredient'; request: IngredientPhotoRequest; answer: (read: IngredientRead) => void }
  | { kind: 'pot'; request: PotPhotoRequest; answer: (read: PotRead) => void };

const ai = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock('@/estimate/cookClient', () => {
  const ask = (kind: string, request: unknown, signal: AbortSignal | undefined) =>
    new Promise((resolve, reject) => {
      ai.calls.push({ kind, request, answer: resolve });
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  return {
    cookReader: {
      readIngredients: (request: unknown, options?: { signal?: AbortSignal }) => ask('ingredient', request, options?.signal),
      readPot: (request: unknown, options?: { signal?: AbortSignal }) => ask('pot', request, options?.signal),
    },
  };
});

setupFlows();

const KARI = DEMO_IDS.pots.kariAyam;
const calls = () => ai.calls as AiCall[];
let network: ReturnType<typeof vi.fn>;

beforeEach(() => {
  ai.calls.length = 0;
  // An endpoint is set, so the queue reads; the reader above stands in for it.
  vi.stubEnv('VITE_ESTIMATE_URL', 'https://estimate.test/api');
  network = vi.fn(() => Promise.reject(new Error('No network in this flow')));
  vi.stubGlobal('fetch', network);
  // fake-indexeddb under jsdom hands a stored Blob back as a plain object, which the real
  // createObjectURL refuses; a phone gives a Blob back. jsdom can't draw on a canvas either.
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:photo');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(async () => {
  await resetCookQueueForTests();
  vi.unstubAllGlobals();
  expect(network).not.toHaveBeenCalled();
});

type App = ReturnType<typeof startApp>;

function food(name: string, patch: Partial<ReadFood> = {}): ReadFood {
  return {
    name,
    gramsSeen: 900,
    packGrams: null,
    gramsFrom: 'scale',
    count: null,
    per100g: { kcal: 200, proteinG: 18, carbsG: 0, fatG: 14 },
    per100From: 'estimate',
    group: 'meat',
    duplicateOf: null,
    confidence: 'high',
    ...patch,
  };
}

function potRead(patch: Partial<PotRead> = {}): PotRead {
  return {
    isCookedFood: true,
    dishName: 'Ayam masak lemak',
    cookedGrams: { low: 1400, likely: 1500, high: 1600 },
    servingGrams: 250,
    basis: 'Judged against the ladle.',
    notInList: [],
    confidence: 'medium',
    ...patch,
  };
}

/** The AI's nth request of this test, once the queue has sent it. */
async function aiCall<K extends AiCall['kind']>(index: number, kind: K): Promise<Extract<AiCall, { kind: K }>> {
  await waitFor(() => expect(calls().length).toBeGreaterThan(index), SLOW);
  const call = calls()[index] as AiCall;
  expect(call.kind).toBe(kind);
  return call as Extract<AiCall, { kind: K }>;
}

/** The camera handing a shot back to a file input. */
function shoot(label: 'Ingredient photo' | 'Photo of the pot'): void {
  fireEvent.change(screen.getByLabelText(label), { target: { files: [new File(['shot'], 'shot.jpg', { type: 'image/jpeg' })] } });
}

const button = (name: string | RegExp) => screen.findByRole('button', { name }, SLOW);
const heading = (name: string | RegExp, level = 1) => screen.findByRole('heading', { level, name }, SLOW);
const row = (name: string | RegExp) => screen.findByRole('listitem', { name }, SLOW);
const tabs = () => screen.getByRole('navigation', { name: "Dishes you're cooking" });

/** The id in /cook/<id>, once /cook/new has moved on to it. */
async function cookIdOf(app: App, not?: string): Promise<string> {
  await waitFor(() => {
    expect(app.router.state.location.pathname).toMatch(/^\/cook\/(?!new$)[^/]+$/);
    if (not) expect(app.router.state.location.pathname).not.toBe(`/cook/${not}`);
  }, SLOW);
  return app.router.state.location.pathname.slice('/cook/'.length);
}

const address = (app: App) => `${app.router.state.location.pathname}${app.router.state.location.search}`;

async function openLogSheet(app: App) {
  await app.user.click(await button('Log food'));
  return findDialog('Log food');
}

/** Log sheet › the cooking button (it waits until the open dishes are known). */
async function startCooking(app: App, label: string) {
  const sheet = await openLogSheet(app);
  const cook = await within(sheet).findByRole('button', { name: label }, SLOW);
  await waitFor(() => expect(cook).toBeEnabled());
  await app.user.click(cook);
}

async function typeIt(app: App, text: string) {
  await app.user.click(await button('Type it'));
  const sheet = await findDialog('Type it');
  await app.user.type(within(sheet).getByRole('textbox', { name: 'Ingredients' }), text);
  await app.user.click(within(sheet).getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);
}

async function rename(app: App, name: string) {
  await app.user.click(await button('Rename dish'));
  const field = screen.getByRole('textbox', { name: 'Dish name' });
  await app.user.clear(field);
  await app.user.type(field, `${name}{Enter}`);
  await heading(name);
}

/** The check: answers cooking oil, with whichever label the question has. */
async function answerOil(app: App, choice: string) {
  const group = await screen.findByRole('group', { name: /^Cooking oil or ghee/ }, SLOW);
  const option = within(group).getByRole('button', { name: choice });
  await app.user.click(option);
  await waitFor(() => expect(option).toHaveAttribute('aria-pressed', 'true'), SLOW);
}

const potsByName = async (name: string): Promise<Pot[]> => (await db.pots.toArray()).filter((p) => p.name === name);

async function onlyPot(name: string): Promise<Pot> {
  const found = await potsByName(name);
  expect(found).toHaveLength(1);
  return found[0] as Pot;
}

const servingsLeft = async (id: string) => (await db.pots.get(id))?.servingsLeft;

async function newMeals(before: readonly string[]): Promise<MealLog[]> {
  return (await db.meals.toArray()).filter((meal) => !before.includes(meal.id));
}

const mealIds = async () => (await db.meals.toArray()).map((meal) => meal.id);

describe('F13 · cook a meal', () => {
  it('cooks two dishes at once, saves both, plates them with an extra as one meal, and Undo gives it all back', async () => {
    const app = startApp('/');
    const { user } = app;
    await findHero(/^570 kcal left today\./);

    // Log sheet › Cook a meal: the dish is saved before any photo, at its own address.
    await startCooking(app, 'Cook a meal');
    const curryId = await cookIdOf(app);
    await heading('New dish');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await db.cooks.get(curryId)).toBeDefined();
    await rename(app, 'Chicken curry');

    // Snap an ingredient: its row shows at once, then the result arrives.
    expect(await button('Snap for Chicken curry')).toBeEnabled();
    shoot('Ingredient photo');
    await row('Photo 1: Reading');
    const first = await aiCall(0, 'ingredient');
    expect(first.request.dishName).toBe('Chicken curry');
    first.answer({
      foods: [
        food('Chicken, bone-in'),
        food('Santan', { gramsSeen: null, packGrams: 1000, gramsFrom: 'label', group: 'liquid' }),
      ],
    });
    const santan = await row('Santan');
    expect(await row('Chicken, bone-in')).toHaveTextContent('900 g · from the scale');
    expect(screen.getByText('~1,800 kcal', { selector: 'output' })).toBeInTheDocument();

    // The pack row asks how much went in, and counts as nothing until answered.
    expect(santan).toHaveTextContent('Needs an amount');
    await user.click(within(santan).getByRole('button', { name: 'Half, about 500 g' }));
    expect(await screen.findByText('~2,800 kcal', { selector: 'output' }, SLOW)).toBeInTheDocument();

    // Type one.
    await typeIt(app, '300 g kentang');
    await row(/kentang|potato/i);
    expect(calls()).toHaveLength(1);

    // A second dish: snap there, then switch back before the answer arrives.
    await user.click(within(tabs()).getByRole('button', { name: 'Start a new dish' }));
    const sambalId = await cookIdOf(app, curryId);
    await heading('New dish');
    await button('Snap for New dish');
    shoot('Ingredient photo');
    await row('Photo 1: Reading');
    const second = await aiCall(1, 'ingredient');
    expect(second.request.already).toEqual([]);
    await user.click(within(tabs()).getByRole('button', { name: /^Chicken curry/ }));
    await heading('Chicken curry');
    expect(address(app)).toBe(`/cook/${curryId}`);
    second.answer({ foods: [food('Sotong', { gramsSeen: 400, group: 'fish' })] });
    await waitFor(async () => expect((await db.cooks.get(sambalId))?.ingredients.map((r) => r.name)).toEqual(['Sotong']), SLOW);
    expect(screen.queryByRole('listitem', { name: 'Sotong' })).toBeNull();
    expect((await db.cooks.get(curryId))?.ingredients).toHaveLength(3);

    // Done cooking › oil › water › pot photo › servings.
    await user.click(await button('Done cooking'));
    await heading('Before the pot photo');
    expect(address(app)).toBe(`/cook/${curryId}?step=check`);
    expect(screen.getByRole('button', { name: 'Photograph the pot' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Set servings myself' })).toBeNull();
    await answerOil(app, '2 tbsp');
    await user.click(within(screen.getByRole('group', { name: 'Water added' })).getByRole('button', { name: '1–2 cups' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Photograph the pot' })).toBeEnabled(), SLOW);
    shoot('Photo of the pot');
    await heading('Servings');
    const pot = await aiCall(2, 'pot');
    expect(address(app)).toBe(`/cook/${curryId}?step=serve`);
    expect(pot.request.water).toBe('cups');
    expect(pot.request.ingredients.map((i) => i.name)).toEqual(['Chicken, bone-in', 'Santan', expect.any(String), 'Cooking oil']);
    expect(screen.queryByRole('button', { name: 'Set servings myself' })).toBeNull();
    pot.answer(potRead());
    await heading('Servings in the pot', 2);
    expect(screen.getByRole('textbox', { name: 'Dish name' })).toHaveValue('Chicken curry');
    expect(screen.getByText('about 250 g each')).toBeInTheDocument();

    // Changing the servings changes only how the pot is split.
    const total = screen.getByText(/^Whole pot ~[\d,]+ kcal, from the ingredients$/).textContent;
    await user.click(screen.getByRole('button', { name: 'More servings' }));
    // 1,500 g ÷ 7, to the nearest 5 g.
    expect(await screen.findByText('about 215 g each', {}, SLOW)).toBeInTheDocument();
    expect(screen.getByText(/^Whole pot ~[\d,]+ kcal, from the ingredients$/).textContent).toBe(total);

    // Save to fridge: the other dish is still on the stove, so the way back to it shows.
    await user.click(screen.getByRole('button', { name: 'Save to fridge' }));
    await heading('Chicken curry is in the fridge', 2);
    expect(screen.queryByText("This dish isn't here")).toBeNull();
    expect(address(app)).toBe(`/cook/${curryId}`);
    const curry = await onlyPot('Chicken curry');
    expect(curry).toMatchObject({ servings: 7, servingsLeft: 7, cookedOn: '2026-10-16', cookedGrams: 1500 });
    expect(curry.ingredients.map((i) => i.name)).toEqual(['Chicken, bone-in', 'Santan', expect.any(String), 'Cooking oil']);
    expect(await db.cooks.get(curryId)).toBeUndefined();
    expect(await db.cookPhotos.where('cookId').equals(curryId).count()).toBe(0);

    // The second dish, finished while the AI can't be asked.
    await user.click(screen.getByRole('button', { name: 'Continue cooking · New dish' }));
    await heading('New dish');
    await row('Sotong');
    setOnline(false);
    expect(await screen.findByText("You're offline.", {}, SLOW)).toBeInTheDocument();
    // One notice, not the app's offline banner as well.
    expect(screen.queryByText(/estimates run when you.re back/)).toBeNull();
    await user.click(await button('Done cooking'));
    await answerOil(app, '1 tbsp');
    await user.click(await button('Set servings myself'));
    await heading('Set servings yourself', 2);
    // By hand needs a name of its own.
    await user.type(screen.getByRole('textbox', { name: 'Servings' }), '4');
    await user.click(screen.getByRole('button', { name: 'Make my plate' }));
    expect(await screen.findByText('Name the dish first', {}, SLOW)).toBeInTheDocument();
    const dishName = screen.getByRole('textbox', { name: 'Dish name' });
    await user.clear(dishName);
    await user.type(dishName, 'Sambal sotong');
    await user.click(screen.getByRole('button', { name: 'Make my plate' }));

    // Make my plate: today's two pots start at 1, the older demo pot at none.
    await heading('Make my plate');
    expect(address(app)).toBe('/log/pots');
    const sambal = await onlyPot('Sambal sotong');
    expect(sambal).toMatchObject({ servings: 4, servingsLeft: 4, cookedOn: '2026-10-16' });
    expect(sambal).not.toHaveProperty('cookedGrams');
    const amount = (name: string) => within(screen.getByRole('group', { name: `${name} on your plate` })).getByRole('status').textContent;
    await screen.findByRole('group', { name: 'Sambal sotong on your plate' }, SLOW);
    expect(amount('Chicken curry')).toBe('1 serving');
    expect(amount('Sambal sotong')).toBe('1 serving');
    expect(amount('Kari ayam')).toBe('None');

    // Plus something else, from the item search.
    await user.click(screen.getByRole('button', { name: 'Add something else' }));
    const search = await findDialog('Add something else');
    await user.type(within(search).getByRole('searchbox', { name: 'Search food' }), 'telur');
    const results = await within(search).findByRole('list', { name: 'Results' }, SLOW);
    await user.click(within(results).getAllByRole('button')[0] as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), SLOW);

    const before = await mealIds();
    await user.click(screen.getByRole('button', { name: 'Save meal' }));
    await findHero(/left today\.|over today\./);
    expect(address(app)).toBe('/');
    const [meal, ...more] = await newMeals(before);
    expect(more).toEqual([]);
    expect(meal?.items).toHaveLength(3);
    expect(Object.fromEntries(potLinksOf(meal as MealLog).map((l) => [l.potId, l.servings]))).toEqual({ [curry.id]: 1, [sambal.id]: 1 });
    expect(await servingsLeft(curry.id)).toBe(6);
    expect(await servingsLeft(sambal.id)).toBe(3);
    expect(await servingsLeft(KARI)).toBe(3);

    // Undo removes the meal and gives both pots their serving back.
    await user.click(await button('Undo'));
    await waitFor(async () => expect(await newMeals(before)).toEqual([]), SLOW);
    expect(await servingsLeft(curry.id)).toBe(7);
    expect(await servingsLeft(sambal.id)).toBe(4);
    expect(await findHero(/^570 kcal left today\./)).toBeInTheDocument();
    expect(await db.cooks.count()).toBe(0);
  });

  it('saves the only dish onto its pot, Back lands on Today, then serves it, and cooks it again from the new photo', async () => {
    const app = startApp('/');
    const { user } = app;
    await findHero(/^570 kcal left today\./);

    // Log › Pot › New pot is the same cooking screen.
    const sheet = await openLogSheet(app);
    await user.click(await within(sheet).findByRole('button', { name: 'Pot' }, SLOW));
    await user.click(within(await findDialog('Pots in the fridge')).getByRole('button', { name: 'New pot' }));
    const cookId = await cookIdOf(app);
    await rename(app, 'Kari ayam kentang');
    await typeIt(app, '1 ekor ayam, 1 tin santan, 3 kentang, 4 sudu minyak, rempah kari, bawang');
    await user.click(await button('Done cooking'));
    // The oil typed is shown, so the check asks for more only: nothing is counted twice.
    const oil = await screen.findByRole('group', { name: /Any more\?/ }, SLOW);
    await user.click(within(oil).getByRole('button', { name: 'No more' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Photograph the pot' })).toBeEnabled(), SLOW);
    shoot('Photo of the pot');
    (await aiCall(0, 'pot')).answer(potRead({ cookedGrams: { low: 1900, likely: 2000, high: 2100 } }));
    await heading('Servings in the pot', 2);
    await user.click(screen.getByRole('button', { name: 'Save to fridge' }));

    expect(await screen.findByText(/^Pot saved · ~[\d,]+ kcal a serving$/, {}, SLOW)).toBeInTheDocument();
    await heading('Kari ayam kentang');
    const saved = await onlyPot('Kari ayam kentang');
    expect(saved.servings).toBe(8);
    expect(address(app)).toBe(`/more/pots/${saved.id}`);
    expect(await db.cooks.get(cookId)).toBeUndefined();

    // Back never lands on the dish that has gone: it was where the Log sheet was.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await findHero(/^570 kcal left today\./)).toBeInTheDocument();
    await waitFor(() => expect(address(app)).toBe('/'));

    // Log › Pot › 1 serving, with Undo.
    const again = await openLogSheet(app);
    await user.click(await within(again).findByRole('button', { name: 'Pot' }, SLOW));
    const fridge = await findDialog('Pots in the fridge');
    expect(within(fridge).getByRole('button', { name: 'Make my plate' })).toBeInTheDocument();
    await user.click(within(fridge).getByRole('button', { name: 'Log 1 serving of Kari ayam kentang' }));
    const toast = await screen.findByText(/^Saved · ~[\d,]+ kcal · 7 left$/, {}, SLOW);
    await user.hover(toast);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect(await servingsLeft(saved.id)).toBe(8), SLOW);

    // Cook again from the pot: the saved rows and weights, nothing answered.
    await app.router.navigate(`/more/pots/${saved.id}`);
    await user.click(await button('Cook again'));
    const nextId = await cookIdOf(app, cookId);
    await heading('Kari ayam kentang');
    expect(screen.getByText("Cooking this recipe again. Change what's different.")).toBeInTheDocument();
    const copy = await db.cooks.get(nextId);
    expect(copy?.ingredients.map((r) => [r.name, r.amount, r.grams])).toEqual(saved.ingredients.map((r) => [r.name, r.amount, r.grams]));
    expect(copy?.oilTbsp).toBeUndefined();
    expect(copy?.servings).toBeUndefined();
    await user.click(await button('Done cooking'));
    await user.click(within(await screen.findByRole('group', { name: /Any more\?/ }, SLOW)).getByRole('button', { name: 'No more' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Photograph the pot' })).toBeEnabled(), SLOW);
    shoot('Photo of the pot');
    // Less came out this time: the photo, not the old recipe, sets the servings.
    (await aiCall(1, 'pot')).answer(potRead({ cookedGrams: { low: 1400, likely: 1500, high: 1600 } }));
    await heading('Servings in the pot', 2);
    expect(within(screen.getByRole('group', { name: 'Servings' })).getByRole('status')).toHaveTextContent('about 6 servings');

    // Make my plate straight from here; Back from it doesn't walk onto the saved dish either.
    await user.click(screen.getByRole('button', { name: 'Make my plate' }));
    await heading('Make my plate');
    await waitFor(async () => expect(await potsByName('Kari ayam kentang')).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(address(app)).toBe(`/more/pots/${saved.id}`), SLOW);
    expect(screen.queryByText("This dish isn't here")).toBeNull();
  });

  it('keeps every photo, row and answer when the app is closed mid-cook and opened at the same address', async () => {
    const app = startApp('/');
    await findHero(/^570 kcal left today\./);
    await startCooking(app, 'Cook a meal');
    const cookId = await cookIdOf(app);
    await rename(app, 'Dhal');
    await button('Snap for Dhal');
    shoot('Ingredient photo');
    (await aiCall(0, 'ingredient')).answer({ foods: [food('Toor dhal', { gramsSeen: 200, group: 'driedLegume' })] });
    await row('Toor dhal');
    await app.user.click(await button('Done cooking'));
    await answerOil(app, '1 tbsp');
    await app.user.click(within(screen.getByRole('group', { name: 'Water added' })).getByRole('button', { name: 'More' }));
    await app.user.click(screen.getByRole('button', { name: 'Back to ingredients' }));
    await heading('Dhal');
    shoot('Ingredient photo');
    await row('Photo 2: Reading');
    await aiCall(1, 'ingredient');
    const before = await db.cooks.get(cookId);
    const photos = await db.cookPhotos.where('cookId').equals(cookId).primaryKeys();
    expect(photos).toHaveLength(2);

    // The app is closed with a photo half read.
    cleanup();
    await resetCookQueueForTests();
    resetUiState();

    const reopened = startApp(`/cook/${cookId}`);
    await heading('Dhal');
    await row('Toor dhal');
    // The photo left "reading" waits again and is sent once more.
    await row('Photo 2: Reading');
    const resent = await aiCall(2, 'ingredient');
    expect(await db.cooks.get(cookId)).toMatchObject({ oilTbsp: 1, water: 'more', ingredients: before?.ingredients });
    expect((await db.cookPhotos.where('cookId').equals(cookId).primaryKeys()).sort()).toEqual([...photos].sort());
    resent.answer({ foods: [food('Tomato', { gramsSeen: 150, group: 'otherVeg' })] });
    await row('Tomato');

    // The step is in the address, and the answers come back chosen. The Log sheet leads back too.
    await reopened.router.navigate(`/cook/${cookId}?step=check`);
    const oil = await screen.findByRole('group', { name: /^Cooking oil or ghee/ }, SLOW);
    expect(within(oil).getByRole('button', { name: '1 tbsp' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByRole('group', { name: 'Water added' })).getByRole('button', { name: 'More' })).toHaveAttribute('aria-pressed', 'true');
    await reopened.router.navigate('/');
    await startCooking(reopened, 'Continue cooking · Dhal');
    await waitFor(() => expect(address(reopened)).toBe(`/cook/${cookId}`), SLOW);
  });

  it('a three-pot plate keeps all three pots right through Edit, Log again and Delete, and a Usual carries no links', async () => {
    const pot = (name: string, kcal: number) =>
      createPot({ name, recipeText: '', ingredients: [{ id: name, name, amount: '1', macros: { kcal, proteinG: 10, carbsG: 20, fatG: 5 }, source: 'catalogue' }], servings: 4 });
    const nasi = await pot('Nasi putih', 800);
    const sayur = await pot('Sayur lodeh', 600);
    const all = async () => [await servingsLeft(KARI), await servingsLeft(nasi.id), await servingsLeft(sayur.id)];

    const app = startApp('/log/pots');
    const { user } = app;
    await screen.findByRole('group', { name: 'Sayur lodeh on your plate' }, SLOW);
    await user.click(screen.getByRole('button', { name: 'More Kari ayam' }));
    const before = await mealIds();
    await user.click(screen.getByRole('button', { name: 'Save meal' }));
    await waitFor(async () => expect(await newMeals(before)).toHaveLength(1), SLOW);
    const [meal] = (await newMeals(before)) as [MealLog];
    expect(meal.items).toHaveLength(3);
    expect(await all()).toEqual([2.5, 3, 3]);
    await waitFor(() => expect(address(app)).toBe('/'), SLOW);

    // Edit on the real review screen: removing an item returns that pot's serving.
    await app.router.navigate(`/diary/entry/${meal.id}`);
    await user.click(await button('Edit entry'));
    await user.click(await button('More for Sayur lodeh'));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }, SLOW));
    await user.click(await button('Save'));
    await waitFor(async () => expect(await all()).toEqual([2.5, 3, 4]), SLOW);

    // Log again takes each remaining item's servings once more.
    await user.click(await button('Duplicate'));
    await waitFor(async () => expect(await all()).toEqual([2, 2, 4]), SLOW);

    // A Usual from it carries no pot links.
    await user.click(await button('Save as Usual'));
    await waitFor(async () => {
      const usual = (await db.usuals.toArray()).find((u) => u.items.some((i) => i.name === 'Nasi putih'));
      expect(usual?.items).toHaveLength(2);
      expect(usual?.items.some((i) => 'fromPot' in i)).toBe(false);
    }, SLOW);

    // Delete returns both items' servings.
    await user.click(await button('Delete entry'));
    await user.click(within(await screen.findByRole('alertdialog', { name: 'Delete this entry?' }, SLOW)).getByRole('button', { name: 'Delete' }));
    await waitFor(async () => expect(await all()).toEqual([2.5, 3, 4]), SLOW);
  });
});
