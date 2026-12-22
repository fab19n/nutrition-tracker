import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PATHS } from '@/app/paths';
import { loadDemoData, resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { storePhoto } from '@/db/logging';
import { DEMO_IDS } from '@/db/seed/demo';
import { now } from '@/domain/clock';
import type { EstimateMealOptions } from '@/estimate/service';
import type { EstimateContext, EstimateRequest, EstimateResult } from '@/estimate/types';
import { resetUiState, useUiStore } from '@/state/ui';
import { photoDraft, textDraft } from './drafts';
import { PENDING_ESTIMATE_HINT, ROUGH_GUESS_HINT } from '@/components/ReviewItemRow/ReviewItemRow';
import { SIGN_IN_HINT } from './estimateNotes';
import { SLOW_AFTER_MS, resetSignInHint } from './EstimatingScreen';
import { initialContext, timeSettings } from './mealTime';
import { renderLogRoutes } from './testHarness';

type EstimateFn = (req: EstimateRequest, ctx: EstimateContext, opts?: EstimateMealOptions) => Promise<EstimateResult>;

/** Lets a test stand in for the estimator; the real one runs otherwise. */
const override = vi.hoisted(() => ({ estimate: null as EstimateFn | null }));

/** Stands in for the Supabase session (src/auth/session.ts): unconfigured unless a test says so. */
const session = vi.hoisted(() => ({
  configured: false,
  getAccessToken: vi.fn<() => Promise<string | null>>(async () => null),
}));

vi.mock('@/estimate/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/estimate/service')>();
  return {
    ...actual,
    estimateMeal: (req: EstimateRequest, ctx: EstimateContext, opts?: EstimateMealOptions) =>
      override.estimate ? override.estimate(req, ctx, opts) : actual.estimateMeal(req, ctx, opts),
  };
});

vi.mock('@/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/session')>()),
  isAuthConfigured: () => session.configured,
  getAccessToken: () => session.getAccessToken(),
}));

/** The deployed app: the Supabase Edge Function is the endpoint; signed in when a token is given. */
function deployed(token: string | null): void {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://abcdefgh.supabase.co');
  vi.stubEnv('VITE_SUPABASE_KEY', 'sb_publishable_test_key');
  session.configured = true;
  session.getAccessToken.mockImplementation(async () => token);
}

const AI_RESULT = {
  items: [{ id: 'ai-1', name: 'Durian crepe', unitMacros: { kcal: 380, proteinG: 6, carbsG: 50, fatG: 17 }, source: 'aiGuess' }],
  questions: [],
  unmatched: [],
};

function aiFetch() {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(AI_RESULT), { status: 200, headers: { 'Content-Type': 'application/json' } }));
}

beforeEach(async () => {
  override.estimate = null;
  // No endpoint unless a test sets one, whatever .env.local says.
  vi.stubEnv('VITE_ESTIMATE_URL', '');
  vi.stubEnv('VITE_SUPABASE_URL', '');
  vi.stubEnv('VITE_SUPABASE_KEY', '');
  resetSignInHint();
  await resetAll();
  await loadDemoData();
  resetUiState();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  session.configured = false;
  session.getAccessToken.mockReset();
  session.getAccessToken.mockImplementation(async () => null);
});

function context(placeId?: string) {
  const ctx = initialContext(now(), timeSettings(undefined));
  return placeId ? { ...ctx, placeId } : ctx;
}

describe('S10 Estimating', () => {
  it('sends a direct visit with no draft to Today', async () => {
    renderLogRoutes(PATHS.estimating);
    expect(await screen.findByRole('heading', { name: /Today screen/ })).toBeInTheDocument();
  });

  it('reads the text with the Place and your corrections, then replaces itself with Review', async () => {
    const seen: { req?: EstimateRequest; ctx?: EstimateContext } = {};
    const actual = await vi.importActual<typeof import('@/estimate/service')>('@/estimate/service');
    override.estimate = (req, ctx, opts) => {
      seen.req = req;
      seen.ctx = ctx;
      return actual.estimateMeal(req, ctx, opts);
    };
    useUiStore.getState().setReviewDraft(textDraft('roti canai, teh tarik', context(DEMO_IDS.places.nasiKandar)));
    const { router } = renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(PATHS.review);
    expect(seen.req?.text).toBe('roti canai, teh tarik');
    expect(seen.ctx?.place?.id).toBe(DEMO_IDS.places.nasiKandar);
    expect(seen.ctx?.personal.length).toBe(3);
    expect(useUiStore.getState().reviewDraft?.items.map((i) => i.name)).toEqual(['Roti canai', 'Teh tarik']);
  });

  it('shows the typed text, skeleton rows and Still working after 6 s, and Cancel goes back to Log', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let aborted = false;
    override.estimate = (_req, _ctx, opts) =>
      new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('cancelled', 'AbortError'));
        });
      });
    useUiStore.getState().setLogText('mee goreng mamak');
    useUiStore.getState().setReviewDraft(textDraft('mee goreng mamak', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Reading your meal' })).toBeInTheDocument();
    expect(screen.getByText('“mee goreng mamak”')).toBeInTheDocument();
    expect(screen.getByText('Estimating… this takes a few seconds')).toBeInTheDocument();
    expect(screen.getByText('Estimating your meal')).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(SLOW_AFTER_MS + 100);
    });
    expect(screen.getByText('Still working…')).toBeInTheDocument();

    vi.useRealTimers();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(aborted).toBe(true);
    // Back on Today with the Log sheet open and the text still there.
    expect(await screen.findByRole('heading', { name: /Today screen \/\?sheet=log/ })).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: 'What did you eat?' })).toHaveValue('mee goreng mamak');
  });

  it('Cancel brings the Log sheet back with the Place, time and slot the estimate started with', async () => {
    override.estimate = (_req, _ctx, opts) =>
      new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
      });
    // The check-in's "Let me add it": last night's dinner time, at a Place picked in the sheet.
    const lastNight = '2026-10-15T13:00:00.000Z';
    const ctx = { ...initialContext(now(), timeSettings(undefined), lastNight), placeId: DEMO_IDS.places.nasiKandar };
    useUiStore.getState().setLogText('nasi lemak');
    useUiStore.getState().setReviewDraft(textDraft('nasi lemak', ctx));
    const { router } = renderLogRoutes(PATHS.estimating);

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    const sheet = await screen.findByRole('dialog', { name: 'Log a meal' });
    expect(router.state.location.search).toContain('sheet=log');
    expect(await within(sheet).findByRole('button', { name: /^Time:\s*Last night 9:00pm$/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /^Place:\s*Nasi kandar near home/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /^Meal:\s*Dinner$/ })).toBeInTheDocument();
    expect(useUiStore.getState().logResume).toBeNull();

    // Estimating again keeps last night's time, so the meal lands on Thursday.
    await user.click(within(sheet).getByRole('button', { name: 'Estimate' }));
    expect(useUiStore.getState().reviewDraft?.meta).toMatchObject({ eatenAt: lastNight, placeId: DEMO_IDS.places.nasiKandar, slot: 'dinner' });
  });

  it('turns a photo it cannot read yet into a pending "Meal from photo"', async () => {
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More for Meal from photo' })).toBeInTheDocument();
    // Online without an AI endpoint nothing re-runs by itself, so the hint doesn't promise it.
    expect(screen.getByText(ROUGH_GUESS_HINT)).toBeInTheDocument();
    expect(screen.queryByText(PENDING_ESTIMATE_HINT)).toBeNull();
    expect(useUiStore.getState().reviewDraft?.items[0]?.pendingEstimate).toBe(true);
  });

  it('says the estimate runs once back online when the photo was taken offline', async () => {
    vi.stubEnv('VITE_ESTIMATE_URL', 'https://estimate.test');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByText(PENDING_ESTIMATE_HINT)).toBeInTheDocument();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
});

/** What the service returns when the AI was asked and the call didn't come back: a pending placeholder. */
function failedCall(
  reason: 'timeout' | 'network' | 'http' | 'badResponse' | 'rateLimited' | 'outdatedServer' | 'offline' | 'notSignedIn',
  name = 'Meal from photo',
): EstimateResult {
  return {
    items: [{ id: 'p1', name, unitMacros: { kcal: 500, proteinG: 20, carbsG: 60, fatG: 18 }, quantity: 1, uncertainty: 0.4, source: 'aiGuess', pendingEstimate: true }],
    questions: [],
    unmatched: [],
    method: 'local',
    aiSkipped: reason,
  };
}

const WHY = {
  timeout: 'The estimate took too long to come back.',
  network: "Couldn't reach the estimator.",
  http: 'The estimator had a problem.',
  badResponse: "The estimator's answer couldn't be read.",
  rateLimited: "You've reached the hourly limit for AI estimates. It works again a little later.",
  outdatedServer: 'The estimator needs updating before it can read this.',
} as const;

describe('S47 estimate failed', () => {
  it.each(['timeout', 'network', 'http', 'badResponse', 'rateLimited', 'outdatedServer'] as const)(
    'offers try again, not a "Meal from photo", when the AI call for a photo failed (%s)',
    async (reason) => {
      const user = userEvent.setup();
      // The stored test photo isn't a real Blob after fake-indexeddb's clone, so object URLs are stubbed.
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meal-photo');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      let calls = 0;
      override.estimate = async () => {
        calls += 1;
        if (calls === 1) return failedCall(reason);
        const [guess] = failedCall('timeout', 'Mutton varuval').items;
        return { items: [{ ...guess!, pendingEstimate: false }], questions: [], unmatched: [], method: 'ai' };
      };
      const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
      useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
      renderLogRoutes(PATHS.estimating);

      const alert = await screen.findByRole('alert');
      expect(within(alert).getByRole('heading', { name: "Couldn't estimate this right now." })).toBeInTheDocument();
      // It says why, so a failed call never looks like the AI not recognising the food.
      expect(within(alert).getByText(WHY[reason])).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'More for Meal from photo' })).toBeNull();
      // The photo stays on screen and in the draft for the retry.
      expect(useUiStore.getState().reviewDraft?.meta.photoId).toBe(photoId);

      await user.click(within(alert).getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'More for Mutton varuval' })).toBeInTheDocument();
      expect(calls).toBe(2);
    },
  );

  it('still keeps a pending placeholder for a photo taken offline, where trying again cannot help', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meal-photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    override.estimate = async () => failedCall('offline');
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More for Meal from photo' })).toBeInTheDocument();
  });

  /** The endpoint's hourly limit, as the real client and service meet it. */
  function limitedFetch() {
    return vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ code: 'rateLimited' }), { status: 429, headers: { 'Retry-After': '720' } }),
    );
  }

  it('says a photo hit the hourly limit when the endpoint answers 429', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meal-photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    deployed('user-jwt');
    const fetchSpy = limitedFetch();
    vi.stubGlobal('fetch', fetchSpy);
    // The real service and client, given a real Blob: the stored test photo isn't one after
    // fake-indexeddb's clone, so it can't go into a multipart body.
    const actual = await vi.importActual<typeof import('@/estimate/service')>('@/estimate/service');
    override.estimate = (req, ctx, opts) => actual.estimateMeal({ ...req, photo: new Blob(['jpeg'], { type: 'image/jpeg' }) }, ctx, opts);
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
    renderLogRoutes(PATHS.estimating);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(WHY.rateLimited)).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().reviewDraft?.meta.photoId).toBe(photoId);
  });

  it('still takes a typed meal to Review with the local guess when the endpoint answers 429', async () => {
    deployed('user-jwt');
    const fetchSpy = limitedFetch();
    vi.stubGlobal('fetch', fetchSpy);
    useUiStore.getState().setReviewDraft(textDraft('durian crepe', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().reviewDraft?.items.map((i) => [i.name, i.source])).toEqual([['Durian crepe', 'aiGuess']]);
  });

  it('keeps a typed meal the AI could not reach as a rough guess on Review, as before', async () => {
    override.estimate = async () => failedCall('timeout', 'Nasi goreng pattaya');
    useUiStore.getState().setReviewDraft(textDraft('nasi goreng pattaya', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More for Nasi goreng pattaya' })).toBeInTheDocument();
  });

  it('keeps the text and offers try again, your library or your own kcal', async () => {
    const user = userEvent.setup();
    let calls = 0;
    override.estimate = async () => {
      calls += 1;
      throw new Error('server down');
    };
    useUiStore.getState().setReviewDraft(textDraft('nasi goreng pattaya', context()));
    renderLogRoutes(PATHS.estimating);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: "Couldn't estimate this right now." })).toBeInTheDocument();
    expect(screen.getByText('“nasi goreng pattaya”')).toBeInTheDocument();
    expect(calls).toBe(1);

    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(calls).toBe(2);

    await user.click(screen.getByRole('button', { name: 'Enter kcal yourself' }));
    const sheet = await screen.findByRole('dialog', { name: 'Enter kcal yourself' });
    expect(within(sheet).getByLabelText('What was it?')).toHaveValue('nasi goreng pattaya');
    await user.type(within(sheet).getByLabelText('kcal'), '720');
    await user.click(within(sheet).getByRole('button', { name: 'Add to review' }));

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More for Nasi goreng pattaya' })).toBeInTheDocument();
    expect(screen.getByText('720 kcal')).toBeInTheDocument();
    expect(useUiStore.getState().reviewDraft?.meta.text).toBe('nasi goreng pattaya');
  });

  it('starts your own kcal with the text cut to 60 characters, never half an emoji', async () => {
    const user = userEvent.setup();
    override.estimate = async () => {
      throw new Error('server down');
    };
    useUiStore.getState().setReviewDraft(textDraft(`${'a'.repeat(59)}🍜🍜 malam`, context()));
    renderLogRoutes(PATHS.estimating);

    await user.click(await screen.findByRole('button', { name: 'Enter kcal yourself' }));
    const sheet = await screen.findByRole('dialog', { name: 'Enter kcal yourself' });
    expect(within(sheet).getByLabelText('What was it?')).toHaveValue(`${'a'.repeat(59)}🍜`);
  });

  it('fails in place when nothing in the text is food, and lets you pick from your library', async () => {
    const user = userEvent.setup();
    useUiStore.getState().setReviewDraft(textDraft('yesterday at the office', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pick from your library' }));
    const sheet = await screen.findByRole('dialog', { name: 'Pick from your library' });
    const box = within(sheet).getByRole('searchbox', { name: 'Search food' });
    await user.clear(box);
    await user.type(box, 'roti canai');
    await user.click(await within(sheet).findByRole('button', { name: /^Roti canai\s*·/ }));

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More for Roti canai' })).toBeInTheDocument();
  });
});

describe('S10 AI estimates setting and sign-in', () => {
  it("passes the profile's AI estimates setting to the estimator", async () => {
    await db.profile.update('me', { aiEstimates: 'off' });
    const modes: (string | undefined)[] = [];
    const actual = await vi.importActual<typeof import('@/estimate/service')>('@/estimate/service');
    override.estimate = (req, ctx, opts) => {
      modes.push(opts?.mode);
      return actual.estimateMeal(req, ctx, opts);
    };
    useUiStore.getState().setReviewDraft(textDraft('teh tarik', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(modes).toEqual(['off']);
  });

  it("with 'off', never sends a meal even when signed in", async () => {
    await db.profile.update('me', { aiEstimates: 'off' });
    deployed('user-jwt');
    const fetchSpy = aiFetch();
    vi.stubGlobal('fetch', fetchSpy);
    useUiStore.getState().setReviewDraft(textDraft('durian crepe', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useUiStore.getState().reviewDraft?.items.map((i) => i.name)).toEqual(['Durian crepe']);
  });

  it("with 'always', sends even a fully matched meal, with the session token", async () => {
    await db.profile.update('me', { aiEstimates: 'always' });
    deployed('user-jwt');
    const fetchSpy = aiFetch();
    vi.stubGlobal('fetch', fetchSpy);
    useUiStore.getState().setReviewDraft(textDraft('teh tarik', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://abcdefgh.supabase.co/functions/v1/estimate');
    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer user-jwt');
    expect(useUiStore.getState().reviewDraft?.items.map((i) => i.name)).toEqual(['Durian crepe']);
  });

  it('says once per session to sign in when a meal needed the AI and nobody is signed in', async () => {
    deployed(null);
    const fetchSpy = aiFetch();
    vi.stubGlobal('fetch', fetchSpy);
    useUiStore.getState().setReviewDraft(textDraft('durian crepe', context()));
    const first = renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(await screen.findByText(SIGN_IN_HINT)).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    // The local guess is still there to adjust.
    expect(useUiStore.getState().reviewDraft?.items.map((i) => [i.name, i.source])).toEqual([['Durian crepe', 'aiGuess']]);
    first.unmount();

    // The next meal that needs the AI goes through quietly.
    resetUiState();
    useUiStore.getState().setReviewDraft(textDraft('kuih ketayap pandan', context()));
    renderLogRoutes(PATHS.estimating);
    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(useUiStore.getState().toast).toBeNull();
    expect(screen.queryByText(SIGN_IN_HINT)).toBeNull();
  });

  it('says nothing about signing in for a meal the local estimator matched', async () => {
    deployed(null);
    useUiStore.getState().setReviewDraft(textDraft('nasi kandar ayam goreng, kubis, kuah campur, teh o ais', context()));
    renderLogRoutes(PATHS.estimating);

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(useUiStore.getState().reviewDraft?.items).toHaveLength(5);
    expect(session.getAccessToken).not.toHaveBeenCalled();
    expect(useUiStore.getState().toast).toBeNull();
  });

  it('asks a signed-out photo to sign in on screen, not a 600 kcal "Meal from photo"', async () => {
    // The session lookup can keep S10 up long enough to show the photo, and the stored test
    // photo isn't a real Blob after fake-indexeddb's clone, so object URLs are stubbed.
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meal-photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    deployed(null);
    const fetchSpy = aiFetch();
    vi.stubGlobal('fetch', fetchSpy);
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
    renderLogRoutes(PATHS.estimating);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'Sign in to read your photo' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Check your meal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More for Meal from photo' })).toBeNull();
    // The screen says it, so there's no one-off toast to miss.
    expect(screen.queryByText(SIGN_IN_HINT)).toBeNull();
    expect(useUiStore.getState().toast).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    // The photo is kept in the draft for when you're back.
    expect(useUiStore.getState().reviewDraft?.meta.photoId).toBe(photoId);
  });

  it('opens Settings from there, and reads the photo when you come back signed in', async () => {
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meal-photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let calls = 0;
    override.estimate = async () => {
      calls += 1;
      if (calls === 1) return failedCall('notSignedIn');
      const [guess] = failedCall('timeout', 'Hot lemon ginger tea').items;
      return { items: [{ ...guess!, pendingEstimate: false }], questions: [], unmatched: [], method: 'ai' };
    };
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, '', context()));
    const { router } = renderLogRoutes(PATHS.estimating);

    const alert = await screen.findByRole('alert');
    await user.click(within(alert).getByRole('button', { name: 'Open Settings' }));
    expect(router.state.location.pathname).toBe(PATHS.settings);
    expect(await screen.findByRole('heading', { name: /Settings screen/ })).toBeInTheDocument();
    expect(useUiStore.getState().reviewDraft?.meta.photoId).toBe(photoId);

    // Signed in under Settings, then Back: the photo is read again, nothing re-taken.
    await act(async () => {
      await router.navigate(-1);
    });
    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More for Hot lemon ginger tea' })).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('still lets a signed-out photo be logged from your library or by kcal', async () => {
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:meal-photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    override.estimate = async () => failedCall('notSignedIn');
    const photoId = await storePhoto(db, new Blob(['jpeg'], { type: 'image/jpeg' }), new Blob(['jpg'], { type: 'image/jpeg' }));
    useUiStore.getState().setReviewDraft(photoDraft(photoId, 'teh halia', context()));
    renderLogRoutes(PATHS.estimating);

    const alert = await screen.findByRole('alert');
    await user.click(within(alert).getByRole('button', { name: 'Enter kcal yourself' }));
    const sheet = await screen.findByRole('dialog', { name: 'Enter kcal yourself' });
    await user.type(within(sheet).getByLabelText('kcal'), '40');
    await user.click(within(sheet).getByRole('button', { name: 'Add to review' }));

    expect(await screen.findByRole('heading', { name: 'Check your meal' })).toBeInTheDocument();
    expect(screen.getByText('40 kcal')).toBeInTheDocument();
  });
});
