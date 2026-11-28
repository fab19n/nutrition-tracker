import type { CookQueueBlock } from '@/cook/queue';
import { weighed } from './collectTestKit';
import {
  PHOTO_ERROR_TEXT,
  blockerLines,
  checkSplit,
  isEstimatedWeight,
  isRawRice,
  packOptions,
  parseNumberInput,
  queueNotice,
  remainderText,
  rowKcalText,
  startedText,
  weightLine,
} from './cookModel';

describe('weights', () => {
  it('reads as an estimate unless it was measured, printed or typed', () => {
    expect(isEstimatedWeight({ gramsFrom: 'eye' })).toBe(true);
    expect(isEstimatedWeight({ gramsFrom: 'count' })).toBe(true);
    expect(isEstimatedWeight({})).toBe(true);
    for (const gramsFrom of ['scale', 'label', 'typed'] as const) expect(isEstimatedWeight({ gramsFrom })).toBe(false);
  });

  it('says the weight and where it came from', () => {
    expect(weightLine(weighed('Ayam', 1200, 200, { gramsFrom: 'eye' }))).toBe('about 1,200 g · judged by eye');
    expect(weightLine(weighed('Telur', 150, 150, { gramsFrom: 'count', count: 3 }))).toBe('3 pieces · about 150 g · counted');
    expect(weightLine(weighed('Santan', 200, 200, { gramsFrom: 'label' }))).toBe('200 g · from the label');
    expect(weightLine(weighed('Telur', undefined, 150, { count: 1 }))).toBe('1 piece · no weight yet');
    expect(weightLine({ ...weighed('Santan', undefined, 200), per100g: undefined, amount: '1 tin' })).toBe('1 tin');
  });

  it('shows kcal as an estimate, and a row without its weight as nothing for now', () => {
    expect(rowKcalText(weighed('Ayam', 912, 200))).toBe('~1,820 kcal');
    expect(rowKcalText(weighed('Ayam', undefined, 200))).toBe('0 kcal for now');
  });

  it('offers a pack’s shares only for a pack', () => {
    expect(packOptions(weighed('Ayam', 500, 200))).toEqual([]);
    expect(packOptions(weighed('Santan', undefined, 200, { packGrams: 1000 })).map((o) => [o.label, o.grams, o.spoken])).toEqual([
      ['All', 1000, 'All of it, about 1,000 g'],
      ['½', 500, 'Half, about 500 g'],
      ['¼', 250, 'A quarter, about 250 g'],
    ]);
  });

  it('measures only raw rice by the cup', () => {
    expect(isRawRice({ group: 'rawGrain', name: 'Beras basmathi' })).toBe(true);
    expect(isRawRice({ group: 'rawGrain', name: 'Rice' })).toBe(true);
    expect(isRawRice({ group: 'rawGrain', name: 'Oats' })).toBe(false);
    expect(isRawRice({ group: 'other', name: 'Rice flour' })).toBe(false);
  });

  it('reads what people type', () => {
    expect(parseNumberInput('900')).toBe(900);
    expect(parseNumberInput(' 900 g ')).toBe(900);
    expect(parseNumberInput('1,200')).toBe(1200);
    expect(parseNumberInput('1.2kg')).toBe(1200);
    expect(parseNumberInput('7,5')).toBe(7.5);
    expect(parseNumberInput('~40g')).toBe(40);
    for (const bad of ['', 'lots', '-5', '1 or 2', '5..', 'g']) expect(parseNumberInput(bad)).toBeUndefined();
  });
});

describe('split', () => {
  it('gives this dish what’s left', () => {
    expect(remainderText(['300', ''], 900)).toBe('600');
    expect(remainderText(['1000'], 900)).toBe('0');
    expect(remainderText(['33.3', '33.3'], 100)).toBe('33.4');
  });

  it('needs shares that add up, in two dishes or more', () => {
    expect(checkSplit('grams', ['600', '300'], 900)).toEqual({ status: 'The shares add up to 900 g.', shares: [600, 300] });
    expect(checkSplit('grams', ['600', '299.6'], 900).shares).toEqual([600, 299.6]);
    expect(checkSplit('grams', ['600', '200'], 900)).toEqual({
      status: '100 g still to share.',
      error: 'The shares must add up to 900 g. 100 g still to share.',
    });
    expect(checkSplit('grams', ['900', ''], 900).error).toBe('Give at least two dishes a share.');
    expect(checkSplit('grams', ['600', 'some'], 900).error).toBe('Use numbers only.');
    expect(checkSplit('grams', ['899.95', '0.05'], 900).error).toBe('Use numbers only.');
  });

  it('counts a row without a weight in percent, given to the engine as fractions', () => {
    expect(checkSplit('fraction', ['75', '25'], 100).shares).toEqual([0.75, 0.25]);
    expect(checkSplit('fraction', ['33', '33', '33'], 100).shares).toEqual([0.33, 0.33, 0.33]);
    expect(checkSplit('fraction', ['60', '60'], 100).error).toBe('The shares must add up to 100%. 20% too much.');
  });
});

describe('wording', () => {
  it('never shows a code', () => {
    for (const text of Object.values(PHOTO_ERROR_TEXT)) {
      expect(text).toMatch(/^[A-Z].*\.$/);
      expect(text).not.toMatch(/[a-z][A-Z]/);
    }
  });

  it('has a notice for every reason the queue waits', () => {
    const reasons: CookQueueBlock[] = [
      'aiOff',
      'notConfigured',
      'offline',
      'notSignedIn',
      'rateLimited',
      'unreachable',
      'forbidden',
      'outdatedServer',
    ];
    for (const reason of reasons) {
      const notice = queueNotice(reason, undefined, undefined);
      expect(notice.lead.length).toBeGreaterThan(5);
      expect(notice.text.length).toBeGreaterThan(5);
    }
    expect(queueNotice('rateLimited', Date.parse('2026-10-16T11:45:00Z'), 'Asia/Kuala_Lumpur').text).toBe(
      'Reading starts again by itself at about 7:45pm.',
    );
    expect(queueNotice('rateLimited', undefined, undefined).text).toBe('Reading starts again by itself a little later.');
  });

  it('says what day a dish was started, unless today', () => {
    expect(startedText('2026-10-16', '2026-10-16')).toBeUndefined();
    expect(startedText('2026-10-15', '2026-10-16')).toBe('started yesterday');
    expect(startedText('2026-10-13', '2026-10-16')).toBe('started Tue');
    expect(startedText('2026-10-01', '2026-10-16')).toBe('started Thu 1 Oct');
  });

  it('lists what is left once each, and drops "add an ingredient" while photos are unsettled', () => {
    const lines = blockerLines(
      [
        { kind: 'photoPending', photoId: 'a' },
        { kind: 'photoPending', photoId: 'b' },
        { kind: 'noIngredients' },
      ],
      [],
      false,
    );
    expect(lines.map((line) => line.text)).toEqual(["2 photos aren't read yet. Wait for them, or remove them."]);
  });
});
