import type { MealItem } from '@/domain/types';
import { catchUp, pendingRequest, withEstimated } from './pending';

function item(name: string, patch: Partial<MealItem> = {}): MealItem {
  return { id: name, name, unitMacros: { kcal: 600, proteinG: 30, carbsG: 60, fatG: 20 }, quantity: 1, uncertainty: 0.2, source: 'aiGuess', ...patch };
}
const waiting = (name: string, patch: Partial<MealItem> = {}) => item(name, { pendingEstimate: true, ...patch });
const photo = new Blob(['p']);

describe('pendingRequest', () => {
  it('sends the photo with its caption, Place and slot', () => {
    expect(pendingRequest({ items: [waiting('Meal from photo')], text: 'nasi kandar', placeId: 'p1', slot: 'lunch' }, { photo })).toEqual({
      photo,
      caption: 'nasi kandar',
      placeId: 'p1',
      slot: 'lunch',
    });
    expect(pendingRequest({ items: [waiting('Meal from photo')] }, { photo })).toEqual({ photo });
  });

  it('sends the whole text when all of it waits, else only what does', () => {
    expect(pendingRequest({ items: [waiting('Durian crepe')], text: 'durian crepe besar' }, {})).toEqual({ text: 'durian crepe besar' });
    expect(pendingRequest({ items: [item('Teh tarik'), waiting('Durian crepe')], text: 'teh tarik, durian crepe' }, {})).toEqual({ text: 'Durian crepe' });
  });

  it('puts a size picked while waiting into words', () => {
    const variants = ['Small', 'Normal', 'Big'].map((label) => ({ id: label, label, macros: { kcal: 1, proteinG: 0, carbsG: 0, fatG: 0 } }));
    const big = waiting('Meal from photo', { variants, selectedVariant: 2, edited: true, original: { selectedVariant: 1, quantity: 1, unitMacros: item('x').unitMacros } });
    expect(pendingRequest({ items: [big], text: 'nasi kandar' }, { photo })?.caption).toBe('nasi kandar, big portion');
  });

  it("doesn't ask again for a dish you took off", () => {
    const left = [waiting('Durian crepe')];
    expect(pendingRequest({ items: left, text: 'nasi lemak, durian crepe' }, {})).toEqual({ text: 'Durian crepe' });
    expect(pendingRequest({ items: left, text: 'nasi lemak, durian crepe' }, { photo })?.caption).toMatch(/^Durian crepe, no nasi lemak/i);
  });

  it('keeps the amount when only part of the text is asked', () => {
    const meal = { items: [item('Teh tarik'), waiting('Kuih zzqx', { quantity: 3 })], text: '3 kuih zzqx, teh tarik' };
    expect(pendingRequest(meal, {})).toEqual({ text: '3 Kuih zzqx' });
  });

  it("doesn't take a caption for the plate when the photo isn't here", () => {
    expect(pendingRequest({ items: [waiting('Meal from photo')], text: 'extra spicy' }, {})).toBeUndefined();
    expect(pendingRequest({ items: [waiting('Durian crepe')], text: 'durian crepe', photoId: 'p' }, {})).toBeUndefined();
  });

  it('has nothing to ask without a photo or words, or with nothing pending', () => {
    expect(pendingRequest({ items: [waiting('Meal from photo')] }, {})).toBeUndefined();
    expect(pendingRequest({ items: [item('Rice')], text: 'rice' }, { photo })).toBeUndefined();
  });
});

describe('withEstimated', () => {
  const names = (items: MealItem[]) => items.map((i) => i.name);

  it('puts the answer where the pending item was and keeps what you added', () => {
    const items = [item('Kopi'), waiting('Meal from photo'), item('Egg')];
    expect(names(withEstimated(items, [item('Rice'), item('Fish')]))).toEqual(['Kopi', 'Rice', 'Fish', 'Egg']);
  });

  it("doesn't add food you had settled a second time", () => {
    const tea = item('Teh o ais', { catalogueId: 'teh-o-ais' });
    expect(names(withEstimated([waiting('Meal from photo'), tea], [item('Rice'), item('Iced tea', { catalogueId: 'teh-o-ais' })]))).toEqual(['Rice', 'Teh o ais']);
  });

  it('keeps the split you chose while it waited', () => {
    const shared = withEstimated([waiting('Meal from photo', { sharedBy: 3 })], [item('Rice'), item('Fish')]);
    expect(shared.map((i) => i.sharedBy)).toEqual([3, 3]);
    // The caption said which dish: only that one is split.
    const caption = withEstimated([waiting('Fish', { sharedBy: 2 })], [item('Rice'), item('Fish', { sharedBy: 2 })]);
    expect(caption.map((i) => i.sharedBy)).toEqual([undefined, 2]);
    // "Just me" picked after a caption that said otherwise.
    expect(withEstimated([waiting('Fish')], [item('Fish', { sharedBy: 2 })]).map((i) => i.sharedBy)).toEqual([undefined]);
  });

  it('leaves the meal alone when nothing came back or nothing waits', () => {
    expect(names(withEstimated([waiting('Meal from photo')], []))).toEqual(['Meal from photo']);
    expect(names(withEstimated([item('Rice')], [item('Fish')]))).toEqual(['Rice']);
  });
});

describe('changes made while it was asked', () => {
  it('leaves off a waiting item you took off', () => {
    const crepe = waiting('Durian crepe');
    const laksa = waiting('Laksa zzqx');
    expect(withEstimated([laksa], [item('Durian crepe'), item('Laksa')], [crepe, laksa]).map((i) => i.name)).toEqual(['Laksa']);
  });

  it('brings an older copy up to date once', () => {
    const photoItem = waiting('Meal from photo');
    const tea = item('Teh tarik');
    const stored = [item('Rice'), tea, item('Kuih')];
    const known = [photoItem, tea];
    expect(catchUp([photoItem, tea], stored, known, [item('Kuih')])?.map((i) => i.name)).toEqual(['Rice', 'Teh tarik']);
    expect(catchUp([tea], stored, known)).toBeUndefined();
    expect(catchUp([photoItem], [photoItem], known)).toBeUndefined();
  });
});
