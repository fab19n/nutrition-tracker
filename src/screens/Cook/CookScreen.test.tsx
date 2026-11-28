/*
 * The cooking screen's shell: /cook/new, the header and tabs, the step in the address, and what
 * happens when a dish is saved, discarded or gone. The two later steps are stand-ins here (they
 * have their own tests), so this pins down the contract the shell keeps with them.
 */
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { addTypedRows, createCook, discardCook, saveCookAsPot } from '@/cook/actions';
import { db } from '@/db/db';
import { resetAll } from '@/db/actions';
import { createPot } from '@/db/pots';
import { resetUiState, useUiStore } from '@/state/ui';
import { SLOW, fakeObjectUrls, findRow, pathOf, renderCook, seedCook, seedPhoto, storedCook, textRow, weighed } from './collectTestKit';

const kick = vi.hoisted(() => vi.fn());

vi.mock('@/cook/appQueue', () => {
  const idle = {};
  return {
    useCookQueueState: () => idle,
    kickCookQueue: () => kick(),
    retryCookPhoto: () => Promise.resolve(false),
  };
});

vi.mock('./CheckStep', () => ({
  default: (props: { cook: { name: string }; photos: unknown[]; onBack(): void; onPotPhotoAdded(): void }) => (
    <div>
      <p>
        Check step for {props.cook.name} with {props.photos.length} photos
      </p>
      <button type="button" onClick={props.onBack}>
        Step back
      </button>
      <button type="button" onClick={props.onPotPhotoAdded}>
        Pot photo taken
      </button>
    </div>
  ),
}));

vi.mock('./ServeStep', async () => {
  const { saveCookAsPot: save } = await import('@/cook/actions');
  return {
    default: (props: {
      cook: { id: string; name: string };
      onBack(): void;
      onRetakePhoto(): void;
      onSaving(saving: boolean): void;
      onSaved(pot: unknown, intent: 'fridge' | 'plate'): void;
    }) => {
      const finish = async (intent: 'fridge' | 'plate') => {
        props.onSaving(true);
        const pot = await save(props.cook.id, { servings: 4 });
        // The database's news of the deletion lands before the screen is told it's saved.
        await new Promise((resolve) => setTimeout(resolve, 150));
        props.onSaved(pot, intent);
      };
      return (
        <div>
          <p>Serve step for {props.cook.name}</p>
          <button type="button" onClick={props.onBack}>
            Step back
          </button>
          <button type="button" onClick={props.onRetakePhoto}>
            Retake
          </button>
          <button type="button" onClick={() => void finish('fridge')}>
            Save to fridge
          </button>
          <button type="button" onClick={() => void finish('plate')}>
            Save for my plate
          </button>
          <button type="button" onClick={() => props.onSaving(true)}>
            Start saving
          </button>
          <button type="button" onClick={() => props.onSaving(false)}>
            Saving failed
          </button>
        </div>
      );
    },
  };
});

beforeEach(async () => {
  fakeObjectUrls();
  kick.mockClear();
  resetUiState();
  await resetAll();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await resetAll();
});

const heading = (name: string) => screen.findByRole('heading', { level: 1, name }, SLOW);
const tabs = () => screen.getByRole('navigation', { name: "Dishes you're cooking" });
const tabNames = () =>
  within(tabs())
    .getAllByRole('button')
    .map((button) => button.textContent);

/** A cook ready to be saved by hand (a name, a row, the oil answered). */
const savable = (name: string) => seedCook(name, [weighed('Ayam', 900, 200)], { oilTbsp: 0 });

describe('/cook/new', () => {
  it('makes one cook and takes its own address, even when React runs effects twice', async () => {
    const { router } = renderCook(['/', '/cook/new'], { strict: true });
    expect(await heading('New dish')).toBeInTheDocument();
    const cooks = await db.cooks.toArray();
    expect(cooks).toHaveLength(1);
    expect(pathOf(router)).toBe(`/cook/${cooks[0]?.id}`);
    expect(router.state.historyAction).toBe('REPLACE');

    // Back leaves the cooking screen: /cook/new isn't left behind to make another.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Today at /')).toBeInTheDocument();
    expect(await db.cooks.count()).toBe(1);
  });

  it('cooks a saved recipe again, once, with its rows', async () => {
    const pot = await createPot({ name: 'Kari ayam', recipeText: '900 g ayam', ingredients: [weighed('Ayam', 900, 200)], servings: 6 });
    const { router } = renderCook([`/cook/new?recipe=${pot.id}`], { strict: true });
    expect(await heading('Kari ayam')).toBeInTheDocument();
    expect(await findRow('Ayam')).toHaveTextContent('900 g · from the scale');
    expect(screen.getByText("Cooking this recipe again. Change what's different.")).toBeInTheDocument();
    const cooks = await db.cooks.toArray();
    expect(cooks).toHaveLength(1);
    expect(cooks[0]).toMatchObject({ fromRecipePotId: pot.id });
    expect(cooks[0]?.servings).toBeUndefined();
    expect(pathOf(router)).toBe(`/cook/${cooks[0]?.id}`);
    // Opened straight from a link: there's nothing behind, even after the address changed.
    expect(screen.getByRole('button', { name: 'Back to Today' })).toBeInTheDocument();
  });

  it('says when the recipe has gone, and starts a new dish when asked', async () => {
    const user = userEvent.setup();
    renderCook(['/cook/new?recipe=nope']);
    expect(await screen.findByText("That recipe isn't here any more", undefined, SLOW)).toBeInTheDocument();
    expect(await db.cooks.count()).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Start a new dish' }));
    expect(await heading('New dish')).toBeInTheDocument();
    expect(await db.cooks.count()).toBe(1);
  });
});

describe('a dish', () => {
  it('shows the same dish again after a reload, and looks at the queue on arrival', async () => {
    const cook = await savable('Chicken curry');
    const first = renderCook([`/cook/${cook.id}`]);
    expect(await findRow('Ayam')).toBeInTheDocument();
    expect(kick).toHaveBeenCalledTimes(1);
    first.unmount();
    renderCook([`/cook/${cook.id}`]);
    expect(await heading('Chicken curry')).toBeInTheDocument();
    expect(await findRow('Ayam')).toHaveTextContent('~1,800 kcal');
  });

  it('counts a visit, so "Continue cooking" opens the dish used last', async () => {
    const curry = await savable('Chicken curry');
    const rice = await savable('Rice');
    renderCook([`/cook/${curry.id}`]);
    await expect.poll(async () => (await storedCook(curry.id)).updatedAt > rice.updatedAt).toBe(true);
  });

  it('says so when the dish isn’t here, and offers a new one or the others', async () => {
    const user = userEvent.setup();
    const rice = await savable('Rice');
    const { router } = renderCook(['/cook/gone']);
    expect(await screen.findByText("This dish isn't here", undefined, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename dish' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Continue cooking · Rice' }));
    expect(await heading('Rice')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${rice.id}`);
  });

  it('starts a new dish from the missing one', async () => {
    const user = userEvent.setup();
    renderCook(['/cook/gone']);
    await user.click(await screen.findByRole('button', { name: 'Start a new dish' }, SLOW));
    expect(await heading('New dish')).toBeInTheDocument();
  });

  it('notices a dish discarded elsewhere', async () => {
    const cook = await savable('Rice');
    renderCook([`/cook/${cook.id}`]);
    await heading('Rice');
    await act(() => discardCook(cook.id));
    expect(await screen.findByText("This dish isn't here", undefined, SLOW)).toBeInTheDocument();
  });
});

describe('back', () => {
  it('goes back where you came from', async () => {
    const user = userEvent.setup();
    const cook = await savable('Rice');
    const { router } = renderCook(['/more/pots', `/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Back' }, SLOW));
    await expect.poll(() => pathOf(router)).toBe('/more/pots');
  });

  it('goes to Today from a dish opened by its address, even after changing tabs', async () => {
    const user = userEvent.setup();
    const curry = await savable('Chicken curry');
    await savable('Rice');
    const { router } = renderCook([{ pathname: `/cook/${curry.id}`, key: 'default' } as unknown as string]);
    await heading('Chicken curry');
    await user.click(await within(tabs()).findByRole('button', { name: /^Rice/ }));
    await heading('Rice');
    await user.click(screen.getByRole('button', { name: 'Back to Today' }));
    await expect.poll(() => pathOf(router)).toBe('/');
  });
});

describe('the dish name', () => {
  it('is yours once you type it', async () => {
    const user = userEvent.setup();
    const cook = await createCook();
    renderCook([`/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Rename dish' }, SLOW));
    const field = screen.getByLabelText('Dish name');
    // Nobody has named it yet: nothing to delete first.
    expect(field).toHaveValue('');
    expect(field).toHaveFocus();
    await user.type(field, 'Chicken curry{Enter}');
    expect(await heading('Chicken curry')).toBeInTheDocument();
    await expect.poll(async () => (await storedCook(cook.id)).nameFrom).toBe('user');
    expect(screen.getByRole('button', { name: 'Rename dish' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Snap for Chicken curry' })).toBeInTheDocument();
  });

  it('is saved by tapping elsewhere, and left alone by Escape and Cancel', async () => {
    const user = userEvent.setup();
    const cook = await savable('Rice');
    renderCook([`/cook/${cook.id}`]);
    const rename = async () => user.click(await screen.findByRole('button', { name: 'Rename dish' }, SLOW));

    await rename();
    await user.clear(screen.getByLabelText('Dish name'));
    await user.type(screen.getByLabelText('Dish name'), 'Nope{Escape}');
    expect(await heading('Rice')).toBeInTheDocument();

    await rename();
    await user.type(screen.getByLabelText('Dish name'), 'Nope');
    await user.click(screen.getByRole('button', { name: 'Cancel renaming' }));
    expect(await heading('Rice')).toBeInTheDocument();
    expect((await storedCook(cook.id)).name).toBe('Rice');

    await rename();
    await user.clear(screen.getByLabelText('Dish name'));
    await user.type(screen.getByLabelText('Dish name'), 'Nasi lemak');
    await user.click(screen.getByRole('heading', { name: 'Ingredients' }));
    expect(await heading('Nasi lemak')).toBeInTheDocument();
  });

  it('keeps a name that arrived while the untouched field was open', async () => {
    const user = userEvent.setup();
    const cook = await createCook();
    renderCook([`/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Rename dish' }, SLOW));
    await act(() => db.cooks.update(cook.id, { name: 'Ayam masak merah', nameFrom: 'ai' }));
    // The new name is on screen (the hidden heading) before Save: the case that once wiped it.
    expect(await heading('Ayam masak merah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await heading('Ayam masak merah')).toBeInTheDocument();
    await expect.poll(async () => (await db.cooks.get(cook.id))?.name, SLOW).toBe('Ayam masak merah');
  });
});

describe('tabs', () => {
  it('has one per dish in the order started, with counts and the day when it wasn’t today', async () => {
    const curry = await savable('Chicken curry');
    await seedCook('Sayur', [textRow('Kangkung', '1 ikat', 40), textRow('Belacan', '1 sudu', 20)]);
    await db.cooks.update(curry.id, { startedAt: new Date(Date.now() - 24 * 3600_000).toISOString() });
    const blank = await createCook();
    renderCook([`/cook/${blank.id}`]);
    await heading('New dish');
    await expect.poll(tabNames, SLOW).toEqual([
      'Chicken curry 1 ingredient · started yesterday',
      'Sayur 2 ingredients',
      'New dish No ingredients yet',
      'New dish',
    ]);
    expect(within(tabs()).getByRole('button', { name: /No ingredients yet/ })).toHaveAttribute('aria-current', 'page');
  });

  it('switches dishes in place, so Back doesn’t walk through them', async () => {
    const user = userEvent.setup();
    const curry = await savable('Chicken curry');
    const rice = await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const { router } = renderCook(['/more/pots', `/cook/${curry.id}`]);
    await findRow('Ayam');
    const tab = await within(tabs()).findByRole('button', { name: /^Rice/ });
    await user.click(tab);
    expect(await findRow('Beras')).toBeInTheDocument();
    expect(screen.queryByRole('listitem', { name: 'Ayam' })).not.toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${rice.id}`);
    expect(within(tabs()).getByRole('button', { name: /^Rice/ })).toHaveFocus();
    await expect.poll(async () => (await storedCook(rice.id)).updatedAt > (await storedCook(curry.id)).updatedAt).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await expect.poll(() => pathOf(router)).toBe('/more/pots');
  });

  it('starts another dish, and doesn’t pile up blank ones', async () => {
    const user = userEvent.setup();
    const curry = await savable('Chicken curry');
    const { router } = renderCook([`/cook/${curry.id}`]);
    await findRow('Ayam');
    await user.click(screen.getByRole('button', { name: 'Start a new dish' }));
    expect(await heading('New dish')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Snap for New dish' })).toBeInTheDocument();
    const second = pathOf(router);
    expect(second).not.toBe(`/cook/${curry.id}`);
    await user.click(screen.getByRole('button', { name: 'Start a new dish' }));
    await expect.poll(() => useUiStore.getState().toast?.message).toBe('This dish is still empty. Add something to it first.');
    await user.click(screen.getByRole('button', { name: 'Start a new dish' }));
    expect(await db.cooks.count()).toBe(2);
    expect(pathOf(router)).toBe(second);
  });
});

describe('steps', () => {
  it('keeps the step in the address: Done cooking opens the check, its Back returns', async () => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    const { router } = renderCook(['/', `/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Done cooking' }, SLOW));
    expect(await screen.findByText('Check step for Chicken curry with 0 photos')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${cook.id}?step=check`);
    // The step has its own header: the shell adds none, and no tabs.
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pot photo taken' }));
    expect(await screen.findByText('Serve step for Chicken curry')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${cook.id}?step=serve`);

    await user.click(screen.getByRole('button', { name: 'Retake' }));
    expect(pathOf(router)).toBe(`/cook/${cook.id}?step=check`);

    await user.click(screen.getByRole('button', { name: 'Step back' }));
    expect(await findRow('Ayam')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${cook.id}`);
    // The step was popped, not stacked: one more Back leaves the dish.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await expect.poll(() => pathOf(router)).toBe('/');
  });

  it('comes back to the same step after a reload, and Back goes to the ingredients', async () => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    const { router } = renderCook([`/cook/${cook.id}?step=serve`]);
    expect(await screen.findByText('Serve step for Chicken curry', undefined, SLOW)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Step back' }));
    expect(await findRow('Ayam')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${cook.id}`);
  });

  it('offers the servings again once a pot photo is there and nothing is left to settle', async () => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    await seedPhoto(cook.id, { kind: 'pot', status: 'done' });
    const { router } = renderCook([`/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Back to your pot photo' }, SLOW));
    expect(pathOf(router)).toBe(`/cook/${cook.id}?step=serve`);
  });

  it('shows the missing dish for a step of a dish that has gone', async () => {
    renderCook(['/cook/gone?step=serve']);
    expect(await screen.findByText("This dish isn't here", undefined, SLOW)).toBeInTheDocument();
  });
});

describe('saving', () => {
  async function saveFrom(name: 'Save to fridge' | 'Save for my plate', cookId: string) {
    const user = userEvent.setup();
    const rendered = renderCook([`/cook/${cookId}?step=serve`]);
    await user.click(await screen.findByRole('button', { name }, SLOW));
    // The cook has gone from the database; the step stays until the screen moves on.
    await expect.poll(() => db.cooks.get(cookId)).toBeUndefined();
    expect(screen.queryByText("This dish isn't here")).not.toBeInTheDocument();
    return { user, ...rendered };
  }

  it('never shows "isn’t here" and opens the pot when no other dish is cooking', async () => {
    const cook = await savable('Chicken curry');
    const { router } = await saveFrom('Save to fridge', cook.id);
    expect(await screen.findByText(/^Pot at \/more\/pots\//, undefined, SLOW)).toBeInTheDocument();
    const [pot] = await db.pots.toArray();
    expect(pathOf(router)).toBe(`/more/pots/${pot?.id}`);
    expect(useUiStore.getState().toast?.message).toBe('Pot saved · ~450 kcal a serving');
  });

  it('shows the way back to the other dishes', async () => {
    const curry = await savable('Chicken curry');
    const rice = await savable('Rice');
    const { user, router } = await saveFrom('Save to fridge', curry.id);
    const title = await screen.findByRole('heading', { name: 'Chicken curry is in the fridge' }, SLOW);
    expect(title).toHaveFocus();
    expect(screen.getByText('About 4 servings · ~450 kcal a serving')).toBeInTheDocument();
    expect(screen.queryByText("This dish isn't here")).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename dish' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Continue cooking · Rice' }));
    expect(await heading('Rice')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${rice.id}`);
  });

  /** A dish whose pot photo is ten days old: saving it makes a pot that has already cleared. */
  const stale = async (name: string) => {
    const cook = await savable(name);
    await db.cooks.update(cook.id, {
      potEstimate: {
        photoId: 'gone',
        takenAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
        isCookedFood: true,
        dishName: name,
        cookedGrams: { low: 900, likely: 1000, high: 1100 },
        servingGrams: 250,
        basis: '',
        notInList: [],
        confidence: 'medium',
      },
      servings: 4,
    });
    return cook;
  };

  it('doesn’t say a cleared pot is in the fridge, or offer it for a plate', async () => {
    const curry = await stale('Chicken curry');
    await savable('Rice');
    await saveFrom('Save for my plate', curry.id);
    expect(await screen.findByRole('heading', { name: 'Chicken curry is saved, already cleared' }, SLOW)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make my plate' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue cooking · Rice' })).toBeInTheDocument();
  });

  it('opens a cleared pot, saying so, when no other dish is cooking', async () => {
    const curry = await stale('Chicken curry');
    await saveFrom('Save to fridge', curry.id);
    expect(await screen.findByText(/^Pot at \/more\/pots\//, undefined, SLOW)).toBeInTheDocument();
    expect(useUiStore.getState().toast?.message).toBe('Saved Chicken curry as a cleared pot');
  });

  it('goes from the saved dish to its pot or to Make my plate', async () => {
    const curry = await savable('Chicken curry');
    await savable('Rice');
    const { user } = await saveFrom('Save to fridge', curry.id);
    await user.click(await screen.findByRole('button', { name: 'Make my plate' }, SLOW));
    const [pot] = await db.pots.toArray();
    expect(screen.getByText('Plate at /log/pots')).toBeInTheDocument();
    expect(screen.getByTestId('probe-state')).toHaveTextContent(JSON.stringify({ savedPotId: pot?.id }));
  });

  it('goes straight to Make my plate, naming the pot just saved', async () => {
    const curry = await savable('Chicken curry');
    await savable('Rice');
    await saveFrom('Save for my plate', curry.id);
    expect(await screen.findByText('Plate at /log/pots', undefined, SLOW)).toBeInTheDocument();
    expect(useUiStore.getState().toast?.message).toBe('Saved to the fridge');
    const [pot] = await db.pots.toArray();
    expect(screen.getByTestId('probe-state')).toHaveTextContent(JSON.stringify({ savedPotId: pot?.id }));
  });

  // The step is a history entry above the ingredients': saving must leave neither behind.
  it.each([
    ['the only dish, to its pot', 'Save to fridge', false, /^Pot at /],
    ['the only dish, to Make my plate', 'Save for my plate', false, /^Plate at /],
    ['one of two dishes, to the saved panel', 'Save to fridge', true, 'Chicken curry is in the fridge'],
  ] as const)('leaves no Back onto a saved dish: %s', async (_case, name, another, shown) => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    if (another) await savable('Rice');
    const { router } = renderCook(['/', `/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Done cooking' }, SLOW));
    await user.click(await screen.findByRole('button', { name: 'Pot photo taken' }, SLOW));
    await user.click(await screen.findByRole('button', { name }, SLOW));
    expect(await screen.findByText(shown, undefined, SLOW)).toBeInTheDocument();
    expect(screen.queryByText("This dish isn't here")).not.toBeInTheDocument();

    await act(() => router.navigate(-1));
    expect(await screen.findByText('Today at /', undefined, SLOW)).toBeInTheDocument();
    expect(pathOf(router)).toBe('/');
  });

  it('carries on with the dish when saving fails', async () => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    renderCook([`/cook/${cook.id}?step=serve`]);
    await user.click(await screen.findByRole('button', { name: 'Start saving' }, SLOW));
    await user.click(screen.getByRole('button', { name: 'Saving failed' }));
    // Not leaving any more: if it goes now, the screen says so.
    await act(() => discardCook(cook.id));
    expect(await screen.findByText("This dish isn't here", undefined, SLOW)).toBeInTheDocument();
  });

  it('makes no second pot from a dish already saved', async () => {
    const cook = await savable('Chicken curry');
    await saveCookAsPot(cook.id, { servings: 4 });
    renderCook([`/cook/${cook.id}`]);
    expect(await screen.findByText("This dish isn't here", undefined, SLOW)).toBeInTheDocument();
    expect(await db.pots.count()).toBe(1);
  });
});

describe('Discard dish', () => {
  it('asks first, and Cancel keeps everything', async () => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    await seedPhoto(cook.id);
    renderCook([`/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Discard dish' }, SLOW));
    const dialog = screen.getByRole('alertdialog', { name: 'Discard this dish?' });
    expect(dialog).toHaveTextContent("Chicken curry, with 1 ingredient and 1 photo, will be deleted. This can't be undone.");
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(await db.cooks.count()).toBe(1);
    expect(screen.getByRole('button', { name: 'Discard dish' })).toHaveFocus();
  });

  it('moves to another dish without flashing the missing one', async () => {
    const user = userEvent.setup();
    const rice = await savable('Rice');
    const curry = await savable('Chicken curry');
    await seedPhoto(curry.id);
    const { router } = renderCook([`/cook/${curry.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Discard dish' }, SLOW));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(await heading('Rice')).toBeInTheDocument();
    expect(screen.queryByText("This dish isn't here")).not.toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${rice.id}`);
    expect(await db.cooks.count()).toBe(1);
    expect(await db.cookPhotos.count()).toBe(0);
    expect(useUiStore.getState().toast?.message).toBe('Discarded Chicken curry');
  });

  it('leaves the screen after the only dish', async () => {
    const user = userEvent.setup();
    const cook = await savable('Chicken curry');
    const { router } = renderCook(['/', `/cook/${cook.id}`]);
    await user.click(await screen.findByRole('button', { name: 'Discard dish' }, SLOW));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    await expect.poll(() => pathOf(router)).toBe('/');
    expect(await db.cooks.count()).toBe(0);
  });

  it('isn’t offered on a blank dish', async () => {
    const cook = await createCook();
    renderCook([`/cook/${cook.id}`]);
    await heading('New dish');
    expect(screen.queryByRole('button', { name: 'Discard dish' })).not.toBeInTheDocument();
    await act(() => addTypedRows(cook.id, '500 g ayam'));
    expect(await screen.findByRole('button', { name: 'Discard dish' }, SLOW)).toBeInTheDocument();
  });
});
