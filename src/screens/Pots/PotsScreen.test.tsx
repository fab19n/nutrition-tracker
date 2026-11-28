import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { addTypedRows, createCook, renameCook } from '@/cook/actions';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { createPot } from '@/db/pots';
import { DEMO_IDS } from '@/db/seed/demo';
import { mealMacros } from '@/domain/meal';
import { splitRecipe } from '@/estimate/recipe';
import { resetUiState, useUiStore } from '@/state/ui';
import { SLOW, renderPots } from './testRouter';

const KARI_AYAM = DEMO_IDS.pots.kariAyam;
const TODAY = '2026-10-16';

/** The PotCard of a pot (Saved recipes has a row with the same name). */
function card(name: string): HTMLElement {
  const found = screen.getByRole('button', { name: `Log 1 serving of ${name}` }).closest('li');
  if (!found) throw new Error(`No card for ${name}`);
  return found;
}

beforeEach(async () => {
  resetUiState();
  await resetAll();
  await loadDemoData();
});

afterEach(async () => {
  await resetAll();
});

describe('PotsScreen (S26)', () => {
  it('shows the kari ayam pot: 3 of 8 left, ~500 a serving, clears Sunday', async () => {
    renderPots('/more/pots');
    expect(screen.getByRole('heading', { level: 1, name: 'Pots' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 2, name: 'Active pots' }, SLOW)).toBeInTheDocument();

    await screen.findByRole('button', { name: 'Log 1 serving of Kari ayam' }, SLOW);
    const pot = within(card('Kari ayam'));
    expect(pot.getByRole('heading', { level: 3, name: 'Kari ayam' })).toBeInTheDocument();
    expect(pot.getByText('3 of 8 servings left')).toBeInTheDocument();
    expect(pot.getByText('~500 kcal')).toBeInTheDocument();
    expect(pot.getByText('Clears Sunday')).toBeInTheDocument();
    expect(pot.getByRole('button', { name: 'Log 1 serving of Kari ayam' })).toBeEnabled();

    expect(screen.getByRole('heading', { level: 2, name: 'Saved recipes' })).toBeInTheDocument();
    expect(screen.getByText('8 servings · ~500 kcal a serving · cooked Wed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cook Kari ayam again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New pot' })).toBeInTheDocument();
  });

  it('logs 1 serving as a meal, and Undo puts it back', async () => {
    const user = userEvent.setup();
    renderPots('/more/pots');
    const mealsBefore = await db.meals.count();
    await user.click(await screen.findByRole('button', { name: 'Log 1 serving of Kari ayam' }, SLOW));

    await expect.poll(() => db.meals.count()).toBe(mealsBefore + 1);
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(2);
    const meal = (await db.meals.where('logicalDay').equals(TODAY).toArray()).find((m) => m.method === 'pot');
    expect(meal).toMatchObject({ name: 'Kari ayam', placeId: DEMO_IDS.places.home });
    expect(Math.round(mealMacros(meal!).kcal / 10) * 10).toBe(500);

    const toast = useUiStore.getState().toast;
    expect(toast?.message).toBe('Saved · ~500 kcal · 2 left');
    expect(await screen.findByText('2 of 8 servings left', {}, SLOW)).toBeInTheDocument();

    toast?.undo?.();
    await expect.poll(async () => (await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(3);
    expect(await db.meals.count()).toBe(mealsBefore);
    expect(await screen.findByText('3 of 8 servings left', {}, SLOW)).toBeInTheDocument();
  });

  it('logs one serving on a double tap', async () => {
    renderPots('/more/pots');
    const log = await screen.findByRole('button', { name: 'Log 1 serving of Kari ayam' }, SLOW);
    fireEvent.click(log);
    fireEvent.click(log);
    await expect.poll(async () => (await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(2);
    expect(await screen.findByText('2 of 8 servings left', {}, SLOW)).toBeInTheDocument();
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(2);
  });

  it('opens a pot from its card', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more/pots');
    await user.click(await screen.findByRole('button', { name: 'Kari ayam' }, SLOW));
    expect(router.state.location.pathname).toBe(`/more/pots/${KARI_AYAM}`);
  });

  it('cooks a saved recipe again and starts a new pot', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more/pots');
    await user.click(await screen.findByRole('button', { name: 'Cook Kari ayam again' }, SLOW));
    expect(router.state.location.pathname).toBe('/cook/new');
    expect(router.state.location.search).toBe(`?recipe=${KARI_AYAM}`);

    await router.navigate('/more/pots');
    await user.click(await screen.findByRole('button', { name: 'New pot' }, SLOW));
    expect(router.state.location.pathname).toBe('/cook/new');
    expect(router.state.location.search).toBe('');
  });

  it('lists the dishes still cooking, each with the day it started and a way back', async () => {
    const user = userEvent.setup();
    const curry = await createCook();
    await addTypedRows(curry.id, '1 ekor ayam, 1 tin santan');
    await renameCook(curry.id, 'Chicken curry');
    await db.cooks.update(curry.id, { startedAt: '2026-10-14T04:00:00.000Z', updatedAt: '2026-10-14T04:00:00.000Z' });
    const dhal = await createCook();
    await renameCook(dhal.id, 'Dhal');
    // A blank one isn't a dish yet.
    await createCook();
    const router = renderPots('/more/pots');

    const list = await screen.findByRole('list', { name: 'Cooking now' }, SLOW);
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Started Wed · 2 ingredients')).toBeInTheDocument();
    expect(within(list).getByText('Started today · no ingredients yet')).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Continue cooking Chicken curry' }));
    expect(router.state.location.pathname).toBe(`/cook/${curry.id}`);
  });

  it('shows a dish still cooking even before there is any pot', async () => {
    await db.pots.clear();
    const cook = await createCook();
    await addTypedRows(cook.id, '3 kentang');
    renderPots('/more/pots');
    expect(await screen.findByRole('button', { name: `Continue cooking ${cook.name}` }, SLOW)).toBeInTheDocument();
    expect(screen.getByText('Started today · 1 ingredient')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Cooked a big pot?' })).not.toBeInTheDocument();
    expect(screen.getByText('Nothing in the fridge right now.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New pot' })).toBeInTheDocument();
  });

  it('offers Make my plate once two pots have servings', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more/pots');
    await screen.findByRole('button', { name: 'Log 1 serving of Kari ayam' }, SLOW);
    expect(screen.queryByRole('button', { name: 'Make my plate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Cooking now' })).not.toBeInTheDocument();

    await createPot({
      name: 'Nasi putih',
      recipeText: '',
      ingredients: splitRecipe('2 cawan beras'),
      servings: 4,
      cookedGrams: 1200,
      thumb: 'data:image/jpeg;base64,/9j/4AAQ',
    });
    await user.click(await screen.findByRole('button', { name: 'Make my plate' }, SLOW));
    expect(router.state.location.pathname).toBe('/log/pots');

    // A pot with a picture shows it on its card.
    await router.navigate('/more/pots');
    await screen.findByRole('button', { name: 'Log 1 serving of Nasi putih' }, SLOW);
    expect(card('Nasi putih').querySelector('img')).toHaveAttribute('src', 'data:image/jpeg;base64,/9j/4AAQ');
    expect(card('Kari ayam').querySelector('img')).toBeNull();
  });

  it('shows a pot on its last day as clearing today', async () => {
    await db.pots.update(KARI_AYAM, { expiresOn: TODAY });
    renderPots('/more/pots');
    expect(await screen.findByText('Clears today', {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByText('Clears Sunday')).not.toBeInTheDocument();
  });

  it('keeps saved recipes when nothing is in the fridge', async () => {
    await db.pots.update(KARI_AYAM, { servingsLeft: 0 });
    renderPots('/more/pots');
    expect(await screen.findByText(/^Nothing in the fridge right now/, {}, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Log/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cook Kari ayam again' })).toBeInTheDocument();
  });

  it('invites a first pot when there are none', async () => {
    const user = userEvent.setup();
    await db.pots.clear();
    const router = renderPots('/more/pots');
    expect(await screen.findByRole('heading', { name: 'Cooked a big pot?' }, SLOW)).toBeInTheDocument();
    expect(screen.getByText('Photograph or type what goes in, then log servings in one tap.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Active pots' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New pot' }));
    expect(router.state.location.pathname).toBe('/cook/new');
  });

  it('goes back to More', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more/pots');
    await user.click(screen.getByRole('button', { name: 'Back to More' }));
    expect(router.state.location.pathname).toBe('/more');
  });

  it('goes back the way it came', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more', '/more/pots');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await expect.poll(() => router.state.location.pathname).toBe('/more');
  });
});
