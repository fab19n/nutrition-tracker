import { describe, expect, it } from 'vitest';
import { byId } from '@/data/catalogue';
import { itemFromCatalogue } from '@/domain/meal';
import { addOnsFor } from './addOns';

const item = (id: string) => itemFromCatalogue(byId(id)!, { id: `item-${id}` });

describe('addOnsFor', () => {
  it('offers the table chillies under a pan mee', () => {
    const panMee = item('mala-pan-mee');
    expect(addOnsFor(panMee, [panMee]).map((f) => f.id)).toEqual(['chilli-flakes-oil', 'chilli-paste', 'green-chilli-paste']);
  });

  it('leaves out an add-on already on the meal', () => {
    const panMee = item('pan-mee');
    expect(addOnsFor(panMee, [panMee, item('chilli-paste')]).map((f) => f.id)).toEqual(['chilli-flakes-oil', 'green-chilli-paste']);
  });

  it('offers nothing for a dish without add-ons or an item off the catalogue', () => {
    const roti = item('roti-canai');
    expect(addOnsFor(roti, [roti])).toEqual([]);
    const own = { ...roti, catalogueId: undefined };
    expect(addOnsFor(own, [own])).toEqual([]);
  });
});
