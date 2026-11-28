/*
 * The hooks screens use, and the app's own queue: started by useBootstrap, and without an estimate
 * endpoint (as in tests and CI) it sends nothing and says why.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { useBootstrap } from '@/app/bootstrap';
import { resetAll } from '@/db/actions';
import { db } from '@/db/db';
import { addPhoto, addTypedRows, createCook, discardCook, renameCook, touchCook } from './actions';
import { getCookQueueState, resetCookQueueForTests, resumeCookQueue, stopCookQueue, useCookQueueState } from './appQueue';
import { useCook, useOpenCooks, type CookLookup } from './hooks';

beforeEach(async () => {
  await resetAll();
});

afterEach(async () => {
  await resetCookQueueForTests();
  vi.unstubAllGlobals();
  await resetAll();
});

const nameOf = (found: CookLookup) => (found.status === 'ready' ? found.cook.name : found.status);

describe('useCook', () => {
  it('is loading, then missing for a cook that isn’t there', async () => {
    const { result } = renderHook(() => useCook('nope'));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('missing'));
  });

  it('is missing without an id', async () => {
    const { result } = renderHook(() => useCook(undefined));
    await waitFor(() => expect(result.current.status).toBe('missing'));
  });

  it('follows the cook and its photos, and notices it going', async () => {
    const cook = await createCook();
    const { result } = renderHook(() => useCook(cook.id));
    await waitFor(() => expect(nameOf(result.current)).toBe('New dish'));
    await renameCook(cook.id, 'Kari');
    await addPhoto(cook.id, new Blob(['x'], { type: 'image/jpeg' }), 'ingredient');
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', cook: { name: 'Kari' }, photos: [{ status: 'waiting' }] }));
    await discardCook(cook.id);
    await waitFor(() => expect(result.current.status).toBe('missing'));
  });

  it('never shows one cook under another’s id', async () => {
    const first = await createCook();
    await renameCook(first.id, 'First');
    const second = await createCook();
    await renameCook(second.id, 'Second');
    const seen: [string, string][] = [];
    const { result, rerender } = renderHook(
      ({ id }) => {
        const found = useCook(id);
        seen.push([id, nameOf(found)]);
        return found;
      },
      { initialProps: { id: first.id } },
    );
    await waitFor(() => expect(nameOf(result.current)).toBe('First'));
    rerender({ id: second.id });
    await waitFor(() => expect(nameOf(result.current)).toBe('Second'));
    expect(seen.filter(([id, name]) => (id === first.id && name === 'Second') || (id === second.id && name === 'First'))).toEqual([]);
  });
});

describe('useOpenCooks', () => {
  it('lists the cooks with something in them, the one used last first', async () => {
    const { result } = renderHook(() => useOpenCooks());
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual([]));
    const a = await createCook();
    await addTypedRows(a.id, '500 g ayam');
    const b = await createCook();
    await renameCook(b.id, 'Sayur');
    await createCook();
    await waitFor(() => expect(result.current?.map((c) => c.id)).toEqual([b.id, a.id]));
    await touchCook(a.id);
    await waitFor(() => expect(result.current?.map((c) => c.id)).toEqual([a.id, b.id]));
  });
});

describe('the app’s photo queue', () => {
  it('starts with the app, and without an endpoint sends nothing and says why', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const cook = await createCook();
    await addPhoto(cook.id, new Blob(['x'], { type: 'image/jpeg' }), 'ingredient');
    const state = renderHook(() => useCookQueueState());
    expect(state.result.current).toEqual({});
    const app = renderHook(() => useBootstrap());
    await waitFor(() => expect(app.result.current).toBe(true));
    await waitFor(() => expect(state.result.current).toEqual({ blocked: 'notConfigured' }));
    // A screen going away doesn't stop it.
    app.unmount();
    expect(getCookQueueState().blocked).toBe('notConfigured');
    expect(fetched).not.toHaveBeenCalled();
    expect((await db.cookPhotos.toArray())[0]).toMatchObject({ status: 'waiting' });
  });

  it('reads through the endpoint’s cook client once there is one', async () => {
    vi.stubEnv('VITE_ESTIMATE_URL', 'http://localhost/api/estimate');
    const kinds: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const sent = JSON.parse(String((init.body as FormData).get('request'))) as { kind: string };
      kinds.push(sent.kind);
      const food = {
        name: 'Ayam',
        gramsSeen: 900,
        packGrams: null,
        gramsFrom: 'scale',
        count: null,
        per100g: { kcal: 200, proteinG: 18, carbsG: 0, fatG: 14 },
        per100From: 'label',
        group: 'meat',
        duplicateOf: null,
        confidence: 'high',
      };
      return new Response(JSON.stringify({ kind: 'ingredient', foods: [food] }), { headers: { 'Content-Type': 'application/json' } });
    });
    try {
      const cook = await createCook();
      // jsdom's FormData only takes jsdom's own Blobs, which the test database doesn't give back.
      const RealFormData = FormData;
      vi.stubGlobal(
        'FormData',
        class extends RealFormData {
          override append(name: string, value: string | Blob): void {
            super.append(name, typeof value === 'string' ? value : 'photo');
          }
        },
      );
      await addPhoto(cook.id, new Blob(['x'], { type: 'image/jpeg' }), 'ingredient');
      renderHook(() => useBootstrap());
      await waitFor(async () => expect((await db.cooks.get(cook.id))?.ingredients).toMatchObject([{ name: 'Ayam', grams: 900, source: 'label', macros: { kcal: 1800 } }]));
      expect(kinds).toEqual(['ingredient']);
      expect((await db.cookPhotos.toArray())[0]).toMatchObject({ status: 'done' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('stops and resumes around a wipe', async () => {
    renderHook(() => useBootstrap());
    await waitFor(() => expect(getCookQueueState().blocked).toBe('notConfigured'));
    await stopCookQueue();
    await resetAll();
    resumeCookQueue();
    await waitFor(() => expect(getCookQueueState().blocked).toBe('notConfigured'));
  });
});
