import { describe, it, expect } from 'vitest';
import { selectFormat } from '../format-selector.js';
import type { ProductCategory } from '../../shared/types.js';

describe('selectFormat', () => {
  it('maps supplements to voiceover format with 20s duration', () => {
    const result = selectFormat('supplements');
    expect(result.format).toBe('voiceover');
    expect(result.durationTarget).toBe(20);
  });

  it('maps fitness-tools to demo format with 30s duration', () => {
    const result = selectFormat('fitness-tools');
    expect(result.format).toBe('demo');
    expect(result.durationTarget).toBe(30);
  });

  it('maps recovery to demo format with 30s duration', () => {
    const result = selectFormat('recovery');
    expect(result.format).toBe('demo');
    expect(result.durationTarget).toBe(30);
  });

  it('maps sleep-wellness to hook-text format with 20s duration', () => {
    const result = selectFormat('sleep-wellness');
    expect(result.format).toBe('hook-text');
    expect(result.durationTarget).toBe(20);
  });

  it('maps weight-management to voiceover-before-after format with 25s duration', () => {
    const result = selectFormat('weight-management');
    expect(result.format).toBe('voiceover-before-after');
    expect(result.durationTarget).toBe(25);
  });

  it('maps general-health to voiceover format with 20s duration', () => {
    const result = selectFormat('general-health');
    expect(result.format).toBe('voiceover');
    expect(result.durationTarget).toBe(20);
  });

  it('covers all ProductCategory values', () => {
    const allCategories: ProductCategory[] = [
      'supplements',
      'fitness-tools',
      'recovery',
      'sleep-wellness',
      'weight-management',
      'general-health',
    ];
    for (const category of allCategories) {
      const result = selectFormat(category);
      expect(result.format).toBeTruthy();
      expect(result.durationTarget).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Unknown categories
//
// `category` reaches selectFormat from `readProductQueue`, which is a
// `JSON.parse(...) as QueuedProduct[]` with no validation, so at runtime it is
// whatever string sits in product-queue.json. The six tests above pin every
// valid key and reported 100% coverage of this file while both unlisted-key
// paths were broken.
// ---------------------------------------------------------------------------

describe('selectFormat — categories outside the union', () => {
  it('rejects a category that is merely miscapitalised', () => {
    expect(() => selectFormat('Supplements' as ProductCategory)).toThrow(/unknown product category/);
  });

  it('names the category it rejected', () => {
    expect(() => selectFormat('skincare' as ProductCategory)).toThrow(/"skincare"/);
  });

  it('lists the categories it does know', () => {
    expect(() => selectFormat('skincare' as ProductCategory)).toThrow(/supplements/);
  });

  it('rejects an empty category', () => {
    expect(() => selectFormat('' as ProductCategory)).toThrow(/unknown product category/);
  });

  it('rejects a missing category', () => {
    expect(() => selectFormat(undefined as unknown as ProductCategory)).toThrow(
      /unknown product category/,
    );
  });

  // The silent half of the defect. A bare FORMAT_MAP[category] lookup answered
  // these from Object.prototype instead of throwing, so the scriptwriter built
  // and sent a prompt reading "## Video Format: undefined" and saved a script
  // with format: undefined. Probed before the guard existed — all four returned
  // format=undefined duration=undefined with no error.
  it.each(['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty'])(
    'rejects %s rather than answering from Object.prototype',
    (inherited) => {
      expect(() => selectFormat(inherited as ProductCategory)).toThrow(/unknown product category/);
    },
  );
});
