import { describe, expect, it } from 'vitest';
import { nextGrowthConcept } from '../src/stages/concept.js';
import { channel, seeded } from './helpers/growth.js';

describe('growth concept', () => {
  const survival = channel('survival');
  const first = nextGrowthConcept(survival, [], seeded(1));

  it('uses every item of the format exactly once', () => {
    expect([...first.items].sort()).toEqual([...(survival.growth.formats[0]?.items ?? [])].sort());
  });

  it('numbers episodes within a format', () => {
    expect(nextGrowthConcept(survival, [first], seeded(2)).episode).toBe(2);
  });

  it('does not open two episodes in a row on the same item', () => {
    expect(nextGrowthConcept(survival, [first], seeded(1)).items[0]).not.toBe(first.items[0]);
  });

  it('picks the format used least', () => {
    const base = survival.growth.formats[0];
    if (!base) throw new Error('survival has no format');
    const two = { ...survival, growth: { formats: [base, { ...base, id: 'second' }] } };
    expect(nextGrowthConcept(two, [first], seeded(3)).format).toBe('second');
  });

  it('stops when no new order can be found', () => {
    expect(() => nextGrowthConcept(survival, [first], () => 0.999)).not.toThrow();
    const same = nextGrowthConcept(survival, [], () => 0.5);
    expect(() => nextGrowthConcept(survival, [same], () => 0.5)).toThrow(/add items/);
  });
});
