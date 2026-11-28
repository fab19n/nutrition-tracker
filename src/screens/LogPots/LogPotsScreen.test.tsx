import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLocation, type InitialEntry } from 'react-router';
import { createCook, renameCook } from '@/cook/actions';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { createPot } from '@/db/pots';
import { DEMO_IDS } from '@/db/seed/demo';
import { fmtRange } from '@/domain/format';
import { mealMacros, mealRange } from '@/domain/meal';
import type { MealLog, Pot, PotIngredient } from '@/domain/types';
import { SAVED_OFFLINE_TOAST } from '@/screens/Log/ReviewScreen';
import { resetUiState, useUiStore } from '@/state/ui';
import { setOnline } from '@/test/network';
import LogPotsScreen from './LogPotsScreen';

/** The demo's pot: cooked on Wednesday, 3 of 8 left, ~500 kcal a serving. */
const KARI = DEMO_IDS.pots.kariAyam;
/** Demo mode's today. */
const TODAY = '2026-10-16';
const SLOW = { timeout: 4000 };
const THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

const ingredient = (name: string, kcal: number): PotIngredient => ({
  id: name,
  name,
  amount: '1',
  macros: { kcal, proteinG: 10, carbsG: 20, fatG: 5 },
  source: 'catalogue',
});

/** A pot cooked today: 4 servings of ~200 kcal. */
function riceToday(extra: Partial<Parameters<typeof createPot>[0]> = {}): Promise<Pot> {
  return createPot({ name: 'Nasi putih', recipeText: '', ingredients: [ingredient('Beras', 800)], servings: 4, ...extra });
}

function Probe({ name }: { name: string }) {
  const location = useLocation();
  return (
    <h1>
      {name} at {location.pathname}
    </h1>
  );
}

function renderPlate(...entries: InitialEntry[]) {
  const initial = entries.length > 0 ? entries : ['/log/pots'];
  const router = createMemoryRouter(
    [
      { path: '/', element: <Probe name="Today" /> },
      { path: '/more/pots', element: <Probe name="Pots" /> },
      { path: '/cook/:cookId', element: <Probe name="Cooking" /> },
      { path: '/log/pots', element: <LogPotsScreen /> },
    ],
    { initialEntries: initial, initialIndex: initial.length - 1 },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const onPlate = (name: string) => screen.getByRole('group', { name: `${name} on your plate` });
const amount = (name: string) => within(onPlate(name)).getByRole('status').textContent;
const more = (name: string) => screen.getByRole('button', { name: `More ${name}` });
const less = (name: string) => screen.getByRole('button', { name: `Less ${name}` });
const saveButton = () => screen.getByRole('button', { name: 'Save meal' });
/** The floating total ("Best guess", the kcal and the likely range). */
const footer = () => saveButton().parentElement?.textContent ?? '';
const ready = (name: string) => screen.findByRole('group', { name: `${name} on your plate` }, SLOW);
const left = async (id: string) => (await db.pots.get(id))?.servingsLeft;

async function plateMeals(): Promise<MealLog[]> {
  return (await db.meals.where('logicalDay').equals(TODAY).toArray()).filter((m) => m.method === 'pot');
}

beforeEach(async () => {
  resetUiState();
  await resetAll();
  await loadDemoData();
});

afterEach(async () => {
  setOnline(true);
  await resetAll();
});

describe('Make my plate', () => {
  it('starts pots cooked today at 1 serving and older ones at none, with a live total', async () => {
    const user = userEvent.setup();
    await riceToday();
    renderPlate();
    expect(screen.getByRole('heading', { level: 1, name: 'Make my plate' })).toBeInTheDocument();
    await ready('Nasi putih');
    await ready('Kari ayam');

    expect(amount('Nasi putih')).toBe('1 serving');
    expect(amount('Kari ayam')).toBe('None');
    expect(screen.getByText('3 of 8 servings left · cooked Wed')).toBeInTheDocument();
    expect(screen.getByText('4 of 4 servings left · cooked today')).toBeInTheDocument();
    expect(screen.getByText('~500 kcal a serving')).toBeInTheDocument();
    expect(screen.getByText('Not on your plate')).toBeInTheDocument();
    expect(footer()).toContain('Best guess200 kcal');
    expect(less('Kari ayam')).toBeDisabled();

    await user.click(more('Kari ayam'));
    expect(amount('Kari ayam')).toBe('½ serving');
    expect(footer()).toContain('Best guess450 kcal');
    await user.click(less('Nasi putih'));
    await user.click(less('Nasi putih'));
    expect(amount('Nasi putih')).toBe('None');
    expect(footer()).toContain('Best guess250 kcal');
  });

  it('takes nothing by itself from today’s pot on a meal dated last night', async () => {
    await riceToday();
    // 8pm on Thu 15 Oct in Kuala Lumpur.
    renderPlate({ pathname: '/log/pots', state: { eatenAt: '2026-10-15T12:00:00.000Z' } });
    await ready('Nasi putih');
    expect(amount('Nasi putih')).toBe('None');
    expect(saveButton()).toBeDisabled();
  });

  it('starts a pot passed in as just saved at 1, even one cooked before today', async () => {
    renderPlate({ pathname: '/log/pots', state: { savedPotId: KARI } });
    await ready('Kari ayam');
    expect(amount('Kari ayam')).toBe('1 serving');
    expect(footer()).toContain('Best guess500 kcal');
  });

  it('shows the way back to the other dishes after saving one, and only then', async () => {
    const user = userEvent.setup();
    const cook = await createCook();
    await renameCook(cook.id, 'Sambal sotong');
    const first = renderPlate();
    await ready('Kari ayam');
    // Opened from the Pot sheet or More: nothing was just saved, so no cooking links.
    expect(screen.queryByRole('button', { name: /^Continue cooking/ })).toBeNull();
    first.dispose();
    cleanup();

    const router = renderPlate({ pathname: '/log/pots', state: { savedPotId: KARI } });
    await user.click(await screen.findByRole('button', { name: 'Continue cooking · Sambal sotong' }, SLOW));
    expect(router.state.location.pathname).toBe(`/cook/${cook.id}`);
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('lists only pots with servings that have not cleared', async () => {
    const eaten = await riceToday({ name: 'Habis' });
    await db.pots.update(eaten.id, { servingsLeft: 0 });
    const old = await riceToday({ name: 'Basi' });
    await db.pots.update(old.id, { cookedOn: '2026-10-11', expiresOn: '2026-10-15' });
    renderPlate();
    await ready('Kari ayam');
    expect(screen.queryByText('Habis')).not.toBeInTheDocument();
    expect(screen.queryByText('Basi')).not.toBeInTheDocument();
  });

  it('steps in halves and never past what is left, whole half or not', async () => {
    const user = userEvent.setup();
    await db.pots.update(KARI, { servingsLeft: 1.3 });
    renderPlate();
    await ready('Kari ayam');
    for (const expected of ['½ serving', '1 serving', '1.3 servings']) {
      await user.click(more('Kari ayam'));
      expect(amount('Kari ayam')).toBe(expected);
    }
    expect(more('Kari ayam')).toBeDisabled();
    await user.click(less('Kari ayam'));
    expect(amount('Kari ayam')).toBe('1 serving');
  });

  it('starts a pot with half a serving left at that half', async () => {
    const rice = await riceToday();
    await db.pots.update(rice.id, { servingsLeft: 0.5 });
    renderPlate();
    await ready('Nasi putih');
    expect(amount('Nasi putih')).toBe('½ serving');
    expect(more('Nasi putih')).toBeDisabled();
  });

  it('saves one meal at Home from two pots and an extra, then Undo gives everything back', async () => {
    const user = userEvent.setup();
    const rice = await riceToday();
    const router = renderPlate();
    await ready('Nasi putih');
    await ready('Kari ayam');
    await user.click(more('Kari ayam'));
    await user.click(more('Kari ayam'));

    await user.click(screen.getByRole('button', { name: 'Add something else' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add something else' });
    await user.type(within(sheet).getByRole('searchbox', { name: 'Search food' }), 'teh o ais');
    await user.click(within(sheet).getAllByRole('button', { name: /^Teh o ais/ })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // Focus comes back to the button that opened the search.
    expect(screen.getByRole('button', { name: 'Add something else' })).toHaveFocus();
    expect(footer()).toContain('Best guess760 kcal');
    const shownRange = footer();

    const before = await db.meals.count();
    await user.click(saveButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(await db.meals.count()).toBe(before + 1);

    const [meal] = await plateMeals();
    expect(meal?.placeId).toBe(DEMO_IDS.places.home);
    expect(meal?.items.map((i) => [i.fromPot?.potId, i.quantity])).toEqual(
      expect.arrayContaining([
        [KARI, 1],
        [rice.id, 1],
        [undefined, 1],
      ]),
    );
    expect(meal?.items).toHaveLength(3);
    // The range on screen is the one the saved meal has.
    expect(shownRange).toContain(`likely ${fmtRange(mealRange(meal!))}`);
    expect(await left(KARI)).toBe(2);
    expect(await left(rice.id)).toBe(3);

    const toast = useUiStore.getState().toast;
    expect(toast?.message).toBe(`Saved · ~${Math.round(mealMacros(meal!).kcal / 10) * 10} kcal`);
    toast?.undo?.();
    await expect.poll(() => db.meals.count()).toBe(before);
    expect(await left(KARI)).toBe(3);
    expect(await left(rice.id)).toBe(4);
  });

  it('saves once on a double tap', async () => {
    const rice = await riceToday();
    const router = renderPlate();
    await ready('Nasi putih');
    const before = await db.meals.count();
    const button = saveButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    await expect.poll(() => left(rice.id)).toBe(3);
    expect(await db.meals.count()).toBe(before + 1);
  });

  it('says an offline save will sync later', async () => {
    const user = userEvent.setup();
    await riceToday();
    const router = renderPlate();
    await ready('Nasi putih');
    setOnline(false);
    await user.click(saveButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(useUiStore.getState().toast?.message).toBe(SAVED_OFFLINE_TOAST);
  });

  it('keeps the time and slot picked in the Log sheet, and says so', async () => {
    const user = userEvent.setup();
    await riceToday();
    // 9pm in Kuala Lumpur the night before.
    const eatenAt = '2026-10-15T13:00:00.000Z';
    const router = renderPlate({ pathname: '/log/pots', state: { eatenAt, slot: 'supper', savedPotId: KARI } });
    await ready('Kari ayam');
    expect(screen.getByText('Supper · Yesterday 9:00pm')).toBeInTheDocument();
    await user.click(saveButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    const meals = await db.meals.where('logicalDay').equals('2026-10-15').toArray();
    expect(meals.find((m) => m.eatenAt === eatenAt)).toMatchObject({ slot: 'supper', method: 'pot' });
  });

  it('has nothing to save until something is on the plate', async () => {
    const user = userEvent.setup();
    renderPlate();
    await ready('Kari ayam');
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('Nothing on your plate yet. Tap + on a pot.')).toBeInTheDocument();
    await user.click(more('Kari ayam'));
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByText('Nothing on your plate yet. Tap + on a pot.')).not.toBeInTheDocument();
  });

  it('changes how much of an extra you had, and removes it with Undo', async () => {
    const user = userEvent.setup();
    renderPlate();
    await ready('Kari ayam');
    await user.click(screen.getByRole('button', { name: 'Add something else' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add something else' });
    await user.type(within(sheet).getByRole('searchbox', { name: 'Search food' }), 'teh o ais');
    await user.click(within(sheet).getAllByRole('button', { name: /^Teh o ais/ })[0]!);

    const remove = await screen.findByRole('button', { name: /^Remove Teh o ais/ });
    const name = (remove.getAttribute('aria-label') ?? '').replace(/^Remove /, '');
    expect(amount(name)).toBe('×1');
    expect(footer()).toContain('Best guess60 kcal');
    await user.click(more(name));
    await user.click(more(name));
    expect(amount(name)).toBe('×2');
    expect(footer()).toContain('Best guess120 kcal');
    for (let i = 0; i < 3; i += 1) await user.click(less(name));
    expect(amount(name)).toBe('×0.5');
    expect(less(name)).toBeDisabled();

    await user.click(screen.getByRole('button', { name: `Remove ${name}` }));
    expect(screen.queryByRole('group', { name: `${name} on your plate` })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add something else' })).toHaveFocus();
    expect(saveButton()).toBeDisabled();
    const toast = useUiStore.getState().toast;
    expect(toast?.message).toMatch(/^Removed Teh o ais/);
    toast?.undo?.();
    await ready(name);
    expect(amount(name)).toBe('×0.5');
  });

  it('lets someone else have some, with no meal for you, and Undo', async () => {
    const user = userEvent.setup();
    renderPlate();
    await ready('Kari ayam');
    await user.click(more('Kari ayam'));
    await user.click(more('Kari ayam'));
    const before = await db.meals.count();

    await user.click(screen.getByRole('button', { name: 'Someone else had ½ serving of Kari ayam' }));
    expect(await screen.findByText('2½ of 8 servings left · cooked Wed', {}, SLOW)).toBeInTheDocument();
    expect(useUiStore.getState().toast?.message).toBe('Someone else had ½ · 2½ left');
    expect(await db.meals.count()).toBe(before);
    expect(amount('Kari ayam')).toBe('1 serving');

    useUiStore.getState().toast?.undo?.();
    expect(await screen.findByText('3 of 8 servings left · cooked Wed', {}, SLOW)).toBeInTheDocument();
    expect(await left(KARI)).toBe(3);
  });

  it('keeps your amount within what is left, and gets the pot back with Undo once it is all gone', async () => {
    const user = userEvent.setup();
    await riceToday();
    await db.pots.update(KARI, { servingsLeft: 1.5 });
    renderPlate();
    await ready('Kari ayam');
    for (let i = 0; i < 3; i += 1) await user.click(more('Kari ayam'));
    expect(amount('Kari ayam')).toBe('1½ servings');

    await user.click(screen.getByRole('button', { name: 'Someone else had 1 serving of Kari ayam' }));
    await expect.poll(() => amount('Kari ayam'), SLOW).toBe('½ serving');
    // Only half a serving left: − 1 waits.
    expect(screen.getByRole('button', { name: 'Someone else had 1 serving of Kari ayam' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Someone else had ½ serving of Kari ayam' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Kari ayam on your plate' })).not.toBeInTheDocument(), SLOW);
    expect(useUiStore.getState().toast?.message).toBe('Someone else had ½ · none left');
    useUiStore.getState().toast?.undo?.();
    await ready('Kari ayam');
    expect(amount('Kari ayam')).toBe('½ serving');
  });

  it('takes one share on a double tap', async () => {
    renderPlate();
    await ready('Kari ayam');
    const button = screen.getByRole('button', { name: 'Someone else had ½ serving of Kari ayam' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('2½ of 8 servings left · cooked Wed', {}, SLOW)).toBeInTheDocument();
    expect(await left(KARI)).toBe(2.5);
  });

  it("shows a pot's picture when it has one", async () => {
    await riceToday({ thumb: THUMB });
    renderPlate();
    await ready('Nasi putih');
    expect(document.querySelector('img')).toHaveAttribute('src', THUMB);
  });

  it('invites you to cook when no pot has servings', async () => {
    const user = userEvent.setup();
    await db.pots.update(KARI, { servingsLeft: 0 });
    const router = renderPlate();
    expect(await screen.findByRole('heading', { name: 'No pots with servings left' }, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save meal' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cook a meal' }));
    expect(router.state.location.pathname).toBe('/cook/new');
  });

  it('goes back the way it came, or to Today without history', async () => {
    const user = userEvent.setup();
    const router = renderPlate('/log/pots');
    await user.click(screen.getByRole('button', { name: 'Back to Today' }));
    expect(router.state.location.pathname).toBe('/');
    await router.navigate('/more/pots');
    await router.navigate('/log/pots');
    await user.click(await screen.findByRole('button', { name: 'Back' }));
    await expect.poll(() => router.state.location.pathname).toBe('/more/pots');
  });
});
