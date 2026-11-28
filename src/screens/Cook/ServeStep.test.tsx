/* The pot photo, the servings and saving (design/cook-a-meal-spec.md §3.5, §4.3), on a real database. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { chooseCookedWeight, setServings, setWaterAnswer } from '@/cook/actions';
import { resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { getToday } from '@/db/selectors';
import type { Id, Pot } from '@/domain/types';
import { EstimateUnavailableError } from '@/estimate/errors';
import { recipeTotal } from '@/estimate/recipe';
import { resetUiState, useUiStore } from '@/state/ui';
import ServeStep, { type SaveIntent } from './ServeStep';
import { POT_PHOTO_FAILURE, SERVINGS_KEEP_TOTAL } from './stepModel';
import { Host, curryRows, potRead, row, seedCook, seedEstimate, seedPhoto, startFakeQueue, stopFakeQueue, storedCook } from './stepTestKit';

vi.mock('@/cook/appQueue', async () => (await import('./stepQueueMock')).appQueueMock());

beforeEach(async () => {
  resetUiState();
  await resetAll();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stopFakeQueue();
  await resetAll();
});

function handlers() {
  return {
    onBack: vi.fn(),
    onRetakePhoto: vi.fn(),
    onSaving: vi.fn<(saving: boolean) => void>(),
    onSaved: vi.fn<(pot: Pot, intent: SaveIntent) => void>(),
  };
}

async function show(cookId: Id, on = handlers()) {
  const view = render(<Host cookId={cookId}>{(cook, photos) => <ServeStep cook={cook} photos={photos} {...on} />}</Host>);
  await screen.findByRole('heading', { level: 1, name: 'Servings' });
  return { ...on, ...view, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
const heading = (name: string) => screen.findByRole('heading', { name });
const noHeading = (name: string) => expect(screen.queryByRole('heading', { name })).not.toBeInTheDocument();
/** The big "about 4 servings". */
const count = () => screen.getByRole('group', { name: 'Servings' }).querySelector('output')?.textContent;
const pageText = () => document.body.textContent ?? '';
const potTotal = () => screen.getByText(/^Whole pot ~/).textContent;

describe('ServeStep: before there is a result', () => {
  it('waits, says why in plain words, and offers servings by hand while the AI is unavailable', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    startFakeQueue({ online: false });
    await show(id);
    expect(await heading('Waiting to read the pot photo')).toBeInTheDocument();
    expect(await screen.findByText("You're offline. It's read when you're back online.")).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent("Waiting to read the pot photo. You're offline.");
    for (const name of ['Retake photo', 'Set servings myself', 'Remove photo']) expect(button(name)).toBeEnabled();
    noButton('Try again');
    noButton('Save to fridge');
  });

  it('offers no servings by hand while the photo is about to be read', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    await show(id);
    expect(await heading('Waiting to read the pot photo')).toBeInTheDocument();
    expect(screen.getByText("It's about to be read.")).toBeInTheDocument();
    noButton('Set servings myself');
  });

  it('shows the reading, then the result when it arrives', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    const env = startFakeQueue();
    await show(id);
    expect(await heading('Reading the pot photo…')).toBeInTheDocument();
    noButton('Set servings myself');
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.answer(potRead());
    expect(await heading('Servings in the pot')).toBeInTheDocument();
    expect(count()).toBe('about 4 servings');
    expect(screen.getByText('The servings are ready to check.')).toBeInTheDocument();
    noButton('Set servings myself');
  });

  it('waits out the hourly limit, saying when it tries again', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    const env = startFakeQueue();
    await show(id);
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.fail(new EstimateUnavailableError('rateLimited', '429', { retryAfterSeconds: 600 }));
    expect(
      await screen.findByText(/^You've reached the hourly limit for AI estimates\. It tries again around \d{1,2}:\d{2}[ap]m\.$/),
    ).toBeInTheDocument();
    expect(button('Set servings myself')).toBeInTheDocument();
    expect(pageText()).not.toMatch(/429|rateLimited/);
  });

  it.each(Object.entries(POT_PHOTO_FAILURE).filter(([code]) => code !== 'notCookedFood'))(
    'says in plain words why a photo failed (%s), with Try again, Retake, Remove and by hand',
    async (code, words) => {
      const id = await seedCook({ oilTbsp: 0 });
      await seedPhoto(id, { status: 'failed', error: code as keyof typeof POT_PHOTO_FAILURE });
      await show(id);
      expect(await heading("Couldn't count the servings")).toBeInTheDocument();
      expect(screen.getByText(words)).toBeInTheDocument();
      for (const name of ['Try again', 'Retake photo', 'Set servings myself', 'Remove photo']) expect(button(name)).toBeEnabled();
      expect(pageText()).not.toMatch(/notConfigured|notSignedIn|badResponse|rateLimited|outdatedServer|noFood/);
    },
  );

  it('asks for another photo when it isn’t cooked food: no second reading, no servings by hand', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    const env = startFakeQueue();
    const { user, onRetakePhoto } = await show(id);
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.answer(potRead({ isCookedFood: false }));
    expect(await screen.findByText("That doesn't look like cooked food. Take another photo of the pot or pan.")).toBeInTheDocument();
    noButton('Try again');
    noButton('Set servings myself');
    expect(button('Remove photo')).toBeEnabled();
    await user.click(button('Retake photo'));
    expect(onRetakePhoto).toHaveBeenCalledTimes(1);
    expect(pageText()).not.toContain('notCookedFood');
  });

  it('reads again on Try again', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    const env = startFakeQueue();
    const { user } = await show(id);
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.fail(new EstimateUnavailableError('network', 'no answer'));
    expect(await screen.findByText("Couldn't reach the estimator.")).toBeInTheDocument();
    await user.click(button('Try again'));
    await waitFor(() => expect(env.calls).toHaveLength(2));
    env.calls[1]?.answer(potRead());
    expect(await heading('Servings in the pot')).toBeInTheDocument();
  });

  it('removes the photo, keeps focus on the screen, and offers to take one', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id, { status: 'failed', error: 'timeout' });
    const { user, onRetakePhoto } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Remove photo' }));
    // Focus moves in an effect, which under load can run after the heading is first found.
    const empty = await heading('No pot photo yet');
    await waitFor(() => expect(empty).toHaveFocus());
    expect(await db.cookPhotos.count()).toBe(0);
    // The AI isn't unavailable any more, as far as anyone knows.
    noButton('Set servings myself');
    noButton('Save to fridge');
    await user.click(button('Photograph the pot'));
    expect(onRetakePhoto).toHaveBeenCalledTimes(1);
  });

  it('goes back', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    const { user, onBack } = await show(id);
    await user.click(button('Back to ingredients'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('ServeStep: the result', () => {
  it('shows servings, weight and food per serving, the total and what it was based on, all as estimates', async () => {
    const id = await seedEstimate();
    await show(id);
    expect(await heading('Servings in the pot')).toBeInTheDocument();
    expect(count()).toBe('about 4 servings');
    expect(screen.getByText('about 250 g each')).toBeInTheDocument();
    expect(screen.getByText('~600 kcal a serving')).toBeInTheDocument();
    for (const [label, value] of [
      ['Protein', '~60 g'],
      ['Carbs', '~30 g'],
      ['Fat', '~24 g'],
    ] as const) {
      expect(screen.getByText(label).parentElement).toHaveTextContent(value);
    }
    expect(potTotal()).toBe('Whole pot ~2,400 kcal, from the ingredients');
    expect(screen.getByText('Judged from the pan and the ladle.')).toBeInTheDocument();
    expect(screen.getByText(SERVINGS_KEEP_TOTAL)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Dish name' })).toHaveValue('Chicken curry');
    noHeading("The two weights don't match");
    noButton('Set servings myself');
    expect(button('Save to fridge')).toBeEnabled();
    expect(button('Make my plate')).toBeEnabled();
  });

  it('has something to say when the estimate gives no basis, and flags a hard photo', async () => {
    const id = await seedEstimate({}, { basis: '', confidence: 'low' });
    await show(id);
    expect(await screen.findByText('Estimated from the pot photo.')).toBeInTheDocument();
    expect(screen.getByText('The photo was hard to judge, so check the servings.')).toBeInTheDocument();
  });

  it('splits the same total another way with − and +', async () => {
    const id = await seedEstimate();
    const { user } = await show(id);
    const total = (await screen.findByText(/^Whole pot ~/)).textContent;
    await user.click(button('More servings'));
    expect(count()).toBe('about 5 servings');
    expect(screen.getByText('about 200 g each')).toBeInTheDocument();
    expect(screen.getByText('~480 kcal a serving')).toBeInTheDocument();
    expect(potTotal()).toBe(total);
    await waitFor(async () => expect((await storedCook(id)).servings).toBe(5));
    await user.click(button('Fewer servings'));
    await user.click(button('Fewer servings'));
    expect(count()).toBe('about 3 servings');
    await waitFor(async () => expect((await storedCook(id)).servings).toBe(3));
    expect(recipeTotal((await storedCook(id)).ingredients).kcal).toBe(2400);
    expect(potTotal()).toBe(total);
  });

  it('counts taps that come faster than the database answers, and stops at 1 and 30', async () => {
    const id = await seedEstimate({}, {}, 28);
    await show(id);
    await heading('Servings in the pot');
    const more = button('More servings');
    fireEvent.click(more);
    fireEvent.click(more);
    fireEvent.click(more);
    expect(count()).toBe('about 30 servings');
    expect(more).toBeDisabled();
    await waitFor(async () => expect((await storedCook(id)).servings).toBe(30));
  });

  it('never jumps back while taps in both directions are still being stored', async () => {
    const id = await seedEstimate();
    await show(id);
    await heading('Servings in the pot');
    const seen: (string | undefined)[] = [];
    for (const name of ['More servings', 'Fewer servings', 'Fewer servings', 'More servings', 'More servings']) {
      fireEvent.click(button(name));
      seen.push(count());
    }
    expect(seen).toEqual([5, 4, 3, 4, 5].map((n) => `about ${n} servings`));
    await waitFor(async () => expect((await storedCook(id)).servings).toBe(5));
    await waitFor(() => expect(count()).toBe('about 5 servings'));
  });

  it('can’t go below one serving', async () => {
    const id = await seedEstimate({}, {}, 1);
    await show(id);
    await heading('Servings in the pot');
    expect(count()).toBe('about 1 serving');
    expect(button('Fewer servings')).toBeDisabled();
  });

  it('keeps your dish name, and puts the old one back if you leave it blank', async () => {
    const id = await seedEstimate();
    const { user } = await show(id);
    const field = await screen.findByRole('textbox', { name: 'Dish name' });
    await user.clear(field);
    await user.tab();
    expect(field).toHaveValue('Chicken curry');
    await user.clear(field);
    await user.type(field, 'Kari mak{Enter}');
    await waitFor(async () => expect(await storedCook(id)).toMatchObject({ name: 'Kari mak', nameFrom: 'user' }));
    expect(field).toHaveValue('Kari mak');
  });

  it('can take a new pot photo', async () => {
    const id = await seedEstimate();
    const { user, onRetakePhoto } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Take a new pot photo' }));
    expect(onRetakePhoto).toHaveBeenCalledTimes(1);
  });
});

describe('ServeStep: the cooked-weight check', () => {
  /** The photo says 2,000 g; the ingredients make 750–1,050 g. */
  const heavy = () => seedEstimate({}, { cookedGrams: { low: 1800, likely: 2000, high: 2200 } }, 8);
  const TITLE = "The two weights don't match";

  it('shows both weights, and "Use the ingredients" is remembered after a reload', async () => {
    const id = await heavy();
    const first = await show(id);
    const question = await screen.findByRole('group', { name: TITLE });
    expect(question).toHaveTextContent('From the photoabout 2,000 g cooked, about 8 servings');
    expect(question).toHaveTextContent('From the ingredientsabout 750 g to 1,050 g cooked, about 4 servings');
    expect(within(question).getByText('Or set the number with − and + below.')).toBeInTheDocument();
    expect(count()).toBe('about 8 servings');
    // (<output> is a status too, so the announcement is found by its words.)
    expect(screen.getByText("The servings are ready to check. The photo's weight and the ingredients' don't match.")).toHaveAttribute('role', 'status');
    const total = potTotal();

    await first.user.click(button('Use the ingredients'));
    await waitFor(() => expect(count()).toBe('about 4 servings'));
    noHeading(TITLE);
    expect(screen.getByText('about 225 g each')).toBeInTheDocument();
    expect(screen.getByText('The weight comes from the ingredients, not the photo.')).toBeInTheDocument();
    expect(potTotal()).toBe(total);
    expect(await storedCook(id)).toMatchObject({ servings: 4, weightChoice: 'ingredients' });

    first.unmount();
    await show(id);
    await heading('Servings in the pot');
    noHeading(TITLE);
    expect(count()).toBe('about 4 servings');

    await first.user.click(button('Use the photo instead'));
    await waitFor(() => expect(count()).toBe('about 8 servings'));
    expect(screen.getByText('about 250 g each')).toBeInTheDocument();
  });

  it('"Use the photo" keeps its number and can be changed', async () => {
    const id = await heavy();
    const { user } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Use the photo' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: TITLE })).not.toBeInTheDocument());
    expect(count()).toBe('about 8 servings');
    expect(await storedCook(id)).toMatchObject({ weightChoice: 'photo' });
    expect(button('Use the ingredients instead')).toBeInTheDocument();
  });

  it('offers no number from the ingredients with “More” water, and says why', async () => {
    const id = await heavy();
    await db.cooks.update(id, { water: 'more' });
    // Far above even what "More" allows, so the two still disagree.
    const cook = await storedCook(id);
    await db.cooks.update(id, { potEstimate: { ...cook!.potEstimate!, cookedGrams: { low: 5000, likely: 6000, high: 7000 } } });
    await show(id);
    const question = await screen.findByRole('group', { name: TITLE });
    expect(question).toHaveTextContent(
      'With more than 2 cups of water the ingredients can’t give a number. Use the photo, or set it with − and + below.',
    );
    expect(within(question).getByRole('button', { name: 'Use the photo' })).toBeInTheDocument();
    expect(within(question).queryByRole('button', { name: 'Use the ingredients' })).not.toBeInTheDocument();
    expect(question).not.toHaveTextContent(/From the ingredients[^.]*servings/);
  });

  it('never moves the servings when the water changes, even a number you set after the ingredients’', async () => {
    const id = await heavy();
    await chooseCookedWeight(id, 'ingredients');
    await setServings(id, 5);
    for (const water of ['more', 'cups', 'none', 'more'] as const) {
      await setWaterAnswer(id, water);
      expect(await storedCook(id)).toMatchObject({ servings: 5, water });
    }
  });

  it('says so when the ingredients you chose can no longer give a weight, and offers the photo', async () => {
    const id = await heavy();
    await chooseCookedWeight(id, 'ingredients');
    await setWaterAnswer(id, 'more');
    const { user } = await show(id);
    await heading('Servings in the pot');
    expect(count()).toBe('about 4 servings');
    expect(
      screen.getByText('You took the ingredients’ servings earlier, and they can’t give a weight now. Check the number with − and +.'),
    ).toBeInTheDocument();
    // Neither weight is passed off as the one behind these servings.
    expect(screen.queryByText(/g each$/)).not.toBeInTheDocument();
    expect(screen.queryByText('The weight comes from the ingredients, not the photo.')).not.toBeInTheDocument();
    await user.click(button('Use the photo instead'));
    await waitFor(() => expect(count()).toBe('about 8 servings'));
  });

  it('asks for the water answer before the ingredients give a number', async () => {
    const id = await heavy();
    await setWaterAnswer(id, undefined);
    await show(id);
    const question = await screen.findByRole('group', { name: TITLE });
    expect(question).toHaveTextContent(
      'For a number from the ingredients, answer the water question before the pot photo. Or use the photo, or set it with − and + below.',
    );
    expect(within(question).queryByRole('button', { name: 'Use the ingredients' })).not.toBeInTheDocument();
  });

  it('is answered by − or + too', async () => {
    const id = await heavy();
    const { user } = await show(id);
    await screen.findByRole('group', { name: TITLE });
    await user.click(button('Fewer servings'));
    await waitFor(() => expect(screen.queryByRole('group', { name: TITLE })).not.toBeInTheDocument());
    expect(await storedCook(id)).toMatchObject({ servings: 7, weightChoice: 'manual' });
  });
});

describe('ServeStep: food that isn’t in the list', () => {
  const seen = () => seedEstimate({}, { notInList: ['Potatoes', 'Fried shallots'] });

  it('adds it through Type it: the total grows, the servings stay, whatever the row is called', async () => {
    const id = await seen();
    const { user } = await show(id);
    expect(await screen.findByText('I see potatoes, but none were added.')).toBeInTheDocument();
    const before = potTotal();

    await user.click(button('Add potatoes'));
    const dialog = await screen.findByRole('dialog', { name: 'Add potatoes' });
    const box = within(dialog).getByRole('textbox');
    expect(box).toHaveValue('Potatoes');
    await user.clear(box);
    await user.type(box, '300 g kentang');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(screen.queryByText('I see potatoes, but none were added.')).not.toBeInTheDocument());
    expect(screen.getByText('I see fried shallots, but none were added.')).toBeInTheDocument();
    expect((await storedCook(id)).ingredients).toHaveLength(3);
    await waitFor(() => expect(potTotal()).not.toBe(before));
    expect(count()).toBe('about 4 servings');
    expect((await storedCook(id)).servings).toBe(4);
    // What was counted is said: this screen doesn't list the rows.
    const note = await screen.findByText(/^Added potatoes: Kentang, 300 g · ~\d+ kcal\. The pot's total changed; the servings stayed the same\.$/);
    await waitFor(() => expect(note).toHaveFocus());
  });

  it('won’t add it without an amount: one potato mustn’t pass for the potful', async () => {
    const id = await seen();
    const { user } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Add potatoes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add potatoes' });
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Say how much went in');
    expect((await storedCook(id)).ingredients).toHaveLength(2);
  });

  it('says when what it added is only a rough guess', async () => {
    const id = await seen();
    const { user } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Add potatoes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add potatoes' });
    const box = within(dialog).getByRole('textbox');
    await user.clear(box);
    await user.type(box, '300 g xyzzy');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText(/^Added potatoes: Xyzzy, 300 g · ~600 kcal\. That kcal is a rough guess/)).toBeInTheDocument();
  });

  it('keeps asking when the sheet is closed without adding', async () => {
    const id = await seen();
    const { user } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Add potatoes' }));
    await screen.findByRole('dialog', { name: 'Add potatoes' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(button('Add potatoes')).toHaveFocus();
    expect((await storedCook(id)).ignoredFoods).toBeUndefined();
  });

  it('can be ignored, and stays ignored', async () => {
    const id = await seen();
    const first = await show(id);
    await first.user.click(await screen.findByRole('button', { name: 'Ignore potatoes' }));
    await waitFor(() => expect(screen.queryByText('I see potatoes, but none were added.')).not.toBeInTheDocument());
    expect(screen.getByText('Left potatoes out.')).toHaveFocus();
    expect((await storedCook(id)).ingredients).toHaveLength(2);
    first.unmount();
    await show(id);
    await screen.findByText('I see fried shallots, but none were added.');
    noButton('Add potatoes');
  });
});

describe('ServeStep: a pot photo too old for the fridge', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const dated = async (days: number) => {
    const id = await seedEstimate();
    const cook = await storedCook(id);
    await db.cooks.update(id, { potEstimate: { ...cook.potEstimate!, takenAt: daysAgo(days) } });
    return id;
  };

  it('says before saving that the pot will be cleared, and offers no plate', async () => {
    const { user, onSaved } = await show(await dated(6));
    expect(await heading('This pot photo is too old for the fridge')).toBeInTheDocument();
    noButton('Make my plate');
    noButton('Save to fridge');
    await user.click(button('Save as a cleared pot'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('says nothing about one that can still be eaten', async () => {
    await show(await dated(4));
    expect(await screen.findByRole('button', { name: 'Save to fridge' })).toBeInTheDocument();
    noHeading('This pot photo is too old for the fridge');
    expect(button('Make my plate')).toBeInTheDocument();
  });
});

describe('ServeStep: saving', () => {
  it.each([
    ['Save to fridge', 'fridge'],
    ['Make my plate', 'plate'],
  ] as const)('%s tells the screen first, saves one pot even on a double tap, then hands it over', async (label, intent) => {
    const id = await seedEstimate();
    const on = handlers();
    let potsWhenTold: Promise<number> | undefined;
    on.onSaving.mockImplementation(() => {
      potsWhenTold ??= db.pots.count();
    });
    await show(id, on);
    const save = await screen.findByRole('button', { name: label });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(on.onSaved).toHaveBeenCalled());
    expect(await potsWhenTold).toBe(0);
    const pots = await db.pots.toArray();
    expect(pots).toHaveLength(1);
    expect(pots[0]).toMatchObject({ name: 'Chicken curry', servings: 4, servingsLeft: 4, cookedGrams: 1000 });
    expect(on.onSaved).toHaveBeenCalledTimes(1);
    expect(on.onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: pots[0]?.id }), intent);
    expect(on.onSaving.mock.calls).toEqual([[true]]);
    expect(await db.cooks.count()).toBe(0);
  });

  it('saves the number on screen, with a name still being typed', async () => {
    const id = await seedEstimate();
    const { user, onSaved } = await show(id);
    const field = await screen.findByRole('textbox', { name: 'Dish name' });
    await user.clear(field);
    await user.type(field, 'Kari mak');
    fireEvent.click(button('More servings'));
    fireEvent.click(button('Save to fridge'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect((await db.pots.toArray())[0]).toMatchObject({ name: 'Kari mak', servings: 5 });
  });

  it('says so when saving fails, keeps the dish, and can try again', async () => {
    const id = await seedEstimate();
    const { user, onSaving, onSaved } = await show(id);
    const broken = vi.spyOn(db.cooks, 'delete').mockImplementation(() => {
      throw new Error('boom');
    });
    await user.click(await screen.findByRole('button', { name: 'Save to fridge' }));
    await waitFor(() => expect(onSaving.mock.calls).toEqual([[true], [false]]));
    expect(useUiStore.getState().toast?.message).toBe("Couldn't save the pot. Try again.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(await db.pots.count()).toBe(0);
    expect(await db.cooks.count()).toBe(1);

    broken.mockRestore();
    await waitFor(() => expect(button('Save to fridge')).toBeEnabled());
    await user.click(button('Save to fridge'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(await db.pots.count()).toBe(1);
  });

  it('is blocked, with the reason, when a row starts needing a weight', async () => {
    const id = await seedEstimate();
    const { user, onBack, onSaving } = await show(id);
    await heading('Servings in the pot');
    await db.cooks.update(id, { ingredients: [...curryRows(), row('Kentang', undefined, 80, 'otherVeg')] });
    expect(await screen.findByText('Say how much went in: Kentang.')).toBeInTheDocument();
    for (const name of ['Save to fridge', 'Make my plate']) {
      expect(button(name)).toBeDisabled();
      expect(button(name)).toHaveAccessibleDescription('Say how much went in: Kentang.');
    }
    await user.click(button('Go back to fix it'));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onSaving).not.toHaveBeenCalled();
  });

  it('is blocked while the oil question is unanswered', async () => {
    const id = await seedEstimate({ oilTbsp: undefined });
    await db.cooks.where('id').equals(id).modify((cook) => {
      delete cook.oilTbsp;
    });
    await show(id);
    expect(await screen.findByText('Answer the cooking oil question.')).toBeInTheDocument();
    expect(button('Save to fridge')).toBeDisabled();
  });
});

describe('ServeStep: setting servings yourself', () => {
  async function offline(patch: Parameters<typeof seedCook>[0] = {}) {
    const id = await seedCook({ oilTbsp: 0, ...patch });
    const env = startFakeQueue({ online: false });
    return { id, env };
  }
  const servingsField = () => screen.getByRole('textbox', { name: 'Servings' });
  const nameField = () => screen.getByRole('textbox', { name: 'Dish name' });

  it('needs a dish name and a number of servings, and no photo', async () => {
    const { id } = await offline({ name: 'New dish', nameFrom: 'default' });
    const { user, onSaving, onSaved } = await show(id);
    expect(await heading('Set servings yourself')).toBeInTheDocument();
    expect(screen.getByText("You're offline.")).toBeInTheDocument();
    expect(nameField()).toHaveValue('');
    expect(servingsField()).toHaveValue('');
    expect(screen.getByText('Whole pot ~2,400 kcal.')).toBeInTheDocument();

    await user.click(button('Save to fridge'));
    expect(screen.getByText('Name the dish first')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number of servings, from 1 to 30')).toBeInTheDocument();
    expect(nameField()).toHaveFocus();

    // The placeholder name isn't a name of your own.
    await user.type(nameField(), 'New dish');
    await user.click(button('Save to fridge'));
    expect(screen.getByText('Name the dish first')).toBeInTheDocument();

    await user.clear(nameField());
    await user.type(nameField(), 'Sayur lodeh');
    for (const wrong of ['0', '31', '2.5', 'six']) {
      await user.clear(servingsField());
      await user.type(servingsField(), wrong);
      await user.click(button('Save to fridge'));
      expect(servingsField()).toHaveAttribute('aria-invalid', 'true');
      expect(servingsField()).toHaveFocus();
    }
    expect(onSaving).not.toHaveBeenCalled();
    expect(await db.pots.count()).toBe(0);

    await user.clear(servingsField());
    await user.type(servingsField(), '6');
    expect(screen.getByText('~400 kcal a serving. Whole pot ~2,400 kcal.')).toBeInTheDocument();
    await user.click(button('Save to fridge'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ name: 'Sayur lodeh' }), 'fridge'));
    const [pot] = await db.pots.toArray();
    expect(pot).toMatchObject({ name: 'Sayur lodeh', servings: 6, cookedOn: await getToday(db) });
    expect(pot?.cookedGrams).toBeUndefined();
  });

  it('has one-tap numbers and − +, and keeps the number and name across a reload', async () => {
    const { id } = await offline();
    const first = await show(id);
    await heading('Set servings yourself');
    const common = within(screen.getByRole('group', { name: 'Common servings' }));
    expect(button('Fewer servings')).toBeDisabled();
    await first.user.click(common.getByRole('button', { name: '8' }));
    expect(common.getByRole('button', { name: '8' })).toHaveAttribute('aria-pressed', 'true');
    await first.user.click(button('More servings'));
    expect(servingsField()).toHaveValue('9');
    await first.user.clear(nameField());
    await first.user.type(nameField(), 'Kari ikan');
    await first.user.tab();
    await waitFor(async () => expect(await storedCook(id)).toMatchObject({ servings: 9, name: 'Kari ikan' }));
    first.unmount();

    await show(id);
    await heading('Set servings yourself');
    expect(servingsField()).toHaveValue('9');
    expect(nameField()).toHaveValue('Kari ikan');
  });

  it('can make a plate straight away', async () => {
    const { id } = await offline({ servings: 4 });
    const { user, onSaved } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Make my plate' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ servings: 4 }), 'plate'));
  });

  it('is blocked, with the reason, while an ingredient needs a weight', async () => {
    const { id } = await offline({ ingredients: [row('Kentang', undefined, 80, 'otherVeg')] });
    await show(id);
    expect(await screen.findByText('Say how much went in: Kentang.')).toBeInTheDocument();
    expect(button('Save to fridge')).toBeDisabled();
    expect(button('Make my plate')).toBeDisabled();
  });

  it('opens from a waiting photo with focus on the form, and goes back to waiting', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    startFakeQueue({ online: false });
    const { user, onSaved } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Set servings myself' }));
    expect(await heading('Set servings yourself')).toHaveFocus();
    await user.click(button('Back to the pot photo'));
    expect(await heading('Waiting to read the pot photo')).toHaveFocus();

    await user.click(button('Set servings myself'));
    await user.click(screen.getByRole('button', { name: '6' }));
    await user.click(button('Save to fridge'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    // The unread photo goes with the cook.
    expect(await db.cookPhotos.count()).toBe(0);
  });

  it('opens from a failed photo, and says why', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id, { status: 'failed', error: 'badResponse' });
    const { user } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Set servings myself' }));
    expect(await heading('Set servings yourself')).toBeInTheDocument();
    expect(screen.getByText("The estimator's answer couldn't be read.")).toBeInTheDocument();
    expect(button('Photograph the pot instead')).toBeInTheDocument();
  });

  it('goes away once the AI can be asked again', async () => {
    const { id, env } = await offline();
    await show(id);
    await heading('Set servings yourself');
    await env.set({ online: true });
    expect(await heading('No pot photo yet')).toBeInTheDocument();
    noHeading('Set servings yourself');
    noButton('Save to fridge');
  });

  it('keeps the form through a retry in the middle of an outage', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    // An earlier photo meets the outage and takes the failure, so the pot photo waits.
    await seedPhoto(id, { kind: 'ingredient', createdAt: '2020-01-01T00:00:00.000Z' });
    await seedPhoto(id);
    const env = startFakeQueue();
    const { user } = await show(id);
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.fail(new EstimateUnavailableError('network', 'down'));
    await user.click(await screen.findByRole('button', { name: 'Set servings myself' }));
    await user.type(servingsField(), '9');

    // The queue tries again.
    await env.set({});
    await waitFor(() => expect(env.calls).toHaveLength(2));
    await waitFor(() => expect(env.queue.getState().readingPhotoId).toBeDefined());
    expect(screen.getByRole('heading', { name: 'Set servings yourself' })).toBeInTheDocument();
    expect(servingsField()).toHaveValue('9');
    env.calls[1]?.fail(new EstimateUnavailableError('network', 'still down'));
    await waitFor(() => expect(env.queue.getState().blocked).toBe('unreachable'));
    expect(screen.getByRole('heading', { name: 'Set servings yourself' })).toBeInTheDocument();

    // A reading that works ends it.
    await env.set({});
    await waitFor(() => expect(env.calls).toHaveLength(3));
    env.calls[2]?.answer(potRead());
    expect(await heading('Servings in the pot')).toBeInTheDocument();
    noHeading('Set servings yourself');
  });

  it('keeps a name still being typed when the form goes', async () => {
    const { id, env } = await offline({ name: 'New dish', nameFrom: 'default' });
    const { user } = await show(id);
    await heading('Set servings yourself');
    await user.type(nameField(), 'Kari ayam');
    await env.set({ online: true });
    expect(await heading('No pot photo yet')).toBeInTheDocument();
    await waitFor(async () => expect(await storedCook(id)).toMatchObject({ name: 'Kari ayam', nameFrom: 'user' }));
  });

  it('doesn’t spring back after the photo is read again and fails', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    const env = startFakeQueue({ online: false });
    const { user } = await show(id);
    await user.click(await screen.findByRole('button', { name: 'Set servings myself' }));
    await env.set({ online: true });
    expect(await heading('Reading the pot photo…')).toBeInTheDocument();
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.fail(new EstimateUnavailableError('badResponse', 'nonsense'));
    expect(await heading("Couldn't count the servings")).toBeInTheDocument();
    noHeading('Set servings yourself');
  });
});
