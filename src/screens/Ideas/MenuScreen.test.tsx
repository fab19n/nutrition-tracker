import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { PATHS } from '@/app/paths';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { byId } from '@/data/catalogue';
import type { PersonalItem } from '@/domain/types';
import { EstimateUnavailableError } from '@/estimate/errors';
import type { MenuDish, MenuRead } from '@/estimate/menuTypes';
import ReviewScreen from '@/screens/Log/ReviewScreen';
import { resetUiState, useUiStore } from '@/state/ui';
import IdeasScreen from './IdeasScreen';
import MenuScreen from './MenuScreen';
import { withYourCorrections } from './useMenuReader';

const { readMenu } = vi.hoisted(() => ({ readMenu: vi.fn() }));
vi.mock('@/estimate/menuClient', () => ({ menuReader: { readMenu } }));

function dish(name: string, kcal: number, proteinG: number, patch: Partial<MenuDish> = {}): MenuDish {
  return {
    kind: 'main',
    priceRm: null,
    shared: false,
    kcalFrom: 'estimate',
    count: null,
    item: { id: name, name, unitMacros: { kcal, proteinG, carbsG: 10, fatG: 10 }, quantity: 1, uncertainty: 0.2, source: 'aiGuess' },
    ...patch,
  };
}

const MENU: MenuRead = {
  isMenu: true,
  more: false,
  dishes: [
    dish('Carbonara', 900, 30, { priceRm: 24 }),
    dish('Chicken salad', 380, 34, { priceRm: 18 }),
    dish('Sweet and sour pork', 520, 22, { priceRm: 28, shared: true }),
    dish('Teh tarik', 180, 4, { kind: 'drink', priceRm: 3 }),
    dish('House burger', 700, 28, { kcalFrom: 'menu' }),
  ],
};

function renderMenu(start: string[] = [PATHS.ideas, PATHS.menu]) {
  const router = createMemoryRouter(
    [
      { path: PATHS.ideas, element: <IdeasScreen /> },
      { path: PATHS.menu, element: <MenuScreen /> },
      { path: PATHS.review, element: <ReviewScreen /> },
      { path: PATHS.today, element: <p>Today route</p> },
    ],
    { initialEntries: start },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const photo = () => new File(['jpeg'], 'menu.jpg', { type: 'image/jpeg' });
const pick = async (label = 'Photo of the menu from the gallery') => userEvent.upload(await screen.findByLabelText(label), photo());
const rows = (list: string) => within(screen.getByRole('list', { name: list })).getAllByRole('listitem');

beforeEach(async () => {
  resetUiState();
  await resetAll();
  await loadDemoData();
  readMenu.mockReset().mockResolvedValue(MENU);
});

afterAll(async () => {
  await resetAll();
});

describe('S50 photo of a menu', () => {
  it("opens from Meal ideas and lists what fits in what's left today first", async () => {
    const router = renderMenu([PATHS.ideas]);
    await userEvent.click(await screen.findByRole('button', { name: 'Photo of a menu' }));
    expect(router.state.location.pathname).toBe(PATHS.menu);
    await pick();
    expect(await screen.findByText("2 of 4 dishes fit in what's left today.")).toBeInTheDocument();
    expect(rows('Dishes').map((row) => within(row).getByRole('heading').textContent)).toEqual(['Chicken salad', 'Sweet and sour pork', 'House burger', 'Carbonara']);
    const [salad, pork, burger] = rows('Dishes');
    expect(within(salad!).getByText('Fits')).toBeInTheDocument();
    expect(within(salad!).getByText('RM 18.00 · 34g protein')).toBeInTheDocument();
    expect(within(pork!).getByText("RM 28.00 to share · 22g protein · for one person's share, without rice")).toBeInTheDocument();
    expect(within(burger!).getByText('Tight fit')).toBeInTheDocument();
    expect(within(burger!).queryByText(/likely/)).toBeNull();
    expect(rows('Sides and drinks')).toHaveLength(1);
  });

  it('has a camera input and a gallery one that never forces the camera', async () => {
    renderMenu();
    expect(await screen.findByLabelText('Photo of the menu')).toHaveAttribute('capture', 'environment');
    expect(screen.getByLabelText('Photo of the menu from the gallery')).not.toHaveAttribute('capture');
  });

  it('says how each list is ordered', async () => {
    readMenu.mockResolvedValue({ ...MENU, dishes: [dish('Steak', 900, 60), dish('Laksa', 800, 20), dish('Satay', 250, 20, { kind: 'side' }), dish('Soup', 90, 4, { kind: 'side' })] });
    renderMenu();
    await pick();
    expect(await screen.findByText("None of the 2 dishes fits in what's left today.")).toBeInTheDocument();
    expect(rows('Dishes').map((row) => within(row).getByRole('heading').textContent)).toEqual(['Laksa', 'Steak']);
    expect(rows('Sides and drinks').map((row) => within(row).getByRole('heading').textContent)).toEqual(['Satay', 'Soup']);
    expect(screen.getByText('Lightest first.')).toBeInTheDocument();
    expect(screen.getByText('Most protein first.')).toBeInTheDocument();
  });

  it("goes back to Meal ideas without counting the ideas as ignored, and leaves nothing behind Today", async () => {
    const ignored = async () => (await db.suggestionEvents.toArray()).filter((e) => e.outcome === 'ignored').length;
    const before = await ignored();
    const router = renderMenu([PATHS.today, PATHS.ideas]);
    await userEvent.click(await screen.findByRole('button', { name: 'Photo of a menu' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    await screen.findByText('Ideas for you');
    await waitFor(async () => expect(await db.suggestionEvents.count()).toBeGreaterThan(0));
    await router.navigate(-1);
    expect(await screen.findByText('Today route')).toBeInTheDocument();
    // The outcome is written after the screen has gone.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await ignored()).toBe(before);
  });

  it('takes a dish to Review with its price, and Back shows the menu again without another read', async () => {
    const router = renderMenu();
    await pick();
    await userEvent.click(await screen.findByRole('button', { name: 'Log this: Chicken salad' }));
    expect(router.state.location.pathname).toBe(PATHS.review);
    expect(useUiStore.getState().reviewDraft).toMatchObject({ flow: 'idea', backTo: PATHS.menu, meta: { text: 'Chicken salad', priceRm: 18 }, items: [{ name: 'Chicken salad' }] });
    await userEvent.click(await screen.findByRole('button', { name: /back/i }));
    expect(await screen.findByRole('button', { name: 'Log this: Chicken salad' })).toBeInTheDocument();
    expect(readMenu).toHaveBeenCalledTimes(1);
  });

  it("leaves a shared plate's price off the meal", async () => {
    renderMenu();
    await pick();
    await userEvent.click(await screen.findByRole('button', { name: 'Log this: Sweet and sour pork' }));
    expect(useUiStore.getState().reviewDraft?.meta).not.toHaveProperty('priceRm');
  });

  it("doesn't show a menu from another day", async () => {
    useUiStore.getState().setMenu({ day: '2020-01-01', read: MENU });
    renderMenu();
    expect(await screen.findByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    expect(screen.queryByText('Chicken salad')).toBeNull();
  });

  it('says why a read failed and tries the same photo again', async () => {
    readMenu.mockRejectedValueOnce(new EstimateUnavailableError('timeout', 'slow'));
    renderMenu();
    await pick();
    expect(await screen.findByRole('alert')).toHaveTextContent('Reading the menu took too long.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Log this: Chicken salad' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when there are no dishes, and keeps the menu it had', async () => {
    renderMenu();
    await pick();
    await screen.findByText('Chicken salad');
    readMenu.mockResolvedValueOnce({ isMenu: false, dishes: [], more: false });
    await pick();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't find any dishes in this photo.");
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText('Chicken salad')).toBeInTheDocument();
    expect(screen.queryByText('Menu read.')).toBeNull();
  });

  it('cancels a read, and an answer after that is dropped', async () => {
    let answer: (menu: MenuRead) => void = () => {};
    readMenu.mockReturnValueOnce(new Promise<MenuRead>((resolve) => (answer = resolve)));
    renderMenu();
    await pick();
    await waitFor(() => expect(readMenu).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(readMenu.mock.calls[0]?.[1].signal.aborted).toBe(true);
    answer(MENU);
    expect(await screen.findByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    expect(screen.queryByText('Chicken salad')).toBeNull();
  });

  it('sends nothing while AI estimates are off', async () => {
    await db.profile.toCollection().modify({ aiEstimates: 'off' });
    renderMenu();
    await pick();
    expect(await screen.findByRole('alert')).toHaveTextContent('AI estimates are off in Settings');
    expect(readMenu).not.toHaveBeenCalled();
  });
});

describe('withYourCorrections', () => {
  const at = '2026-10-01T00:00:00.000Z';
  const personal: PersonalItem[] = [
    { id: 'p1', name: 'Chicken salad', scope: 'dish', unitMacros: { kcal: 250, proteinG: 30, carbsG: 5, fatG: 12 }, uncertainty: 0.1, corrections: 1, createdAt: at, updatedAt: at },
  ];
  const apply = (d: MenuDish) => withYourCorrections(d, personal, () => 'new').item.unitMacros.kcal;

  it('uses your numbers for a dish you corrected, and only for that dish', () => {
    expect(apply(dish('Chicken Salad', 380, 34))).toBe(250);
    expect(apply(dish('Chicken salad wrap', 480, 30))).toBe(480);
    expect(apply(dish('Chicken salad', 380, 34, { kcalFrom: 'menu' }))).toBe(380);
    expect(apply(dish('Chicken salad', 380, 34, { shared: true }))).toBe(380);
  });

  it('keeps the count the menu prints', () => {
    const satay = byId('satay')!;
    const ten = satay.variants.findIndex((v) => v.label === '10 sticks');
    const yours: PersonalItem[] = [
      { id: 'p2', name: 'Satay ayam', catalogueId: 'satay', scope: 'dish', selectedVariant: ten, unitMacros: { ...satay.variants[ten]!.macros }, uncertainty: 0.1, corrections: 1, createdAt: at, updatedAt: at },
    ];
    const amount = (count: number | null) => {
      const { item } = withYourCorrections(dish('Satay ayam', 1, 1, { count }), yours, () => 'new');
      return [item.source, Math.round(item.unitMacros.kcal * item.quantity)];
    };
    const kcal = satay.variants[ten]!.macros.kcal;
    expect(amount(null)).toEqual(['yourCorrection', kcal]);
    expect(amount(20)).toEqual(['yourCorrection', kcal * 2]);
  });
});
