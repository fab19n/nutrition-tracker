import type { MealItem } from '@/domain/types';
import { itemMacros } from '@/domain/meal';
import { estimateLocally } from './localEstimator';
import { applySharing, readSharing } from './sharing';

function item(name: string, patch: Partial<MealItem> = {}): MealItem {
  return { id: name, name, unitMacros: { kcal: 600, proteinG: 30, carbsG: 60, fatG: 20 }, quantity: 1, uncertainty: 0.2, source: 'aiGuess', ...patch };
}
const splits = (items: MealItem[]) => items.map((i) => [i.name, i.sharedBy ?? 1]);

describe('readSharing', () => {
  it.each([
    ['siakap stim for 2 people', 2, 'sized', 'siakap stim'],
    ['nasi lemak untuk 3 orang', 3, 'sized', 'nasi lemak'],
    ['maggi goreng share 2 orang', 2, 'split', 'maggi goreng'],
    ['pizza shared by 4', 4, 'split', 'pizza'],
    ['pizza split 3 ways', 3, 'split', 'pizza'],
    ['roti canai kongsi berdua', 2, 'split', 'roti canai'],
    ['tomyam kongsi dua orang', 2, 'split', 'tomyam'],
    ['ayam goreng shared with my wife', 2, 'split', 'ayam goreng'],
    ['steamboat shared with 3 friends', 4, 'split', 'steamboat'],
    ['steamboat (share 5 pax)', 5, 'split', 'steamboat'],
    ['siakap stim shared with my wife and son', 3, 'split', 'siakap stim'],
    ['siakap stim shared with my wife, son and daughter', 4, 'split', 'siakap stim'],
    ['siakap stim shared with wife and 2 kids', 4, 'split', 'siakap stim'],
    ['nasi lemak kongsi dengan kawan-kawan', 3, 'split', 'nasi lemak'],
    ['maggi goreng kongsi berdua dengan suami', 2, 'split', 'maggi goreng'],
    ['nasi lemak share 2 orang with my wife', 2, 'split', 'nasi lemak'],
    ['I shared with my wife', 2, 'split', ''],
    ["it's shared with my wife", 2, 'split', ''],
    ['we shared it with friends', 3, 'split', ''],
    ['we split it 3 ways', 3, 'split', ''],
    ['it was shared with my wife only', 2, 'split', ''],
    ['10 satay for 2 people', 2, 'split', '10 satay'],
    ['nasi lemak tak kongsi dengan kawan', 1, 'split', 'nasi lemak'],
    ['not for 2 people', 1, 'split', ''],
    ['not spicy tomyam share 2 orang', 2, 'split', 'not spicy tomyam'],
  ])('%s', (text, people, kind, dish) => {
    expect(readSharing(text)?.parts).toEqual([{ people, kind, dish }]);
    expect(readSharing(text)?.text).toBe(dish);
  });

  it.each(['nasi lemak, teh o ais', '2 roti canai', 'protein shake', 'banana split', 'nasi goreng for 1 person', 'share 2 roti canai', 'nasi lemak for 40 people'])(
    'leaves "%s" alone',
    (text) => expect(readSharing(text)).toBeUndefined(),
  );

  it('keeps the other parts, and tells the AI it is a whole dish', () => {
    expect(readSharing('siakap stim for 2 people, nasi putih, teh o ais')).toMatchObject({
      text: 'siakap stim, nasi putih, teh o ais',
      aiText: 'siakap stim (whole dish, sized for 2 people), nasi putih, teh o ais',
      others: ['nasi putih', 'teh o ais'],
    });
    expect(readSharing('nasi putih, siakap, share 2 orang')).toMatchObject({ text: 'nasi putih, siakap', aiText: 'nasi putih, siakap' });
    expect(readSharing('share 2 orang')).toMatchObject({ text: '', aiText: '' });
  });
});

describe('applySharing', () => {
  const read = (text: string) => readSharing(text) ?? { text: '', aiText: '', parts: [], others: [], dishes: [] };

  it('splits only the dish that was shared', () => {
    const items = [item('Siakap stim'), item('Nasi putih'), item('Teh o ais')];
    expect(splits(applySharing(items, read('siakap stim for 2 people, nasi putih, teh o ais')))).toEqual([['Siakap stim', 2], ['Nasi putih', 1], ['Teh o ais', 1]]);
  });

  it('finds a dish the AI named differently by what the rest names', () => {
    const items = [item('Steamed sea bass'), item('Nasi putih')];
    expect(splits(applySharing(items, read('siakap stim for 2 people, nasi putih')))).toEqual([['Steamed sea bass', 2], ['Nasi putih', 1]]);
  });

  it('splits everything when the words stand alone, or name the only dish typed', () => {
    const items = [item('Coconut rice'), item('Sambal')];
    expect(splits(applySharing(items, read('nasi lemak, share 2 orang')))).toEqual([['Coconut rice', 2], ['Sambal', 2]]);
    expect(splits(applySharing(items, read('nasi lemak share 2 orang')))).toEqual([['Coconut rice', 2], ['Sambal', 2]]);
  });

  it('with a photo, a caption that names one dish splits that dish', () => {
    const items = [item('Siakap stim'), item('White rice')];
    expect(splits(applySharing(items, read('siakap for 2 people'), { photo: true }))).toEqual([['Siakap stim', 2], ['White rice', 1]]);
  });
});

describe('the offline matcher with shared dishes', () => {
  it('no longer reads "share 2 orang" as a shake and two oranges', () => {
    const { items, unmatched } = estimateLocally({ text: 'maggi goreng share 2 orang' }, { personal: [] });
    const alone = estimateLocally({ text: 'maggi goreng' }, { personal: [] }).items;
    expect(items.map((i) => i.name)).toEqual(alone.map((i) => i.name));
    expect(items.map((i) => i.sharedBy)).toEqual(alone.map(() => 2));
    expect(unmatched).toEqual([]);
    expect(itemMacros(items[0] as MealItem).kcal).toBeCloseTo(itemMacros(alone[0] as MealItem).kcal / 2);
  });

  it('counts one portion of a dish for 2 people, not two', () => {
    const [shared, rice] = estimateLocally({ text: 'siakap stim for 2 people, nasi putih' }, { personal: [] }).items as [MealItem, MealItem];
    const [alone] = estimateLocally({ text: 'siakap stim' }, { personal: [] }).items as [MealItem];
    expect([shared.quantity, shared.sharedBy]).toEqual([2, 2]);
    expect(itemMacros(shared).kcal).toBeCloseTo(itemMacros(alone).kcal);
    expect(rice.sharedBy).toBeUndefined();
  });
});

describe('what a shared dish does not take with it', () => {
  const read = (text: string) => estimateLocally({ text }, { personal: [] }).items;
  const kcal = (text: string) => read(text).map((i) => Math.round(itemMacros(i).kcal));

  it.each([
    ['teh tarik, teh o ais share 2 orang', 'teh tarik, teh o ais', [1, 2]],
    ['nasi goreng share 2 orang, nasi putih', 'nasi goreng, nasi putih', [2, 1]],
    ['maggi goreng share 2 orang and teh ais', 'maggi goreng, teh ais', [2, 1]],
  ])('%s', (shared, plain, people) => {
    expect(read(shared).map((i) => i.name)).toEqual(read(plain).map((i) => i.name));
    expect(read(shared).map((i) => i.sharedBy ?? 1)).toEqual(people);
  });

  it('keeps the first dish whole when the second has its words', () => {
    const alone = kcal('nasi lemak ayam');
    expect(kcal('nasi lemak ayam, ayam goreng shared with wife').slice(0, alone.length)).toEqual(alone);
  });

  it.each([
    ['nasi lemak, I shared with my wife', 'nasi lemak'],
    ['nasi lemak, shared it with my wife', 'nasi lemak'],
    ['nasi lemak, teh tarik, semua share 2 orang', 'nasi lemak, teh tarik'],
    ['nasi lemak, makan berdua dengan isteri', 'nasi lemak'],
    ['10 satay, for 2 people', '10 satay'],
  ])('%s: half of all of it, and nothing made up', (shared, plain) => {
    expect(read(shared).map((i) => i.name)).toEqual(read(plain).map((i) => i.name));
    kcal(shared).forEach((n, i) => expect(Math.abs(n - (kcal(plain)[i] as number) / 2)).toBeLessThanOrEqual(1));
  });

  it('takes "it\'s for 2 people" as a double dish: your share is one portion', () => {
    expect(read("nasi lemak, it's for 2 people").map((i) => [i.quantity, i.sharedBy])).toEqual([[2, 2]]);
    expect(kcal("nasi lemak, it's for 2 people")).toEqual(kcal('nasi lemak'));
  });

  it("doesn't take mum's curry for mum", () => {
    expect(readSharing("siakap stim shared with my wife, mum's chicken curry")).toMatchObject({ parts: [{ people: 2, dish: 'siakap stim' }], others: ["mum's chicken curry"] });
  });

  it('reads long text quickly', () => {
    const started = performance.now();
    readSharing(`${'shared with my wife and '.repeat(400)}nasi`);
    readSharing('my wife, my son and '.repeat(400));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('divides a typed count instead of multiplying it', () => {
    for (const dish of ['10 satay', '2 roti canai']) {
      expect(kcal(`${dish} for 2 people`)[0]).toBeCloseTo((kcal(dish)[0] as number) / 2, -1);
    }
    expect(kcal('nasi lemak tak kongsi dengan kawan')).toEqual(kcal('nasi lemak'));
  });

  it('finds AI items by their best match, then by the order typed', () => {
    const sharing = readSharing('teh tarik, teh o ais share 2 orang');
    if (!sharing) throw new Error('unread');
    expect(splits(applySharing([item('Teh Tarik'), item('Teh O Ais')], sharing))).toEqual([['Teh Tarik', 1], ['Teh O Ais', 2]]);
    expect(splits(applySharing([item('Pulled milk'), item('Iced black')], sharing))).toEqual([['Pulled milk', 1], ['Iced black', 2]]);
  });
});
