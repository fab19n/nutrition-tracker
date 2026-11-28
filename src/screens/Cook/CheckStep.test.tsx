/* The check before the pot photo (design/cook-a-meal-spec.md §3.4), on a real database. */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { addTypedRows, moveRow, setRowGrams } from '@/cook/actions';
import { resetAll } from '@/db/actions';
import { db } from '@/db/db';
import type { Id } from '@/domain/types';
import { resetUiState, useUiStore } from '@/state/ui';
import CheckStep from './CheckStep';
import { PHOTO_HINT } from './stepModel';
import { Host, curryRows, potRead, row, seedCook, seedEstimate, seedPhoto, startFakeQueue, stopFakeQueue, storedCook, takeShot } from './stepTestKit';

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

async function show(cookId: Id) {
  const onBack = vi.fn();
  const onPotPhotoAdded = vi.fn();
  render(
    <Host cookId={cookId}>
      {(cook, photos) => <CheckStep cook={cook} photos={photos} onBack={onBack} onPotPhotoAdded={onPotPhotoAdded} />}
    </Host>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Before the pot photo' });
  return { onBack, onPotPhotoAdded, user: userEvent.setup() };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
const oilGroup = () => screen.getByRole('group', { name: /^Cooking oil or ghee/ });
const oilButton = (name: string) => within(oilGroup()).getByRole('button', { name });
const reasons = () => screen.queryByRole('list', { name: 'Before you can carry on' });

describe('CheckStep: cooking oil or ghee', () => {
  it('must be answered before the pot photo, and "None" counts', async () => {
    const id = await seedCook();
    const { user } = await show(id);

    expect(screen.getByText('Chicken curry')).toBeInTheDocument();
    expect(screen.getByText(PHOTO_HINT)).toBeInTheDocument();
    expect(PHOTO_HINT).toBe('Shoot from above at an angle, with the ladle or a spoon in view.');
    expect(button('Photograph the pot')).toBeDisabled();
    expect(button('Photograph the pot')).toHaveAccessibleDescription('Answer the cooking oil question.');
    for (const name of ['None', '1 tbsp', '2 tbsp', '4 tbsp', 'Other']) expect(oilButton(name)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Needed before the pot photo.')).toBeInTheDocument();

    await user.click(oilButton('None'));
    await waitFor(() => expect(button('Photograph the pot')).toBeEnabled());
    expect(oilButton('None')).toHaveAttribute('aria-pressed', 'true');
    expect((await storedCook(id)).oilTbsp).toBe(0);
    expect(reasons()).not.toBeInTheDocument();
  });

  it('says about how much a spoonful answer adds', async () => {
    const id = await seedCook();
    const { user } = await show(id);
    await user.click(oilButton('4 tbsp'));
    expect(await screen.findByText('Adds ~480 kcal to the pot.')).toBeInTheDocument();
    expect(oilButton('4 tbsp')).toHaveAttribute('aria-pressed', 'true');
    expect((await storedCook(id)).oilTbsp).toBe(4);
  });

  it('takes another amount, checks it, and moves focus in and back', async () => {
    const id = await seedCook();
    const { user } = await show(id);

    await user.click(oilButton('Other'));
    const field = screen.getByRole('textbox', { name: 'Oil or ghee, in tablespoons' });
    expect(field).toHaveFocus();
    await user.type(field, 'lots');
    await user.click(button('Use this'));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter tablespoons as a number from 0 to 50');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect((await storedCook(id)).oilTbsp).toBeUndefined();

    await user.clear(field);
    await user.type(field, '1,5{Enter}');
    await waitFor(() => expect(oilButton('Other: 1½ tbsp')).toHaveAttribute('aria-pressed', 'true'));
    expect(oilButton('Other: 1½ tbsp')).toHaveFocus();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect((await storedCook(id)).oilTbsp).toBe(1.5);
  });

  it('doesn’t carry on with the earlier answer while oil typed under Other isn’t used', async () => {
    const id = await seedCook();
    const { user } = await show(id);
    await user.click(oilButton('1 tbsp'));
    await waitFor(() => expect(button('Photograph the pot')).toBeEnabled());

    await user.click(oilButton('Other'));
    await user.type(screen.getByRole('textbox'), '8');
    await user.tab();
    expect(button('Photograph the pot')).toBeDisabled();
    expect(within(reasons()!).getByText('Tap “Use this” to count the oil you typed.')).toBeInTheDocument();
    expect(screen.getByText('Not counted yet. Tap “Use this”.')).toBeInTheDocument();
    for (const name of ['1 tbsp', 'Other']) expect(oilButton(name)).toHaveAttribute('aria-pressed', 'false');

    await user.click(button('Use this'));
    await waitFor(async () => expect((await storedCook(id)).oilTbsp).toBe(8));
    await waitFor(() => expect(oilButton('Other: 8 tbsp')).toHaveAttribute('aria-pressed', 'true'));
    expect(button('Photograph the pot')).toBeEnabled();
  });

  it('shows the oil already listed and asks "Any more?"', async () => {
    const id = await seedCook({ ingredients: [...curryRows(), row('Minyak masak', 27, 900, 'oil', { gramsFrom: 'eye' })] });
    const { user } = await show(id);

    expect(screen.getByText('Minyak masak, about 27 g · ~240 kcal')).toBeInTheDocument();
    expect(screen.getByText("Only count what isn't listed above.")).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Cooking oil or ghee Any more?' })).toBeInTheDocument();
    expect(within(oilGroup()).queryByRole('button', { name: 'None' })).not.toBeInTheDocument();
    await user.click(oilButton('No more'));
    await waitFor(() => expect(button('Photograph the pot')).toBeEnabled());
    expect((await storedCook(id)).oilTbsp).toBe(0);
  });
});

describe('CheckStep: santan, sugar, anything else and water', () => {
  it('shows what is already listed', async () => {
    const id = await seedCook({ ingredients: [...curryRows(), row('Gula melaka', 40, 380, 'other')] });
    await show(id);
    expect(screen.getByText('Santan, 200 g · ~400 kcal')).toBeInTheDocument();
    expect(screen.getByText('Gula melaka, 40 g · ~150 kcal')).toBeInTheDocument();
    expect(screen.getByText(/^In the dish: Ayam, Santan, Gula melaka\. ~2,550 kcal so far\.$/)).toBeInTheDocument();
  });

  it('adds through Type it, and the sheet closes back to the button that opened it', async () => {
    const id = await seedCook({ ingredients: [row('Ayam', 1000, 200, 'meat')] });
    const { user } = await show(id);
    expect(screen.getByText('No santan or sugar listed.')).toBeInTheDocument();

    const opener = button('Add santan');
    await user.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Add santan' });
    expect(within(dialog).getByRole('textbox')).toHaveValue('santan');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(/^Santan/, { selector: 'li' })).toBeInTheDocument();
    expect((await storedCook(id)).ingredients).toHaveLength(2);
    expect(opener).toHaveFocus();

    await user.click(button('Add sugar'));
    expect(within(await screen.findByRole('dialog', { name: 'Add sugar' })).getByRole('textbox')).toHaveValue('sugar');
    await user.keyboard('{Escape}');
    await user.click(button('Add something else'));
    expect(within(await screen.findByRole('dialog', { name: 'Add something else' })).getByRole('textbox')).toHaveValue('');
  });

  it('keeps the water answer, which is optional', async () => {
    const id = await seedCook({ water: undefined });
    const { user } = await show(id);
    const water = within(screen.getByRole('group', { name: 'Water added' }));
    for (const name of ['None', '1–2 cups', 'More']) expect(water.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
    await user.click(water.getByRole('button', { name: '1–2 cups' }));
    await waitFor(() => expect(water.getByRole('button', { name: '1–2 cups' })).toHaveAttribute('aria-pressed', 'true'));
    expect((await storedCook(id)).water).toBe('cups');
    await user.click(water.getByRole('button', { name: 'More' }));
    await waitFor(async () => expect((await storedCook(id)).water).toBe('more'));
  });
});

describe('CheckStep: water that’s already in the list', () => {
  const waterCard = () => within(screen.getByRole('heading', { name: 'Water added' }).parentElement!);

  it('shows it and asks only about the rest, so it isn’t counted twice', async () => {
    const id = await seedCook({ ingredients: [...curryRows(), row('Air', 800, 0, 'liquid')] });
    await show(id);
    expect(waterCard().getByText('Already in the list:')).toBeInTheDocument();
    expect(waterCard().getByText(/^Air, 800 g/)).toBeInTheDocument();
    expect(waterCard().getByText('Any more water besides this?')).toBeInTheDocument();
  });

  it('lists nothing for santan or coconut water, which aren’t plain water', async () => {
    const id = await seedCook({ ingredients: [row('Santan', 200, 200, 'liquid'), row('Air kelapa', 200, 19, 'liquid')] });
    await show(id);
    expect(waterCard().queryByText('Already in the list:')).not.toBeInTheDocument();
  });

  it('doesn’t list water with no weight, which the weight check counts as nothing', async () => {
    const id = await seedCook({ ingredients: [...curryRows(), row('Air', 0, 0, 'liquid', { grams: undefined, per100g: undefined })] });
    await show(id);
    expect(waterCard().queryByText('Already in the list:')).not.toBeInTheDocument();
    expect(waterCard().getByRole('button', { name: 'None' })).toBeInTheDocument();
  });

  it('words the answers as extra water, and reads the question out with them', async () => {
    const id = await seedCook({ ingredients: [...curryRows(), row('Air', 800, 0, 'liquid')] });
    await show(id);
    const group = within(screen.getByRole('group', { name: 'Water added Any more water besides this?' }));
    for (const name of ['No more', '1–2 cups', 'Over 2 cups']) expect(group.getByRole('button', { name })).toBeInTheDocument();
    expect(group.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
  });

  it.each(['cups', 'more'] as const)('asks again when water is typed in after answering "%s"', async (water) => {
    const id = await seedCook({ water });
    await addTypedRows(id, '2 cups air');
    expect(await storedCook(id)).not.toHaveProperty('water');
  });

  it('keeps "None" when water is typed in, and the answer when something else is', async () => {
    const none = await seedCook({ water: 'none' });
    await addTypedRows(none, '2 cups air');
    expect((await storedCook(none)).water).toBe('none');
    const other = await seedCook({ water: 'cups' });
    await addTypedRows(other, '200 g santan');
    expect((await storedCook(other)).water).toBe('cups');
  });

  it('gives the other dish’s water answer back when a move of water is undone', async () => {
    const water = row('Air', 800, 0, 'liquid');
    const from = await seedCook({ ingredients: [water] });
    const to = await seedCook({ water: 'cups' });
    const undo = await moveRow(from, water.id, to);
    expect(await storedCook(to)).not.toHaveProperty('water');
    await undo?.();
    expect((await storedCook(to)).water).toBe('cups');
  });

  it('asks again when a row edit gives listed water its weight, and Undo restores the answer', async () => {
    const water = row('Air', 0, 0, 'liquid', { grams: undefined, per100g: { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 } });
    const id = await seedCook({ ingredients: [...curryRows(), water], water: 'cups' });
    const undo = await setRowGrams(id, water.id, 800);
    expect(await storedCook(id)).not.toHaveProperty('water');
    await undo?.();
    expect((await storedCook(id)).water).toBe('cups');
  });

  it('keeps the answer when water that was already listed only changes weight', async () => {
    const water = row('Air', 800, 0, 'liquid');
    const id = await seedCook({ ingredients: [water], water: 'cups' });
    await setRowGrams(id, water.id, 900);
    expect((await storedCook(id)).water).toBe('cups');
  });

  it('says not to count water that was drained off', async () => {
    const id = await seedCook();
    await show(id);
    expect(waterCard().getByText('Water adds no kcal. It only helps check the cooked weight. Don’t count water you drained off.')).toBeInTheDocument();
  });
});

describe('CheckStep: "Same one, or more?"', () => {
  async function seedRepeat() {
    const first = row('Ayam', 500, 200, 'meat');
    const again = row('Ayam kampung', 450, 200, 'meat', { gramsFrom: 'eye', duplicateOf: first.id });
    return seedCook({ ingredients: [first, again], oilTbsp: 0 });
  }

  it('reminds without blocking; "Same one" removes the newer row and can be undone', async () => {
    const id = await seedRepeat();
    const { user } = await show(id);
    expect(screen.getByRole('heading', { name: 'Same one, or more?' })).toBeInTheDocument();
    expect(screen.getByText('Ayam kampung, about 450 g looks like Ayam, 500 g, already added.')).toBeInTheDocument();
    expect(button('Photograph the pot')).toBeEnabled();

    await user.click(button('Same one: Ayam kampung'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Same one, or more?' })).not.toBeInTheDocument());
    expect((await storedCook(id)).ingredients.map((r) => r.name)).toEqual(['Ayam']);
    expect(screen.getByRole('heading', { name: 'Cooking oil or ghee' })).toHaveFocus();
    expect(useUiStore.getState().toast?.message).toBe('Counted Ayam kampung once');
    useUiStore.getState().toast?.undo?.();
    expect(await screen.findByRole('heading', { name: 'Same one, or more?' })).toBeInTheDocument();
  });

  it('"More" keeps both and stops asking', async () => {
    const id = await seedRepeat();
    const { user } = await show(id);
    await user.click(button('More: Ayam kampung'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Same one, or more?' })).not.toBeInTheDocument());
    const rows = (await storedCook(id)).ingredients;
    expect(rows).toHaveLength(2);
    expect(rows[1]?.duplicateOf).toBeUndefined();
  });
});

describe('CheckStep: what stops you carrying on', () => {
  it('waits for an ingredient photo, and says why it isn’t being read', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id, { kind: 'ingredient' });
    const env = startFakeQueue({ online: false });
    await show(id);
    expect(
      await screen.findByText("An ingredient photo is still waiting or being read. You're offline. Wait, type it instead or remove it."),
    ).toBeInTheDocument();
    expect(button('Photograph the pot')).toBeDisabled();
    expect(button('Set servings myself')).toBeDisabled();
    expect(env.calls).toHaveLength(0);
  });

  it('opens up once the waiting photo has been read', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id, { kind: 'ingredient' });
    const env = startFakeQueue();
    await show(id);
    expect(await screen.findByText('An ingredient photo is still waiting or being read.')).toBeInTheDocument();
    await waitFor(() => expect(env.calls).toHaveLength(1));
    env.calls[0]?.answer({
      foods: [
        {
          name: 'Kentang',
          gramsSeen: 300,
          packGrams: null,
          gramsFrom: 'eye',
          count: null,
          per100g: { kcal: 80, proteinG: 2, carbsG: 17, fatG: 0 },
          per100From: 'estimate',
          group: 'otherVeg',
          duplicateOf: null,
          confidence: 'high',
        },
      ],
    });
    await waitFor(() => expect(button('Photograph the pot')).toBeEnabled());
  });

  it('names a failed photo, a missing amount and the oil question together', async () => {
    const id = await seedCook({ ingredients: [row('Cooking oil', undefined, 900, 'oil', { packGrams: 900 }), row('Beras', undefined, 360, 'rawGrain')] });
    await seedPhoto(id, { kind: 'ingredient', status: 'failed', error: 'badResponse' });
    await show(id);
    const list = reasons();
    expect(list).toBeInTheDocument();
    expect(within(list!).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      "An ingredient photo couldn't be read. Try it again, type it instead or remove it.",
      'Say how much went in: Cooking oil and Beras.',
      'Answer the cooking oil question.',
    ]);
    expect(screen.getByText('Cooking oil, amount not set yet')).toBeInTheDocument();
    expect(button('Photograph the pot')).toBeDisabled();
    expect(list!.textContent).not.toMatch(/badResponse|needsAmount|photoFailed/);
  });

  it('needs at least one ingredient', async () => {
    const id = await seedCook({ ingredients: [], oilTbsp: 0 });
    await show(id);
    expect(screen.getByText('Add at least one ingredient.')).toBeInTheDocument();
    expect(screen.getByText('Nothing in the dish yet.')).toBeInTheDocument();
    expect(button('Photograph the pot')).toBeDisabled();
  });

  it('goes back', async () => {
    const id = await seedCook();
    const { user, onBack } = await show(id);
    await user.click(button('Back to ingredients'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('CheckStep: the pot photo', () => {
  it('opens the camera, stores the shot as the pot photo and moves on', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    const { user, onPotPhotoAdded } = await show(id);
    const input = screen.getByLabelText('Photo of the pot');
    expect(input).toHaveAttribute('accept', 'image/*');
    expect(input).toHaveAttribute('capture', 'environment');
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    await user.click(button('Photograph the pot'));
    expect(opened.mock.contexts[0]).toBe(input);

    takeShot(input);
    await waitFor(() => expect(onPotPhotoAdded).toHaveBeenCalledTimes(1));
    expect(await db.cookPhotos.where('cookId').equals(id).toArray()).toMatchObject([{ kind: 'pot', status: 'waiting' }]);
  });

  it('does nothing when the camera is cancelled', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    const { onPotPhotoAdded } = await show(id);
    screen.getByLabelText('Photo of the pot').dispatchEvent(new Event('change', { bubbles: true }));
    expect(onPotPhotoAdded).not.toHaveBeenCalled();
    expect(await db.cookPhotos.count()).toBe(0);
  });

  it('says so when the photo can’t be kept, and stays', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    const { onPotPhotoAdded } = await show(id);
    vi.spyOn(db.cookPhotos, 'add').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    takeShot(screen.getByLabelText('Photo of the pot'));
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("Couldn't keep that photo. Try again."));
    expect(onPotPhotoAdded).not.toHaveBeenCalled();
  });

  it('offers the servings it already has without a new photo', async () => {
    const id = await seedEstimate({}, potRead());
    const { user, onPotPhotoAdded } = await show(id);
    expect(screen.getByText('A new photo replaces the servings you have now.')).toBeInTheDocument();
    expect(button('Take a new pot photo')).toBeEnabled();
    noButton('Photograph the pot');
    noButton('Set servings myself');
    await user.click(button('See servings'));
    expect(onPotPhotoAdded).toHaveBeenCalledTimes(1);
    expect((await storedCook(id)).potEstimate).toBeDefined();
  });

  it('goes back to a pot photo still waiting', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    await seedPhoto(id);
    const { user, onPotPhotoAdded } = await show(id);
    noButton('Set servings myself');
    await user.click(button('Back to the pot photo'));
    expect(onPotPhotoAdded).toHaveBeenCalledTimes(1);
    expect(await db.cookPhotos.count()).toBe(1);
  });

  it('offers servings by hand only while the AI is unavailable', async () => {
    const id = await seedCook({ oilTbsp: 0 });
    const env = startFakeQueue({ signedOut: true });
    const { user, onPotPhotoAdded } = await show(id);
    expect(await screen.findByRole('button', { name: 'Set servings myself' })).toBeEnabled();
    expect(
      screen.getByText("You're signed out. Sign in under Settings to use AI estimates. You can set the servings yourself, or take the photo now and it waits."),
    ).toBeInTheDocument();
    expect(button('Photograph the pot')).toBeEnabled();
    await user.click(button('Set servings myself'));
    expect(onPotPhotoAdded).toHaveBeenCalledTimes(1);

    await env.set({ signedOut: false });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Set servings myself' })).not.toBeInTheDocument());
  });
});
