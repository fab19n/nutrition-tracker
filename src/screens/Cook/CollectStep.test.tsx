/*
 * Collecting ingredients (design/cook-a-meal-spec.md §3.2, §3.3, §5), over a real database: the
 * camera, photo rows through the real queue with a fake AI, the queue's banner, what a row asks,
 * the row actions, Type it, the total and "Done cooking".
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { CookQueue } from '@/cook/queue';
import type { CookPhotoError } from '@/cook/types';
import { typedRows } from '@/cook/ingredients';
import { resetAll } from '@/db/actions';
import { db } from '@/db/db';
import type { Id } from '@/domain/types';
import { fmtTime } from '@/domain/format';
import { EstimateUnavailableError } from '@/estimate/errors';
import { resetUiState, useUiStore } from '@/state/ui';
import {
  SLOW,
  fakeObjectUrls,
  findRow,
  food,
  pathOf,
  renderCook,
  seedCook,
  seedPhoto,
  startFakeAi,
  storedCook,
  storedRows,
  takeShot,
  textRow,
  weighed,
  type AiCall,
} from './collectTestKit';
import { PHOTO_ERROR_TEXT, ROUGH_GUESS_NOTE } from './cookModel';

type QueueStateMock = ReturnType<(typeof import('./collectTestKit'))['createQueueStateMock']>;

const queueState = vi.hoisted(() => ({ current: null as QueueStateMock | null, kick: vi.fn<() => void>() }));

vi.mock('@/cook/appQueue', async () => {
  const { createQueueStateMock } = await vi.importActual<typeof import('./collectTestKit')>('./collectTestKit');
  const { retryPhotoIn } = await import('@/cook/cooks');
  const { db: appDb } = await import('@/db/db');
  const { useSyncExternalStore } = await import('react');
  const store = createQueueStateMock();
  queueState.current = store;
  return {
    useCookQueueState: () => useSyncExternalStore(store.subscribe, store.get, store.get),
    kickCookQueue: () => queueState.kick(),
    retryCookPhoto: (photoId: string) => retryPhotoIn(appDb, photoId),
  };
});

vi.mock('./CheckStep', () => ({ default: () => <p>The check step</p> }));
vi.mock('./ServeStep', () => ({ default: () => <p>The servings step</p> }));

function setQueue(state: Parameters<NonNullable<typeof queueState.current>['set']>[0]) {
  queueState.current?.set(state);
}

let ai: { calls: AiCall[]; queue: CookQueue } | null = null;

function withAi() {
  ai = startFakeAi();
  return ai;
}

async function nextCall(calls: AiCall[], index = 0): Promise<AiCall> {
  await waitFor(() => expect(calls.length).toBeGreaterThan(index), SLOW);
  return calls[index] as AiCall;
}

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  fakeObjectUrls();
  fetchSpy = vi.fn(() => Promise.reject(new Error('No network in tests')));
  vi.stubGlobal('fetch', fetchSpy);
  queueState.current?.reset();
  queueState.kick.mockClear();
  resetUiState();
  await resetAll();
});

afterEach(async () => {
  await ai?.queue.dispose();
  ai = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await resetAll();
});

const open = async (cookId: Id) => {
  const user = userEvent.setup();
  const rendered = renderCook(['/', `/cook/${cookId}`]);
  await screen.findByRole('heading', { level: 2, name: 'Ingredients' }, SLOW);
  return { user, ...rendered };
};

const rowNow = (name: string | RegExp) => screen.getByRole('listitem', { name });
const noRow = (name: string | RegExp) => expect(screen.queryByRole('listitem', { name })).not.toBeInTheDocument();
const total = () => screen.getByText('Whole pot so far').parentElement?.querySelector('output')?.textContent;
const toast = () => useUiStore.getState().toast;
const undo = () => act(async () => toast()?.undo?.());
const sheet = (name: string | RegExp) => screen.getByRole('dialog', { name });

/** Opens a row's "More options" and picks one. */
async function rowAction(user: UserEvent, row: string, action: string) {
  await user.click(screen.getByRole('button', { name: `More options for ${row}` }));
  await user.click(within(sheet(row)).getByRole('button', { name: action }));
}

describe('the camera', () => {
  it('names the dish on the button and asks for the back camera', async () => {
    const cook = await seedCook('Chicken curry');
    const { user } = await open(cook.id);
    const input = screen.getByLabelText('Ingredient photo');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', 'image/*');
    expect(input).toHaveAttribute('capture', 'environment');
    const click = vi.spyOn(input as HTMLInputElement, 'click');
    await user.click(screen.getByRole('button', { name: 'Snap for Chicken curry' }));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('shows each photo at once, and takes the next while the first still waits', async () => {
    const cook = await seedCook('Chicken curry');
    await open(cook.id);
    takeShot();
    expect(await findRow('Photo 1: Waiting')).toHaveTextContent("It's kept, and read in turn.");
    await expect.poll(() => rowNow('Photo 1: Waiting').querySelector('img')?.getAttribute('src')).toBe('blob:photo');
    takeShot();
    expect(await findRow('Photo 2: Waiting')).toBeInTheDocument();
    expect(screen.getByText('2 photos aren\'t counted yet.')).toBeInTheDocument();
    expect(await db.cookPhotos.where('cookId').equals(cook.id).count()).toBe(2);
    expect(screen.getByText('Photo 2 added.')).toHaveAttribute('aria-live', 'polite');
  });

  it('reads through the queue: Waiting, Reading, then its rows, announced', async () => {
    const { calls } = withAi();
    const cook = await seedCook('Chicken curry');
    await open(cook.id);
    takeShot();
    const call = await nextCall(calls);
    expect(await findRow('Photo 1: Reading')).toHaveTextContent('Photo 1 · Reading…');
    act(() => call.answer({ foods: [food('Ayam', { gramsSeen: 900, gramsFrom: 'eye' }), food('Santan', { gramsSeen: 200, gramsFrom: 'label' })] }));
    expect(await findRow('Ayam')).toHaveTextContent('about 900 g · judged by eye');
    expect(rowNow('Santan')).toHaveTextContent('200 g · from the label');
    noRow(/^Photo 1/);
    expect(await screen.findByText('Photo 1 read: added Ayam and Santan.')).toBeInTheDocument();
    expect(total()).toBe('~2,200 kcal');
  });

  it('says when a photo couldn’t be kept', async () => {
    const cook = await seedCook('Chicken curry');
    await open(cook.id);
    vi.spyOn(db.cookPhotos, 'add').mockRejectedValue(new Error('QuotaExceededError'));
    takeShot();
    await expect.poll(() => toast()?.message).toBe("Couldn't keep that photo. Try again.");
  });
});

describe('a photo that couldn’t be read', () => {
  it('has plain words for every reason, never a code', async () => {
    const cook = await seedCook('Chicken curry');
    const errors = Object.keys(PHOTO_ERROR_TEXT) as CookPhotoError[];
    for (const [i, error] of errors.entries()) {
      await seedPhoto(cook.id, { status: 'failed', error, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() });
    }
    await open(cook.id);
    for (const [i, error] of errors.entries()) {
      const row = rowNow(`Photo ${i + 1}: Couldn't read this photo`);
      expect(row).toHaveTextContent(PHOTO_ERROR_TEXT[error]);
      // No codes ("badResponse", "noFood") on screen; the one-word ones are ordinary English.
      if (/[A-Z]/.test(error)) expect(row.textContent).not.toContain(error);
      for (const name of ['Try again', 'Type it instead', 'Remove']) {
        expect(within(row).getByRole('button', { name: `${name}, photo ${i + 1}` })).toBeEnabled();
      }
    }
  });

  it('can be tried again', async () => {
    const { calls } = withAi();
    const cook = await seedCook('Chicken curry');
    const { user } = await open(cook.id);
    takeShot();
    const first = await nextCall(calls);
    act(() => first.answer({ foods: [] }));
    expect(await findRow("Photo 1: Couldn't read this photo")).toHaveTextContent('No food found in this photo.');
    await user.click(screen.getByRole('button', { name: 'Try again, photo 1' }));
    // The app's queue notices a waiting photo by itself.
    const second = await nextCall(calls, 1);
    act(() => second.answer({ foods: [food('Ayam')] }));
    expect(await findRow('Ayam')).toBeInTheDocument();
  });

  it('says why when the estimator is too old or the limit is reached', async () => {
    const { calls } = withAi();
    const cook = await seedCook('Chicken curry');
    await open(cook.id);
    takeShot();
    const call = await nextCall(calls);
    act(() => call.fail(new EstimateUnavailableError('outdatedServer', 'old')));
    expect(await findRow("Photo 1: Couldn't read this photo")).toHaveTextContent('The estimator needs updating before it can read this.');
  });

  it('can be typed instead, replacing the photo', async () => {
    const cook = await seedCook('Chicken curry');
    await seedPhoto(cook.id, { status: 'failed', error: 'badResponse' });
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Type it instead, photo 1' }));
    const dialog = sheet('Type it instead');
    expect(dialog).toHaveTextContent('What you type replaces the photo.');
    await user.type(within(dialog).getByLabelText('Ingredients'), '500 g ayam');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await findRow('Ayam')).toBeInTheDocument();
    await expect.poll(() => db.cookPhotos.count()).toBe(0);
    noRow(/^Photo 1/);
    // The button that opened the sheet went with the photo: the focus isn't left on the page.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Ingredients' })).toHaveFocus(), SLOW);
  });

  it('keeps the photo when nothing could be read from the text', async () => {
    const cook = await seedCook('Chicken curry');
    await seedPhoto(cook.id, { status: 'failed', error: 'network' });
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Type it instead, photo 1' }));
    await user.type(screen.getByLabelText('Ingredients'), '???');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No ingredients found in that.');
    expect(await db.cookPhotos.count()).toBe(1);
  });

  it('adds nothing on top of a photo that was read while you typed', async () => {
    const cook = await seedCook('Chicken curry');
    const photoId = await seedPhoto(cook.id, { status: 'waiting' });
    setQueue({ blocked: 'unreachable' });
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Type it instead, photo 1' }));
    await user.type(screen.getByLabelText('Ingredients'), '500 g ayam');
    await act(() => db.cookPhotos.update(photoId, { status: 'done' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await expect.poll(() => toast()?.message).toBe('That photo has already been read or removed. Nothing was added.');
    expect(await storedRows(cook.id)).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('can be removed', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)]);
    await seedPhoto(cook.id, { status: 'failed', error: 'timeout' });
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Remove, photo 1' }));
    await expect.poll(() => db.cookPhotos.count()).toBe(0);
    await waitFor(() => noRow(/^Photo 1/), SLOW);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Ingredients' })).toHaveFocus(), SLOW);
  });
});

describe('why photos aren’t being read', () => {
  it('is one calm banner for each reason, with the way out where there is one', async () => {
    const cook = await seedCook('Chicken curry');
    await seedPhoto(cook.id);
    await open(cook.id);
    expect(queueState.kick).toHaveBeenCalledTimes(1);
    const says = async (blocked: Parameters<typeof setQueue>[0]['blocked'], text: string) => {
      setQueue({ blocked });
      expect(await screen.findByText(text, { exact: false })).toBeInTheDocument();
    };
    await says('offline', "Photos are kept and read when you're back online.");
    expect(screen.queryByRole('button', { name: /Open Settings|Try now/ })).not.toBeInTheDocument();
    await says('notSignedIn', 'Sign in under Settings. Your photos are kept.');
    expect(screen.getByRole('button', { name: /Open Settings/ })).toBeInTheDocument();
    await says('aiOff', 'Turn them on in Settings to read photos, or type your ingredients.');
    await says('notConfigured', "AI estimates aren't set up.");
    await says('forbidden', "This account can't use AI estimates.");
    await says('outdatedServer', 'The estimator needs updating before it can read photos.');
    // A waiting photo needn't be waited for.
    expect(screen.getByRole('button', { name: 'Type it instead, photo 1' })).toBeInTheDocument();
    expect(rowNow('Photo 1: Waiting')).toHaveTextContent("It's kept, and read when it can be.");

    setQueue({});
    await waitFor(() => expect(screen.queryByText("AI estimates aren't set up.", { exact: false })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Type it instead, photo 1' })).not.toBeInTheDocument();
  });

  it('says when reading resumes after the hourly limit', async () => {
    const cook = await seedCook('Chicken curry');
    await open(cook.id);
    const retryAt = Date.now() + 20 * 60_000;
    setQueue({ blocked: 'rateLimited', retryAt });
    expect(await screen.findByText(`Reading starts again by itself at about ${fmtTime(new Date(retryAt))}.`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText('Hourly photo limit reached.')).toBeInTheDocument();
  });

  it('offers Try now while the estimator can’t be reached', async () => {
    const cook = await seedCook('Chicken curry');
    await seedPhoto(cook.id, { status: 'waiting' });
    const { user } = await open(cook.id);
    setQueue({ blocked: 'unreachable', retryAt: Date.now() + 30_000 });
    await user.click(await screen.findByRole('button', { name: /Try now/ }));
    expect(queueState.kick).toHaveBeenCalledTimes(2);
  });

  it('doesn’t promise another try when the only photo has already failed', async () => {
    const cook = await seedCook('Chicken curry');
    await seedPhoto(cook.id, { status: 'failed', error: 'http' });
    await open(cook.id);
    setQueue({ blocked: 'unreachable', retryAt: Date.now() + 30_000 });
    // The failed row speaks for itself and has the Try again that works.
    expect(await screen.findByRole('button', { name: /^Try again/ })).toBeInTheDocument();
    expect(screen.queryByText(/tries again by itself/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Try now/ })).not.toBeInTheDocument();
  });

  it('takes you to Settings to sign in', async () => {
    const cook = await seedCook('Chicken curry');
    const { user, router } = await open(cook.id);
    setQueue({ blocked: 'notSignedIn' });
    await user.click(await screen.findByRole('button', { name: /Open Settings/ }));
    expect(pathOf(router)).toBe('/more/settings');
  });
});

describe('ingredient rows', () => {
  it('show the weight, where it came from and the kcal as estimates', async () => {
    const cook = await seedCook('Chicken curry', [
      weighed('Ayam', 600, 200, { count: 4, gramsFrom: 'count' }),
      textRow('Rempah', '1 bowl', 250),
    ]);
    await open(cook.id);
    expect(rowNow('Ayam')).toHaveTextContent('4 pieces · about 600 g · counted');
    expect(rowNow('Ayam')).toHaveTextContent('~1,200 kcal');
    expect(within(rowNow('Ayam')).getByText('AI guess')).toBeInTheDocument();
    expect(rowNow('Rempah')).toHaveTextContent('1 bowl');
    expect(rowNow('Rempah')).toHaveTextContent('~250 kcal');
    expect(total()).toBe('~1,450 kcal');
  });

  it('asks how much of a pack went in, counting it as 0 until answered', async () => {
    const cook = await seedCook('Chicken curry', [
      weighed('Ayam', 500, 200),
      weighed('Minyak', undefined, 884, { packGrams: 920, group: 'oil' }),
    ]);
    const { user } = await open(cook.id);
    const oil = rowNow('Minyak');
    expect(oil).toHaveTextContent('Needs an amount. It counts as 0 until you say.');
    expect(oil).toHaveTextContent('0 kcal for now');
    expect(oil).toHaveTextContent('The whole pack is about 920 g.');
    expect(total()).toBe('~1,000 kcal');
    expect(screen.getByText('1 ingredient needs an amount and counts as 0.')).toBeInTheDocument();

    const ask = () => within(rowNow('Minyak')).getByRole('group', { name: 'How much Minyak went in?' });
    // No answer is assumed.
    for (const name of [/^All of it/, /^Half/, /^A quarter/]) {
      expect(within(ask()).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
    }
    await user.click(within(ask()).getByRole('button', { name: 'A quarter, about 230 g' }));
    await expect.poll(async () => (await storedRows(cook.id))[1]?.grams).toBe(230);
    await waitFor(() => expect(within(ask()).getByRole('button', { name: /^A quarter/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(rowNow('Minyak')).toHaveTextContent('230 g · your figure');
    expect(total()).toBe('~3,030 kcal');

    await user.click(within(ask()).getByRole('button', { name: 'Half, about 460 g' }));
    await expect.poll(async () => (await storedRows(cook.id))[1]?.grams).toBe(460);
    await user.click(within(ask()).getByRole('button', { name: 'All of it, about 920 g' }));
    await expect.poll(async () => (await storedRows(cook.id))[1]?.grams).toBe(920);

    await user.click(within(ask()).getByRole('button', { name: 'Grams of Minyak' }));
    const dialog = sheet('Minyak: weight');
    await user.clear(within(dialog).getByLabelText('Weight in grams'));
    await user.type(within(dialog).getByLabelText('Weight in grams'), '40');
    await user.click(within(dialog).getByRole('button', { name: 'Save weight' }));
    await expect.poll(async () => (await storedRows(cook.id))[1]?.grams).toBe(40);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('takes raw rice in rice cooker cups', async () => {
    const cook = await seedCook('Rice', [weighed('Beras', undefined, 360, { group: 'rawGrain' })]);
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Cups or grams of Beras' }));
    const dialog = sheet('How much Beras went in?');
    await user.click(within(dialog).getByRole('button', { name: 'Cups' }));
    await user.click(within(dialog).getByRole('button', { name: '1½ cups' }));
    expect(dialog).toHaveTextContent("That's about 225 g of raw rice.");
    await user.click(within(dialog).getByRole('button', { name: 'Save weight' }));
    await expect.poll(async () => (await storedRows(cook.id))[0]?.grams).toBe(225);
    await waitFor(() => expect(total()).toBe('~810 kcal'));
  });

  it('refuses a weight that isn’t one', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)]);
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Change the weight of Ayam: 900 g · from the scale' }));
    const field = screen.getByLabelText('Weight in grams');
    expect(field).toHaveValue('900');
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, 'lots{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a weight in grams, like 450.');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.clear(field);
    await user.type(field, '1.2 kg{Enter}');
    await expect.poll(async () => (await storedRows(cook.id))[0]?.grams).toBe(1200);
    await waitFor(() => expect(total()).toBe('~2,400 kcal'));
    // Closed, with the focus back on the weight.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Change the weight of Ayam/ })).toHaveFocus();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('marks a big guess by eye for a check, which confirming settles', async () => {
    const cook = await seedCook('Chicken curry', [
      weighed('Ayam', 900, 200, { gramsFrom: 'eye' }),
      weighed('Bawang', 100, 40, { gramsFrom: 'eye', group: 'otherVeg' }),
    ]);
    const { user } = await open(cook.id);
    // 25% of a small row can't move the pot by 100 kcal.
    expect(within(rowNow('Bawang')).queryByRole('button', { name: /Check/ })).not.toBeInTheDocument();
    expect(rowNow('Bawang')).toHaveTextContent('about 100 g · judged by eye');
    await user.click(screen.getByRole('button', { name: 'Check weight of Ayam: about 900 g' }));
    const dialog = sheet('Check the weight');
    expect(dialog).toHaveTextContent('Ayam: about 900 g, judged by eye. A quarter more or less changes the pot by ~450 kcal.');
    await user.click(within(dialog).getByRole('button', { name: '900 g is about right' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Check weight/ })).not.toBeInTheDocument(), SLOW);
    expect(rowNow('Ayam')).toHaveTextContent('900 g · your figure');
    // The Check button has gone: its row keeps your place.
    await waitFor(() => expect(rowNow('Ayam')).toHaveFocus(), SLOW);
  });

  it('lets the check change the weight instead', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 900, 200, { gramsFrom: 'eye' })]);
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: /^Check weight/ }));
    const field = screen.getByLabelText('Or the right weight in grams');
    await user.clear(field);
    await user.type(field, '700');
    await user.click(screen.getByRole('button', { name: 'Save weight' }));
    await expect.poll(async () => (await storedRows(cook.id))[0]).toMatchObject({ grams: 700, gramsFrom: 'typed' });
  });

  it('asks "Same one, or more?": Same one drops the repeat, with Undo', async () => {
    const first = weighed('Ayam', 900, 200);
    const cook = await seedCook('Chicken curry', [first, weighed('Chicken', 880, 200, { duplicateOf: first.id })]);
    const { user } = await open(cook.id);
    const question = screen.getByRole('group', { name: 'Chicken: same one, or more?' });
    expect(question).toHaveTextContent('This looks like the Ayam already added (900 g · from the scale).');
    await user.click(within(question).getByRole('button', { name: 'Same one' }));
    await waitFor(() => noRow('Chicken'), SLOW);
    expect(await storedRows(cook.id)).toHaveLength(1);
    expect(toast()?.message).toBe('Counted once. Removed Chicken');
    await undo();
    expect(await findRow('Chicken')).toHaveTextContent('Same one, or more?');
  });

  it('keeps both when it’s more', async () => {
    const first = weighed('Ayam', 900, 200);
    const cook = await seedCook('Chicken curry', [first, weighed('Chicken', 500, 200, { duplicateOf: first.id })]);
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await waitFor(() => expect(screen.queryByText('Same one, or more?')).not.toBeInTheDocument(), SLOW);
    expect(rowNow('Chicken')).toHaveFocus();
    expect(total()).toBe('~2,800 kcal');
  });

  it('keeps text amounts for a row without a weight', async () => {
    const cook = await seedCook('Kari ayam', [textRow('Kentang', '3 biji', 350)]);
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Change the amount of Kentang: 3 biji' }));
    const field = screen.getByLabelText('Amount');
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, '6 biji');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await expect.poll(async () => (await storedRows(cook.id))[0]?.amount).toBe('6 biji');
    expect((await storedRows(cook.id))[0]?.macros.kcal).toBeGreaterThan(350);
  });

  it('keeps your kcal through a later weight change', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)]);
    const { user } = await open(cook.id);
    await rowAction(user, 'Ayam', 'Edit name or kcal');
    const dialog = sheet('Edit Ayam');
    expect(within(dialog).queryByLabelText('Amount')).not.toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('kcal'));
    await user.type(within(dialog).getByLabelText('kcal'), '2700');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rowNow('Ayam')).toHaveTextContent('~2,700 kcal'), SLOW);
    expect(within(rowNow('Ayam')).getByText('Your correction')).toBeInTheDocument();
    await rowAction(user, 'Ayam', 'Change weight');
    await user.clear(screen.getByLabelText('Weight in grams'));
    await user.type(screen.getByLabelText('Weight in grams'), '450{Enter}');
    await waitFor(() => expect(rowNow('Ayam')).toHaveTextContent('~1,350 kcal'), SLOW);
  });

  it('removes a row, with Undo putting it back', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 900, 200), weighed('Santan', 200, 200)]);
    const { user } = await open(cook.id);
    await rowAction(user, 'Ayam', 'Remove');
    await waitFor(() => noRow('Ayam'), SLOW);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Ingredients' })).toHaveFocus(), SLOW);
    expect(total()).toBe('~400 kcal');
    expect(toast()?.message).toBe('Removed Ayam');
    await undo();
    expect(await findRow('Ayam')).toBeInTheDocument();
    expect((await storedRows(cook.id)).map((r) => r.name)).toEqual(['Ayam', 'Santan']);
  });
});

describe('figures that must not mislead', () => {
  it('says a typed food it doesn’t know is only a rough guess, until you give its kcal', async () => {
    const cook = await seedCook('Chicken curry', typedRows('500 g mutton', () => 'mutton'));
    const { user } = await open(cook.id);
    expect(rowNow('Mutton')).toHaveTextContent(ROUGH_GUESS_NOTE);
    await rowAction(user, 'Mutton', 'Edit name or kcal');
    const dialog = sheet('Edit Mutton');
    await user.clear(within(dialog).getByLabelText('kcal'));
    await user.type(within(dialog).getByLabelText('kcal'), '1500');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(rowNow('Mutton')).not.toHaveTextContent(ROUGH_GUESS_NOTE), SLOW);
  });

  it('keeps a photo’s figures through a rename, says so, and offers Undo', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Pork belly', 900, 518)]);
    const { user } = await open(cook.id);
    await rowAction(user, 'Pork belly', 'Edit name or kcal');
    const dialog = sheet('Edit Pork belly');
    expect(within(dialog).getByText(/^A new name keeps the same kcal for each gram\./)).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Ingredient'));
    await user.type(within(dialog).getByLabelText('Ingredient'), 'Pork belly slices');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await findRow('Pork belly slices');
    expect((await storedRows(cook.id))[0]).toMatchObject({ grams: 900, macros: { kcal: 4662 } });
    await waitFor(() => expect(toast()?.message).toBe('Changed Pork belly slices'));
    await undo();
    expect(await findRow('Pork belly')).toBeInTheDocument();
  });

  it('keeps a Check on half of a pack that was judged by eye', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', undefined, 200, { packGrams: 2000, packFrom: 'eye' })]);
    const { user } = await open(cook.id);
    await user.click(within(rowNow('Ayam')).getByRole('button', { name: 'Half, about 1,000 g' }));
    await waitFor(() => expect(rowNow('Ayam')).toHaveTextContent('about 1,000 g · judged by eye'), SLOW);
    expect(within(rowNow('Ayam')).getByRole('button', { name: /^Check weight/ })).toBeInTheDocument();
  });

  it('offers no split until there is a weight or a pack to share', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', undefined, 200)]);
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'More options for Ayam' }));
    expect(within(sheet('Ayam')).getByRole('button', { name: 'Move to…' })).toBeInTheDocument();
    expect(within(sheet('Ayam')).queryByRole('button', { name: 'Split between pots' })).not.toBeInTheDocument();
  });

  it('says a split pack’s part is this dish’s share of it', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Santan', undefined, 200, { packGrams: 200, packShare: true, group: 'liquid' })]);
    await open(cook.id);
    expect(rowNow('Santan')).toHaveTextContent("This dish's share of the pack is about 200 g.");
  });

  it('takes spoons on an oil row, so you needn’t know what a spoon weighs', async () => {
    const cook = await seedCook('Chicken curry', typedRows('4 sudu minyak', () => 'oil'));
    const { user } = await open(cook.id);
    await rowAction(user, 'Cooking oil', 'Change weight');
    const field = screen.getByLabelText('Tablespoons of oil or ghee');
    expect(field).toHaveValue('4');
    await user.clear(field);
    await user.type(field, '2{Enter}');
    await expect.poll(async () => (await storedRows(cook.id))[0]?.grams).toBe(27);
    expect((await storedRows(cook.id))[0]?.macros.kcal).toBe(240);
  });

  it('says so when Undo can no longer bring a photo back', async () => {
    const rice = await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const curry = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)]);
    const photoId = await seedPhoto(curry.id);
    const { user } = await open(curry.id);
    await user.click(screen.getByRole('button', { name: 'Move to…, photo 1' }));
    await user.click(within(sheet('Move photo 1 to…')).getByRole('button', { name: /^Rice/ }));
    await waitFor(() => noRow(/^Photo 1/), SLOW);
    // It's read in the meantime.
    await db.cookPhotos.update(photoId, { status: 'done' });
    await undo();
    await waitFor(() => expect(toast()?.message).toMatch(/^Couldn't undo: photo 1 has been read/));
    expect((await db.cookPhotos.get(photoId))?.cookId).toBe(rice.id);
  });
});

describe('Move to…', () => {
  it('moves a row to another open dish, with Undo', async () => {
    const rice = await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const curry = await seedCook('Chicken curry', [weighed('Ayam', 900, 200), weighed('Santan', 200, 200)]);
    const { user } = await open(curry.id);
    await rowAction(user, 'Santan', 'Move to…');
    const dialog = sheet('Move Santan to…');
    expect(within(dialog).queryByRole('button', { name: /Chicken curry/ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Rice 1 ingredient' }));
    await waitFor(() => noRow('Santan'), SLOW);
    expect((await storedRows(rice.id)).map((r) => r.name)).toEqual(['Beras', 'Santan']);
    expect(toast()?.message).toBe('Moved Santan to Rice');
    await undo();
    expect(await findRow('Santan')).toBeInTheDocument();
    expect(await storedRows(rice.id)).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('moves a row to a new dish', async () => {
    const curry = await seedCook('Chicken curry', [weighed('Ayam', 900, 200), weighed('Kentang', 300, 80)]);
    const { user } = await open(curry.id);
    await rowAction(user, 'Kentang', 'Move to…');
    await user.click(screen.getByRole('button', { name: 'A new dish' }));
    await waitFor(() => noRow('Kentang'), SLOW);
    const others = (await db.cooks.toArray()).filter((c) => c.id !== curry.id);
    expect(others).toHaveLength(1);
    expect(others[0]).toMatchObject({ name: 'New dish', ingredients: [{ name: 'Kentang', grams: 300 }] });
    expect(toast()?.message).toBe('Moved Kentang to New dish');
    // It gets a tab of its own, and you stay where you were.
    expect(await screen.findByRole('button', { name: 'New dish 1 ingredient' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Chicken curry' })).toBeInTheDocument();
  });

  it('moves a waiting photo, and what’s read from it arrives there', async () => {
    const rice = await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const curry = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)]);
    const { user } = await open(curry.id);
    takeShot();
    await findRow('Photo 1: Waiting');
    await user.click(screen.getByRole('button', { name: 'Move to…, photo 1' }));
    await user.click(within(sheet('Move photo 1 to…')).getByRole('button', { name: /^Rice/ }));
    await waitFor(() => noRow(/^Photo 1/), SLOW);
    expect(toast()?.message).toBe('Moved photo 1 to Rice');

    const { calls } = withAi();
    const call = await nextCall(calls);
    await act(async () => call.answer({ foods: [food('Pandan')] }));
    await expect.poll(async () => (await storedRows(rice.id)).map((r) => r.name)).toEqual(['Beras', 'Pandan']);
    expect((await storedRows(curry.id)).map((r) => r.name)).toEqual(['Ayam']);
    noRow('Pandan');
  });

  it('can take a photo move back', async () => {
    await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const curry = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)]);
    const photoId = await seedPhoto(curry.id);
    const { user } = await open(curry.id);
    await user.click(screen.getByRole('button', { name: 'Move to…, photo 1' }));
    await user.click(within(sheet('Move photo 1 to…')).getByRole('button', { name: /^Rice/ }));
    await waitFor(() => noRow(/^Photo 1/), SLOW);
    await undo();
    expect(await findRow('Photo 1: Waiting')).toBeInTheDocument();
    expect((await db.cookPhotos.get(photoId))?.cookId).toBe(curry.id);
  });
});

describe('Split between pots', () => {
  const setUp = async () => {
    const rice = await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const curry = await seedCook('Chicken curry', [weighed('Santan', 900, 200)]);
    const opened = await open(curry.id);
    await rowAction(opened.user, 'Santan', 'Split between pots');
    return { rice, curry, dialog: sheet('Split between pots'), ...opened };
  };

  it('leaves this dish what the others don’t take, and the shares add up', async () => {
    const { rice, curry, user, dialog } = await setUp();
    const mine = within(dialog).getByLabelText('Chicken curry (this dish), grams');
    expect(mine).toHaveValue('900');
    await user.type(within(dialog).getByLabelText('Rice, grams'), '300');
    expect(mine).toHaveValue('600');
    expect(dialog).toHaveTextContent('The shares add up to 900 g.');
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    await expect.poll(async () => (await storedRows(rice.id))[1]?.grams).toBe(300);
    expect((await storedRows(curry.id))[0]?.grams).toBe(600);
    expect(toast()?.message).toBe('Split Santan between 2 dishes');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await undo();
    await expect.poll(async () => (await storedRows(curry.id))[0]?.grams).toBe(900);
    expect(await storedRows(rice.id)).toHaveLength(1);
  });

  it('says plainly when the shares don’t add up, and changes nothing', async () => {
    const { rice, curry, user, dialog } = await setUp();
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Give at least two dishes a share.');

    const mine = within(dialog).getByLabelText('Chicken curry (this dish), grams');
    await user.clear(mine);
    await user.type(mine, '500');
    await user.type(within(dialog).getByLabelText('Rice, grams'), '300');
    expect(mine).toHaveValue('500');
    expect(dialog).toHaveTextContent('100 g still to share.');
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('The shares must add up to 900 g. 100 g still to share.');

    await user.clear(within(dialog).getByLabelText('Rice, grams'));
    await user.type(within(dialog).getByLabelText('Rice, grams'), '450');
    expect(dialog).toHaveTextContent('50 g too much.');
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    expect((await storedRows(curry.id))[0]?.grams).toBe(900);
    expect(await storedRows(rice.id)).toHaveLength(1);
  });

  it('halves into a new dish in two taps', async () => {
    const { curry, user, dialog } = await setUp();
    await user.click(within(dialog).getByRole('button', { name: 'Give half to A new dish' }));
    expect(within(dialog).getByLabelText('Chicken curry (this dish), grams')).toHaveValue('450');
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    await expect.poll(async () => (await storedRows(curry.id))[0]?.grams).toBe(450);
    await expect.poll(() => db.cooks.count()).toBe(3);
    const made = (await db.cooks.toArray()).find((c) => c.name.startsWith('New dish'));
    expect(made?.ingredients).toMatchObject([{ name: 'Santan', grams: 450 }]);
  });

  it('shares a row without a weight by percent', async () => {
    const rice = await seedCook('Rice', [textRow('Beras', '2 cawan', 1440)]);
    const curry = await seedCook('Kari', [textRow('Santan', '1 tin', 800)]);
    const { user } = await open(curry.id);
    await rowAction(user, 'Santan', 'Split between pots');
    const dialog = sheet('Split between pots');
    expect(dialog).toHaveTextContent('Santan has no weight here, so share it by percent.');
    await user.type(within(dialog).getByLabelText('Rice, percent'), '25');
    expect(within(dialog).getByLabelText('Kari (this dish), percent')).toHaveValue('75');
    await user.click(within(dialog).getByRole('button', { name: 'Split' }));
    await expect.poll(async () => (await storedRows(rice.id))[1]?.macros.kcal).toBe(200);
    expect((await storedRows(curry.id))[0]?.macros.kcal).toBe(600);
  });
});

describe('Type it', () => {
  it('adds what the offline reader makes of it', async () => {
    const cook = await seedCook('Chicken curry');
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Type it' }));
    const dialog = sheet('Type it');
    const box = within(dialog).getByLabelText('Ingredients');
    expect(box).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Type at least one ingredient first.');
    await user.type(box, '500 g ayam{Enter}1 tin santan');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await findRow('Ayam')).toBeInTheDocument();
    expect(rowNow('Santan')).toBeInTheDocument();
    expect(toast()?.message).toBe('Added 2 ingredients');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Type it' })).toHaveFocus();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('the pot so far', () => {
  it('includes the oil from an earlier check', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 500, 200)], { oilTbsp: 2 });
    await open(cook.id);
    expect(total()).toBe('~1,240 kcal');
    expect(screen.getByText('Includes 2 tbsp of oil from your last check, about 240 kcal.')).toBeInTheDocument();
  });

  it('starts with what to do, and no total', async () => {
    const cook = await seedCook('Chicken curry');
    await open(cook.id);
    expect(screen.getByText(/Snap each raw ingredient as you add it/)).toBeInTheDocument();
    expect(screen.queryByText('Whole pot so far')).not.toBeInTheDocument();
  });
});

describe('Done cooking', () => {
  it('says exactly what is left instead of doing nothing, then goes to the check', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Santan', undefined, 200, { packGrams: 400, group: 'liquid' })]);
    await seedPhoto(cook.id, { status: 'waiting', createdAt: '2026-01-01T00:00:00.000Z' });
    const failed = await seedPhoto(cook.id, { status: 'failed', error: 'noFood', createdAt: '2026-01-01T00:01:00.000Z' });
    const { user, router } = await open(cook.id);
    const button = screen.getByRole('button', { name: 'Done cooking' });
    expect(button).toBeEnabled();
    await user.click(button);
    const left = screen.getByRole('region', { name: 'Before you finish' });
    expect(left).toHaveFocus();
    expect(pathOf(router)).toBe(`/cook/${cook.id}`);
    expect(within(left).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      "1 photo isn't read yet. Wait for it, or remove it.",
      "1 photo couldn't be read. Try again, type it instead or remove it.",
      'Say how much Santan went in.',
    ]);
    // Each line goes to what it's about.
    await user.click(within(left).getByRole('button', { name: /Say how much Santan/ }));
    expect(rowNow('Santan')).toHaveFocus();

    // The list follows what's left.
    await user.click(within(rowNow('Santan')).getByRole('button', { name: /^All of it/ }));
    await waitFor(() => expect(within(left).queryByText(/Santan/)).not.toBeInTheDocument(), SLOW);
    await user.click(screen.getByRole('button', { name: 'Remove, photo 2' }));
    await user.click(screen.getByRole('button', { name: 'Remove, photo 1' }));
    expect(await screen.findByRole('region', { name: 'All set. Tap Done cooking.' }, SLOW)).toBeInTheDocument();
    expect(await db.cookPhotos.get(failed)).toBeUndefined();
    await user.click(screen.getByRole('button', { name: 'Done cooking' }));
    expect(await screen.findByText('The check step')).toBeInTheDocument();
    expect(pathOf(router)).toBe(`/cook/${cook.id}?step=check`);
  });

  it('asks for an ingredient on an empty dish', async () => {
    const cook = await seedCook('Chicken curry');
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Done cooking' }));
    expect(screen.getByRole('region', { name: 'Before you finish' })).toHaveTextContent('Add at least one ingredient. Snap a photo or type it.');
  });

  it('doesn’t tell you to wait for photos nothing can read', async () => {
    const cook = await seedCook('Chicken curry');
    await seedPhoto(cook.id);
    setQueue({ blocked: 'offline' });
    const { user } = await open(cook.id);
    await user.click(screen.getByRole('button', { name: 'Done cooking' }));
    expect(screen.getByRole('region', { name: 'Before you finish' })).toHaveTextContent("1 photo isn't read yet. Type it instead, or remove it.");
  });

  it('keeps every saved photo, row and answer when the app is closed and opened again', async () => {
    const cook = await seedCook('Chicken curry', [weighed('Ayam', 900, 200)], { oilTbsp: 1 });
    await seedPhoto(cook.id, { status: 'failed', error: 'noFood' });
    const first = renderCook([`/cook/${cook.id}`]);
    await findRow('Ayam');
    first.unmount();
    renderCook([`/cook/${cook.id}`]);
    expect(await findRow('Ayam')).toBeInTheDocument();
    expect(rowNow("Photo 1: Couldn't read this photo")).toBeInTheDocument();
    expect(total()).toBe('~1,920 kcal');
    expect((await storedCook(cook.id)).oilTbsp).toBe(1);
  });
});
