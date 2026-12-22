import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PATHS } from '@/app/paths';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { storePhoto } from '@/db/logging';
import { now } from '@/domain/clock';
import type { MealItem } from '@/domain/types';
import type { EstimateRequest, EstimateResult } from '@/estimate/types';
import { resetUiState, useUiStore } from '@/state/ui';
import { itemsDraft, photoDraft } from './drafts';
import { initialContext, timeSettings } from './mealTime';
import { renderLogRoutes } from './testHarness';

const estimate = vi.hoisted(() => ({ asked: [] as unknown[], result: undefined as unknown }));
vi.mock('@/estimate/service', async (original) => ({
  ...(await original<typeof import('@/estimate/service')>()),
  estimateMeal: async (req: EstimateRequest) => {
    estimate.asked.push(req);
    return estimate.result;
  },
}));

function item(name: string, patch: Partial<MealItem> = {}): MealItem {
  return { id: name, name, unitMacros: { kcal: 400, proteinG: 30, carbsG: 40, fatG: 12 }, quantity: 1, uncertainty: 0.2, source: 'myfcd', ...patch };
}
const context = () => initialContext(now(), timeSettings(undefined));
const review = (items: MealItem[]) => {
  useUiStore.getState().setReviewDraft(itemsDraft(items, context()));
  return renderLogRoutes(PATHS.review);
};

beforeEach(async () => {
  vi.stubEnv('VITE_ESTIMATE_URL', 'https://estimate.test');
  estimate.asked.length = 0;
  await resetAll();
  await loadDemoData();
  resetUiState();
});
afterEach(() => vi.unstubAllEnvs());

describe('amount, sharing and macros on Review', () => {
  it('steps the amount in halves, moving kcal and macros with it', async () => {
    const user = userEvent.setup();
    review([item('Ayam goreng')]);
    const amount = await screen.findByRole('group', { name: 'Ayam goreng amount' });
    expect(within(amount).getByText('×1')).toBeInTheDocument();
    expect(screen.getAllByText('30g protein · 40g carbs · 12g fat')).toHaveLength(2);

    await user.click(within(amount).getByRole('button', { name: 'More Ayam goreng' }));
    expect(within(amount).getByText('×1.5')).toBeInTheDocument();
    expect(screen.getByText('600 kcal')).toBeInTheDocument();
    expect(screen.getAllByText('45g protein · 60g carbs · 18g fat')).toHaveLength(2);

    await user.click(within(amount).getByRole('button', { name: 'Less Ayam goreng' }));
    await user.click(within(amount).getByRole('button', { name: 'Less Ayam goreng' }));
    expect(within(amount).getByText('×0.5')).toBeInTheDocument();
    expect(within(amount).getByRole('button', { name: 'Less Ayam goreng' })).toBeDisabled();
  });

  it('splits one dish and saves your share, with the rest all yours', async () => {
    const user = userEvent.setup();
    review([item('Siakap stim'), item('Nasi putih')]);
    await user.click(await screen.findByRole('button', { name: 'Siakap stim: Shared?' }));
    await user.click(within(screen.getByRole('group', { name: /shared Siakap stim/ })).getByRole('button', { name: '2' }));
    expect(screen.getByRole('button', { name: 'Siakap stim, shared by 2' })).toBeInTheDocument();
    expect(screen.getByText('600 kcal')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved · ~600 kcal')).toBeInTheDocument();
    const saved = (await db.meals.toArray()).find((m) => m.items.some((i) => i.name === 'Siakap stim'));
    expect(saved?.items.map((i) => i.sharedBy)).toEqual([2, undefined]);
  });

  it('splits the whole meal in one go', async () => {
    const user = userEvent.setup();
    review([item('Siakap stim'), item('Kangkung')]);
    await user.click(await screen.findByRole('button', { name: 'this meal: Shared the whole meal?' }));
    await user.click(within(screen.getByRole('group', { name: /shared this meal/ })).getByRole('button', { name: '4' }));
    expect(screen.getByText('200 kcal')).toBeInTheDocument();
    expect(useUiStore.getState().reviewDraft?.items.map((i) => i.sharedBy)).toEqual([4, 4]);
  });

  it('selects no split for the whole meal while its dishes differ', async () => {
    const user = userEvent.setup();
    review([item('Siakap stim', { sharedBy: 2 }), item('Nasi putih')]);
    await user.click(await screen.findByRole('button', { name: 'this meal: Shared the whole meal?' }));
    const group = screen.getByRole('group', { name: /shared this meal/ });
    expect(within(group).getByRole('button', { name: 'Just me' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('says "At least" when an item only has the kcal you typed', async () => {
    review([item('Ayam goreng'), item('Kuih', { unitMacros: { kcal: 200, proteinG: 0, carbsG: 0, fatG: 0 } })]);
    expect(await screen.findByText('At least 30g protein · 40g carbs · 12g fat')).toBeInTheDocument();
    expect(screen.queryByText('0g protein · 0g carbs · 0g fat')).toBeNull();
  });
});

describe('a pending item on Review', () => {
  it('is estimated from its photo with Estimate now', async () => {
    const user = userEvent.setup();
    estimate.result = { items: [item('Nasi kandar')], questions: [], unmatched: [], method: 'ai' } satisfies EstimateResult;
    const photoId = await storePhoto(db, new Blob(['jpeg']), new Blob(['jpg']));
    useUiStore.getState().setReviewDraft({ ...photoDraft(photoId, 'kuah banjir', context()), items: [item('Meal from photo', { source: 'aiGuess', pendingEstimate: true })] });
    useUiStore.getState().updateDraftMeta({ name: 'Meal from photo' });
    renderLogRoutes(PATHS.review);
    expect(screen.queryByRole('group', { name: 'Meal from photo amount' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Estimate Meal from photo now' }));
    expect(await screen.findByRole('button', { name: 'More for Nasi kandar' })).toBeInTheDocument();
    expect(useUiStore.getState().reviewDraft?.meta.name).toBe('Nasi kandar');
    expect(estimate.asked).toMatchObject([{ caption: 'kuah banjir', photo: expect.anything() }]);
  });

  it("doesn't put its answer on another meal opened meanwhile", async () => {
    const user = userEvent.setup();
    let finish: (result: EstimateResult) => void = () => undefined;
    estimate.result = new Promise<EstimateResult>((resolve) => (finish = resolve));
    useUiStore.getState().setReviewDraft(itemsDraft([item('Durian crepe', { source: 'aiGuess', pendingEstimate: true })], context()));
    renderLogRoutes(PATHS.review);
    await user.click(await screen.findByRole('button', { name: 'Estimate Durian crepe now' }));
    await waitFor(() => expect(estimate.asked).toHaveLength(1));
    const other = [item('Laksa zzqx', { id: 'other', source: 'aiGuess', pendingEstimate: true })];
    act(() => useUiStore.getState().setReviewDraft(itemsDraft(other, context())));
    await act(async () => finish({ items: [item('Crepe')], questions: [], unmatched: [], method: 'ai' }));
    expect(useUiStore.getState().reviewDraft?.items).toEqual(other);
  });

  it('keeps the guess when the estimator has no answer', async () => {
    const user = userEvent.setup();
    estimate.result = { items: [], questions: [], unmatched: [], method: 'local', aiSkipped: 'timeout' } satisfies EstimateResult;
    useUiStore.getState().setReviewDraft(itemsDraft([item('Durian crepe', { source: 'aiGuess', pendingEstimate: true })], context()));
    renderLogRoutes(PATHS.review);
    await user.click(await screen.findByRole('button', { name: 'Estimate Durian crepe now' }));
    expect(await screen.findByText(/Couldn't estimate it right now/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Estimate Durian crepe now' })).toBeEnabled());
  });
});

describe('sharing in words', () => {
  it('takes an answer about sharing as the split, not as a dish', async () => {
    const user = userEvent.setup();
    review([item('Steamed siakap', { question: 'How big was the fish?' })]);
    await user.type(await screen.findByPlaceholderText('Your answer'), 'I shared with my wife');
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByRole('button', { name: 'Steamed siakap, shared by 2' })).toBeInTheDocument();
    expect(screen.queryByText('How big was the fish?')).toBeNull();
    expect(estimate.asked).toEqual([]);
  });

  it('only splits the item: no estimate is asked for', async () => {
    const user = userEvent.setup();
    review([item('Siakap stim')]);
    await user.click(await screen.findByRole('button', { name: 'More for Siakap stim' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Correct it' }));
    await user.type(screen.getByRole('textbox', { name: /What is it really/ }), 'shared with my wife');
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByRole('button', { name: 'Siakap stim, shared by 2' })).toBeInTheDocument();
    expect(estimate.asked).toEqual([]);
    expect(screen.queryByRole('textbox', { name: /What is it really/ })).toBeNull();
  });

  it('tells the estimator when the dish is also a bigger one', async () => {
    const user = userEvent.setup();
    estimate.result = { items: [item('Siakap stim')], questions: [], unmatched: [], method: 'ai' } satisfies EstimateResult;
    review([item('Siakap')]);
    await user.click(await screen.findByRole('button', { name: 'More for Siakap' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Correct it' }));
    await user.type(screen.getByRole('textbox', { name: /What is it really/ }), 'steamed siakap for 2 people');
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByRole('button', { name: 'Siakap stim, shared by 2' })).toBeInTheDocument();
    expect(estimate.asked).toMatchObject([{ text: expect.stringContaining('for 2 people') }]);
  });
});
