import { CookSaveError } from '@/cook/actions';
import {
  BLOCK_REASON,
  POT_PHOTO_FAILURE,
  amountText,
  blockerReasons,
  foodInSentence,
  gramsText,
  joinNames,
  parseServings,
  parseTbsp,
  potPhotoFailure,
  saveFailureText,
  waitingReason,
} from './stepModel';
import { row } from './stepTestKit';

describe('typed numbers', () => {
  it('takes tablespoons from 0 to 50, with a point or a comma', () => {
    expect(['0', '3', '1.5', '1,5', ' .5 ', '50'].map(parseTbsp)).toEqual([0, 3, 1.5, 1.5, 0.5, 50]);
    for (const bad of ['', '-1', '51', 'two', '1.2.3', '1e1']) expect(parseTbsp(bad)).toBeUndefined();
  });

  it('takes whole servings from 1 to 30 only', () => {
    expect(['1', ' 8 ', '30'].map(parseServings)).toEqual([1, 8, 30]);
    for (const bad of ['', '0', '31', '2.5', '-3', 'six']) expect(parseServings(bad)).toBeUndefined();
  });
});

describe('wording', () => {
  it('reads weights nobody measured as estimates', () => {
    expect(amountText(row('Ayam', 900, 200, 'meat', { gramsFrom: 'eye' }))).toBe('about 900 g');
    expect(amountText(row('Telur', 150, 150, 'other', { gramsFrom: 'count' }))).toBe('about 150 g');
    expect(amountText(row('Santan', 200, 200, 'liquid', { gramsFrom: 'label' }))).toBe('200 g');
    expect(amountText(row('Beras', undefined, 360, 'rawGrain'))).toBe('amount not set yet');
    expect(gramsText(287)).toBe('285 g');
  });

  it('joins names and fits a food into a sentence', () => {
    expect([joinNames([]), joinNames(['A']), joinNames(['A', 'B']), joinNames(['A', 'B', 'C'])]).toEqual(['', 'A', 'A and B', 'A, B and C']);
    expect([foodInSentence('Potatoes'), foodInSentence('MSG'), foodInSentence(' daun kari ')]).toEqual(['potatoes', 'MSG', 'daun kari']);
  });

  it('counts photos, and blames an empty list on the photos while there are some', () => {
    const blockers = [
      { kind: 'photoPending', photoId: 'a' },
      { kind: 'photoPending', photoId: 'b' },
      { kind: 'photoFailed', photoId: 'c' },
      { kind: 'photoFailed', photoId: 'd' },
      { kind: 'noIngredients' },
    ] as const;
    expect(blockerReasons(blockers, { ingredients: [] }, true)).toEqual([
      '2 ingredient photos are still waiting or being read.',
      "2 ingredient photos couldn't be read. Try them again, type them instead or remove them.",
    ]);
    expect(blockerReasons([], { ingredients: [] }, true)).toEqual([]);
  });

  it('says why a photo waits or failed, never with a code', () => {
    expect(waitingReason({ readingAnother: true })).toBe("Another photo is being read first. This one's next.");
    for (const blocked of Object.keys(BLOCK_REASON) as (keyof typeof BLOCK_REASON)[]) {
      const text = waitingReason({ blocked, readingAnother: false });
      expect(text.startsWith(BLOCK_REASON[blocked])).toBe(true);
      expect(text).not.toContain(blocked === 'offline' ? 'undefined' : blocked);
    }
    expect(waitingReason({ blocked: 'rateLimited', retryAt: Date.parse('2026-10-16T11:45:00Z'), readingAnother: false, timeZone: 'Asia/Kuala_Lumpur' })).toBe(
      "You've reached the hourly limit for AI estimates. It tries again around 7:45pm.",
    );
    expect(potPhotoFailure(undefined)).toBe("The photo couldn't be read.");
    expect(potPhotoFailure('http')).toBe(POT_PHOTO_FAILURE.http);
  });

  it('words a save that didn’t happen', () => {
    expect(saveFailureText(new CookSaveError({ code: 'needsName' }))).toBe('Name the dish first.');
    expect(saveFailureText(new CookSaveError({ code: 'oilUnanswered' }))).toBe('Answer the cooking oil question first.');
    expect(saveFailureText(new CookSaveError({ code: 'blocked', blockers: [] }))).toBe("This dish isn't ready to save yet.");
    expect(saveFailureText(new Error('QuotaExceededError'))).toBe("Couldn't save the pot. Try again.");
  });
});
