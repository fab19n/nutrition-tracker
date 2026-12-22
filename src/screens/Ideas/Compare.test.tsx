import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { PATHS } from '@/app/paths';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { listSuggestionEvents } from '@/db/repo';
import type { EstimateRequest, EstimateResult } from '@/estimate/types';
import ReviewScreen from '@/screens/Log/ReviewScreen';
import { resetUiState } from '@/state/ui';
import IdeasScreen from './IdeasScreen';

const { estimateMeal } = vi.hoisted(() => ({ estimateMeal: vi.fn() }));
vi.mock('@/estimate/service', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/estimate/service')>()), estimateMeal }));

function result(name: string, kcal: number, proteinG: number, patch: Partial<EstimateResult> = {}): EstimateResult {
  return {
    items: [{ id: `${name}-1`, name, unitMacros: { kcal, proteinG, carbsG: 10, fatG: 10 }, quantity: 1, uncertainty: 0.2, source: 'aiGuess' }],
    questions: [],
    unmatched: [],
    method: 'ai',
    ...patch,
  };
}

const ANSWERS: Record<string, EstimateResult> = {
  'grilled salmon': result('Grilled salmon', 430, 38),
  'beef burger': result('Beef burger with fries', 900, 30),
};

function renderIdeas() {
  const router = createMemoryRouter(
    [
      { path: PATHS.ideas, element: <IdeasScreen /> },
      { path: PATHS.review, element: <ReviewScreen /> },
      { path: PATHS.today, element: <p>Today route</p> },
    ],
    { initialEntries: [PATHS.today, PATHS.ideas] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const box = () => screen.findByRole('textbox', { name: 'Meals to compare' });
const card = (name: string) => screen.getByRole('heading', { level: 3, name }).closest('article') as HTMLElement;

beforeEach(async () => {
  resetUiState();
  await resetAll();
  await loadDemoData();
  estimateMeal.mockReset().mockImplementation(async (req: EstimateRequest) => ANSWERS[req.text ?? ''] ?? result('?', 1, 0));
});

afterAll(async () => {
  await resetAll();
});

describe('S36 comparing meals', () => {
  it("sets two meals against what's left today", async () => {
    renderIdeas();
    await userEvent.type(await box(), 'grilled salmon or beef burger?{Enter}');
    expect(await screen.findByText("Only Grilled salmon fits in what's left today.")).toBeInTheDocument();
    const salmon = within(card('Grilled salmon'));
    expect(salmon.getByText('~430 kcal')).toBeInTheDocument();
    expect(salmon.getByText('Fits')).toBeInTheDocument();
    expect(salmon.getByText('After this: 140 kcal left today')).toBeInTheDocument();
    const burger = within(card('Beef burger'));
    expect(burger.getByText('Tight fit')).toBeInTheDocument();
    expect(burger.getByText('Beef burger with fries')).toBeInTheDocument();
    // No Place goes along with either.
    expect(estimateMeal.mock.calls.map(([req]) => req)).toEqual([{ text: 'grilled salmon' }, { text: 'beef burger' }]);
  });

  it('says the same as Review about what is left, to the calorie', async () => {
    estimateMeal.mockImplementation(async (req: EstimateRequest) => result(req.text ?? '', req.text === 'pie' ? 245 : 574, 20));
    renderIdeas();
    await userEvent.type(await box(), 'pie or stew{Enter}');
    expect(await screen.findByText("Only Pie fits in what's left today.")).toBeInTheDocument();
    expect(within(card('Stew')).getByText('Tight fit')).toBeInTheDocument();
    const line = within(card('Pie')).getByText('After this: 325 kcal left today').textContent!;
    await userEvent.click(screen.getByRole('button', { name: 'Log this: Pie' }));
    expect(await screen.findByText(line)).toBeInTheDocument();
  });

  it('clears the comparison and keeps the place', async () => {
    renderIdeas();
    await userEvent.type(await box(), 'grilled salmon or beef burger{Enter}');
    await screen.findByRole('button', { name: 'Clear comparison' });
    await userEvent.clear(await box());
    await userEvent.type(await box(), 'grilled salmon{Enter}');
    expect(screen.getAllByText('Add another meal after “or”').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: 'Clear comparison' }));
    expect(screen.queryByText('Add another meal after “or”')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Log this: Grilled salmon' })).toBeNull();
    expect(await box()).toHaveValue('');
    expect(screen.getByRole('heading', { name: 'Deciding between meals?' })).toHaveFocus();
  });

  it('asks for a second meal instead of comparing one', async () => {
    renderIdeas();
    await userEvent.type(await box(), 'grilled salmon{Enter}');
    expect(screen.getAllByText('Add another meal after “or”').length).toBeGreaterThan(0);
    expect(estimateMeal).not.toHaveBeenCalled();
  });

  it('leaves a meal nobody could read out of the answer, and tries it again', async () => {
    estimateMeal.mockImplementation(async (req: EstimateRequest) =>
      req.text === 'beef burger' ? result('Beef burger', 400, 12, { method: 'local', unmatched: ['beef burger'], aiSkipped: 'offline' }) : ANSWERS[req.text ?? '']!,
    );
    renderIdeas();
    await userEvent.type(await box(), 'grilled salmon or beef burger{Enter}');
    expect(await screen.findByText(/It can be estimated when you're back online\.$/)).toBeInTheDocument();
    expect(within(card('Beef burger')).queryByText(/kcal/)).toBeNull();
    expect(screen.getByText("Couldn't estimate Beef burger, so there's nothing to compare yet.")).toBeInTheDocument();
    expect(screen.queryByText(/fits in what's left today/)).toBeNull();

    estimateMeal.mockImplementation(async (req: EstimateRequest) => ANSWERS[req.text ?? '']!);
    estimateMeal.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText("Only Grilled salmon fits in what's left today.")).toBeInTheDocument();
    expect(estimateMeal).toHaveBeenCalledTimes(1);
  });

  it('names the meal the answer leaves out', async () => {
    estimateMeal.mockImplementation(async (req: EstimateRequest) => ANSWERS[req.text ?? ''] ?? result('Pie', 400, 12, { method: 'local', unmatched: ['pie'], aiSkipped: 'timeout' }));
    renderIdeas();
    await userEvent.type(await box(), 'grilled salmon or beef burger or pie{Enter}');
    expect(await screen.findByText('Leaves out Pie.')).toBeInTheDocument();
    expect(screen.getByText("Grilled salmon fits in what's left today.")).toBeInTheDocument();
  });

  it('logs one through Review, and Back brings the comparison back without asking again', async () => {
    const router = renderIdeas();
    await userEvent.type(await box(), 'grilled salmon or beef burger{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Log this: Grilled salmon' }));
    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(await screen.findByText('“grilled salmon”')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText("Only Grilled salmon fits in what's left today.")).toBeInTheDocument();
    expect(await box()).toHaveValue('grilled salmon or beef burger');
    expect(estimateMeal).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole('button', { name: 'Log this: Grilled salmon' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Today route')).toBeInTheDocument();
    expect((await db.meals.toArray()).filter((m) => m.text === 'grilled salmon')).toMatchObject([{ method: 'text', slot: 'dinner' }]);

    // Opened afresh, the old comparison is gone.
    await router.navigate(PATHS.ideas);
    expect(await box()).toHaveValue('');
  });

  it("doesn't count the ideas as passed over when you came to compare", async () => {
    const router = renderIdeas();
    await screen.findAllByRole('button', { name: /^Log this:/ });
    await waitFor(async () => expect((await listSuggestionEvents(db)).length).toBeGreaterThan(0));
    await userEvent.type(await box(), 'grilled salmon or beef burger{Enter}');
    await screen.findByText(/fits in what's left today/);
    await router.navigate(PATHS.today);
    await screen.findByText('Today route');
    await new Promise((r) => setTimeout(r, 50));
    expect((await listSuggestionEvents(db)).filter((e) => e.outcome === 'ignored')).toHaveLength(0);
  });

  it('compares at most four', async () => {
    renderIdeas();
    await userEvent.type(await box(), 'a1 or b1 or c1 or d1 or e1{Enter}');
    expect(await screen.findByText('Comparing the first 4.')).toBeInTheDocument();
    expect(estimateMeal).toHaveBeenCalledTimes(4);
  });
});

describe('S36 with nearby Places', () => {
  function stubPosition(getCurrentPosition: Geolocation['getCurrentPosition']) {
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition }, configurable: true });
  }
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'geolocation');
  });

  it("marks an idea from a Place you're near", async () => {
    await db.profile.update('me', { useLocation: true });
    stubPosition((ok) => ok({ coords: { latitude: 3.1412, longitude: 101.6865 }, timestamp: 0 } as GeolocationPosition));
    renderIdeas();
    expect((await screen.findAllByText(/ · near you$/)).length).toBeGreaterThan(0);
  });

  it('shows ideas anyway when the position never comes', async () => {
    await db.profile.update('me', { useLocation: true });
    stubPosition(() => {});
    renderIdeas();
    expect((await screen.findAllByRole('button', { name: /^Log this:/ }, { timeout: 4000 })).length).toBe(3);
    expect(screen.queryByText(/near you/)).toBeNull();
  });

  it("doesn't ask where you are while location is off", async () => {
    await db.profile.update('me', { useLocation: false });
    const ask = vi.fn();
    stubPosition(ask);
    renderIdeas();
    await screen.findAllByRole('button', { name: /^Log this:/ });
    expect(ask).not.toHaveBeenCalled();
  });
});
