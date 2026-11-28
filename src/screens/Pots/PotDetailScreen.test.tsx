import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { createPot } from '@/db/pots';
import { DEMO_IDS } from '@/db/seed/demo';
import { mealMacros } from '@/domain/meal';
import type { PotIngredient } from '@/domain/types';
import { weighedMacros, weightText } from '@/estimate/recipe';
import { resetUiState, useUiStore } from '@/state/ui';
import { SLOW, renderPots } from './testRouter';

const KARI_AYAM = DEMO_IDS.pots.kariAyam;
const PATH = `/more/pots/${KARI_AYAM}`;
const TODAY = '2026-10-16';

/** The large "3 of 8 left". */
function hero(): HTMLElement {
  const found = document.querySelector<HTMLElement>('p.t-hero-sheet');
  if (!found) throw new Error('No hero number');
  return found;
}

async function potMeals() {
  return (await db.meals.where('logicalDay').equals(TODAY).toArray()).filter((m) => m.method === 'pot');
}

beforeEach(async () => {
  resetUiState();
  await resetAll();
  await loadDemoData();
});

afterEach(async () => {
  await resetAll();
});

describe('PotDetailScreen (S28)', () => {
  it('shows 3 of 8 left, ~500 a serving, the ingredients and when it clears', async () => {
    renderPots('/more/pots', PATH);
    expect(await screen.findByRole('heading', { level: 1, name: 'Kari ayam' }, SLOW)).toBeInTheDocument();
    expect(hero()).toHaveTextContent('3 of 8 left');
    expect(screen.getByText('~500 kcal')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Log 1 serving' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Log ½ serving' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Log 2 servings' })).toBeEnabled();

    expect(screen.getByRole('heading', { level: 2, name: 'Ingredients' })).toBeInTheDocument();
    for (const [name, kcal] of [
      ['Ayam', '~2,150'],
      ['Santan', '~800'],
      ['Kentang', '~350'],
      ['Rempah and bawang', '~250'],
      ['Cooking oil', '~480'],
    ] as const) {
      expect(screen.getByText(name).closest('li')).toHaveTextContent(kcal);
    }
    // Read-only: no edit or remove, no oil chips.
    expect(screen.queryByRole('button', { name: /^Edit / })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /amount$/ })).not.toBeInTheDocument();
    expect(screen.getByText('Whole pot ~4,030 kcal · 8 servings')).toBeInTheDocument();
    expect(screen.getByText('Clears Sunday')).toBeInTheDocument();
    expect(screen.getByText('· cooked Wed 14 Oct')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cook again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete pot' })).toBeInTheDocument();
  });

  it('logs 1 serving and Undo restores it', async () => {
    const user = userEvent.setup();
    renderPots(PATH);
    await user.click(await screen.findByRole('button', { name: 'Log 1 serving' }, SLOW));
    await expect.poll(async () => (await potMeals()).length).toBe(1);
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(2);
    await expect.poll(() => hero().textContent).toBe('2 of 8 left');

    const toast = useUiStore.getState().toast;
    expect(toast?.message).toBe('Saved · ~500 kcal · 2 left');
    toast?.undo?.();
    await expect.poll(async () => (await potMeals()).length).toBe(0);
    await expect.poll(() => hero().textContent).toBe('3 of 8 left');
  });

  it('logs half a serving', async () => {
    const user = userEvent.setup();
    renderPots(PATH);
    await user.click(await screen.findByRole('button', { name: 'Log ½ serving' }, SLOW));
    await expect.poll(async () => (await potMeals()).length).toBe(1);
    const [meal] = await potMeals();
    expect(meal?.items[0]?.quantity).toBe(0.5);
    expect(Math.round(mealMacros(meal!).kcal / 10) * 10).toBe(250);
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(2.5);
    await expect.poll(() => hero().textContent).toBe('2½ of 8 left');
    expect(useUiStore.getState().toast?.message).toBe('Saved · ~250 kcal · 2½ left');
  });

  it('logs 2 servings, then only offers what is left', async () => {
    const user = userEvent.setup();
    renderPots(PATH);
    await user.click(await screen.findByRole('button', { name: 'Log 2 servings' }, SLOW));
    await expect.poll(() => hero().textContent).toBe('1 of 8 left');
    expect(screen.getByRole('button', { name: 'Log 2 servings' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Log 1 serving' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Log 1 serving' }));

    // The last serving clears the pot.
    await expect.poll(() => document.querySelector('p.t-hero-sheet')?.textContent).toBe('Cleared');
    expect(screen.getByText(/^All 8 servings are gone/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Log/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Someone else had/ })).not.toBeInTheDocument();
    expect(useUiStore.getState().toast?.message).toBe('Saved · ~500 kcal · none left');
  });

  it('shows a pot past its 4 days as cleared, with Cook again', async () => {
    const user = userEvent.setup();
    await db.pots.update(KARI_AYAM, { expiresOn: '2026-10-15' });
    const router = renderPots(PATH);
    await expect.poll(() => document.querySelector('p.t-hero-sheet')?.textContent).toBe('Cleared');
    expect(screen.getByText('Cleared on Thu 15 Oct with 3 of 8 servings left. Pots keep for 4 days.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Log/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cook again' }));
    expect(router.state.location.pathname).toBe('/cook/new');
    expect(router.state.location.search).toBe(`?recipe=${KARI_AYAM}`);
    expect(screen.queryByRole('button', { name: /^Someone else had/ })).not.toBeInTheDocument();
  });

  it('lets someone else have ½ or 1 serving without logging a meal, with Undo', async () => {
    const user = userEvent.setup();
    renderPots(PATH);
    const group = await screen.findByRole('group', { name: 'Someone else had some' }, SLOW);
    expect(group).toHaveAccessibleDescription('Nothing goes in your diary');
    const mealsBefore = await db.meals.count();

    await user.click(screen.getByRole('button', { name: 'Someone else had ½ serving of Kari ayam' }));
    await expect.poll(() => hero().textContent).toBe('2½ of 8 left');
    expect(useUiStore.getState().toast?.message).toBe('Someone else had ½ · 2½ left');
    expect(await db.meals.count()).toBe(mealsBefore);

    useUiStore.getState().toast?.undo?.();
    await expect.poll(() => hero().textContent).toBe('3 of 8 left');

    await user.click(screen.getByRole('button', { name: 'Someone else had 1 serving of Kari ayam' }));
    await expect.poll(() => hero().textContent).toBe('2 of 8 left');
    expect(useUiStore.getState().toast?.message).toBe('Someone else had 1 · 2 left');
    expect(await db.meals.count()).toBe(mealsBefore);
    expect((await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(2);
  });

  it('can bring back a pot someone else finished', async () => {
    const user = userEvent.setup();
    await db.pots.update(KARI_AYAM, { servingsLeft: 0.5 });
    renderPots(PATH);
    expect(await screen.findByRole('button', { name: 'Someone else had 1 serving of Kari ayam' }, SLOW)).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Someone else had ½ serving of Kari ayam' }));
    await expect.poll(() => hero().textContent).toBe('Cleared');
    useUiStore.getState().toast?.undo?.();
    await expect.poll(() => hero().textContent).toBe('½ of 8 left');
  });

  it("shows a cooked pot's picture, cooked weight and grams a serving, with judged weights as about", async () => {
    const per100g = { kcal: 200, proteinG: 20, carbsG: 0, fatG: 13 };
    const row = (id: string, name: string, grams: number, gramsFrom: 'eye' | 'count' | 'typed' | 'label'): PotIngredient => ({
      id,
      name,
      amount: weightText(grams),
      macros: weighedMacros(per100g, grams),
      source: 'aiGuess',
      grams,
      per100g,
      gramsFrom,
      group: 'meat',
    });
    const pot = await createPot({
      name: 'Daging masak',
      recipeText: '',
      ingredients: [row('a', 'Daging', 850, 'eye'), row('b', 'Telur', 150, 'count'), row('c', 'Santan', 200, 'label'), row('d', 'Kentang', 300, 'typed')],
      servings: 6,
      cookedGrams: 1850,
      thumb: 'data:image/jpeg;base64,/9j/4AAQ',
    });
    renderPots(`/more/pots/${pot.id}`);

    expect(await screen.findByRole('img', { name: 'Daging masak in the pot' }, SLOW)).toHaveAttribute('src', 'data:image/jpeg;base64,/9j/4AAQ');
    expect(screen.getByText('Cooked weight about 1,850 g · about 308 g a serving')).toBeInTheDocument();
    expect(screen.getByText('about 850 g')).toBeInTheDocument();
    expect(screen.getByText('about 150 g')).toBeInTheDocument();
    expect(screen.getByText('200 g')).toBeInTheDocument();
    expect(screen.getByText('300 g')).toBeInTheDocument();
  });

  it('says nothing about weight or a picture for a pot without them', async () => {
    renderPots(PATH);
    await screen.findByRole('heading', { level: 1, name: 'Kari ayam' }, SLOW);
    expect(screen.queryByText(/^Cooked weight/)).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /in the pot$/ })).not.toBeInTheDocument();
  });

  it('says when it clears today', async () => {
    await db.pots.update(KARI_AYAM, { expiresOn: TODAY });
    renderPots(PATH);
    expect(await screen.findByText('Clears today', {}, SLOW)).toBeInTheDocument();
  });

  it('deletes after a confirm, with Undo', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more/pots', PATH);
    await user.click(await screen.findByRole('button', { name: 'Delete pot' }, SLOW));

    const dialog = screen.getByRole('alertdialog', { name: 'Delete this pot?' });
    expect(dialog).toHaveTextContent("Kari ayam, 3 of 8 servings left. Servings you've logged stay in your diary.");
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await db.pots.get(KARI_AYAM)).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Delete pot' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await expect.poll(() => db.pots.get(KARI_AYAM)).toBeUndefined();
    expect(router.state.location.pathname).toBe('/more/pots');

    const toast = useUiStore.getState().toast;
    expect(toast?.message).toBe('Pot deleted');
    toast?.undo?.();
    await expect.poll(async () => (await db.pots.get(KARI_AYAM))?.servingsLeft).toBe(3);
  });

  it('says so when the pot is not there', async () => {
    const user = userEvent.setup();
    const router = renderPots('/more/pots/pot-gone');
    expect(await screen.findByRole('heading', { name: "This pot isn't here" }, SLOW)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Pot' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open pots' }));
    expect(router.state.location.pathname).toBe('/more/pots');
  });

  it('goes back to Pots without history, and the way it came with it', async () => {
    const user = userEvent.setup();
    const router = renderPots(PATH);
    await user.click(await screen.findByRole('button', { name: 'Back to Pots' }, SLOW));
    expect(router.state.location.pathname).toBe('/more/pots');
    expect(router.state.historyAction).toBe('REPLACE');

    await screen.findByRole('heading', { level: 1, name: 'Pots' }, SLOW);
    await router.navigate('/more');
    await screen.findByText(/^More at/, {}, SLOW);
    await router.navigate(PATH);
    await screen.findByRole('heading', { level: 1, name: 'Kari ayam' }, SLOW);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await expect.poll(() => router.state.location.pathname).toBe('/more');
  });
});
