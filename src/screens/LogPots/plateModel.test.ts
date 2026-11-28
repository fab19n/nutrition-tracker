import { logPotsState } from './navState';
import { amountText, halfStepDown, halfStepUp, plateAmount, plateServingsText } from './plateModel';

const TODAY = '2026-10-16';
const pot = { id: 'p', cookedOn: '2026-10-14', servingsLeft: 3 };

describe('Make my plate amounts', () => {
  it('steps in halves, within what is there', () => {
    expect(halfStepUp(0, 3)).toBe(0.5);
    expect(halfStepUp(2.5, 3)).toBe(3);
    expect(halfStepUp(1, 1.3)).toBe(1.3);
    expect(halfStepUp(1.3, 3)).toBe(1.5);
    expect(halfStepDown(1.3)).toBe(1);
    expect(halfStepDown(1.5)).toBe(1);
    expect(halfStepDown(0.3)).toBe(0);
    expect(halfStepDown(0.5, 0.5)).toBe(0.5);
  });

  it('words the amount', () => {
    expect(plateServingsText(0)).toBe('None');
    expect(plateServingsText(0.5)).toBe('½ serving');
    expect(plateServingsText(1)).toBe('1 serving');
    expect(plateServingsText(2.5)).toBe('2½ servings');
    expect(amountText(1.3000000001)).toBe('1.3');
  });

  it('starts today’s pots and the one just saved at 1, others at none', () => {
    expect(plateAmount(pot, {}, TODAY)).toBe(0);
    expect(plateAmount({ ...pot, cookedOn: TODAY }, {}, TODAY)).toBe(1);
    expect(plateAmount(pot, {}, TODAY, 'p')).toBe(1);
    expect(plateAmount(pot, { p: 0 }, TODAY, 'p')).toBe(0);
  });

  it('starts a pot cooked after the meal’s day at none', () => {
    const fresh = { ...pot, cookedOn: TODAY };
    expect(plateAmount(fresh, {}, TODAY, undefined, '2026-10-15')).toBe(0);
    expect(plateAmount(fresh, {}, TODAY, undefined, TODAY)).toBe(1);
    // Your own choice stands, and so does the pot just saved.
    expect(plateAmount(fresh, { p: 1 }, TODAY, undefined, '2026-10-15')).toBe(1);
    expect(plateAmount(fresh, {}, TODAY, 'p', '2026-10-15')).toBe(1);
  });

  it('never gives more than is left', () => {
    expect(plateAmount({ ...pot, servingsLeft: 0.5 }, {}, TODAY, 'p')).toBe(0.5);
    expect(plateAmount({ ...pot, servingsLeft: 1 }, { p: 2.5 }, TODAY)).toBe(1);
    expect(plateAmount({ ...pot, servingsLeft: 0 }, { p: 1 }, TODAY)).toBe(0);
  });

  it('reads only well-formed router state', () => {
    expect(logPotsState(null)).toEqual({});
    expect(logPotsState('x')).toEqual({});
    expect(logPotsState({ savedPotId: 4, eatenAt: 'yesterday', sheet: true })).toEqual({});
    const state = { savedPotId: 'p', eatenAt: '2026-10-15T13:00:00.000Z', slot: 'dinner', placeId: 'home' };
    expect(logPotsState(state)).toEqual(state);
  });
});
