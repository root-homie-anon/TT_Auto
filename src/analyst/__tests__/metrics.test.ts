import { describe, it, expect } from 'vitest';
import type { ProductCategory, VideoPerformance } from '../../shared/types.js';
import {
  AVOID_MEDIAN_MULTIPLIER,
  DEFAULT_CATEGORY,
  HIGH_PERFORMER_MEDIAN_MULTIPLIER,
  calculateMetrics,
  classifyCategoriesByEngagement,
  inferCategory,
  type CategoryEngagement,
} from '../metrics.js';

function perf(overrides: Partial<VideoPerformance>): VideoPerformance {
  return {
    views: 0,
    likes: 0,
    comments: 0,
    shares: 0,
    clicks: 0,
    conversions: 0,
    commissionEarned: 0,
    ...overrides,
  };
}

describe('calculateMetrics', () => {
  it('computes view-normalised rates on the happy path', () => {
    const m = calculateMetrics(
      perf({ views: 100, likes: 10, comments: 5, shares: 5, clicks: 20, conversions: 4, commissionEarned: 50 }),
    );
    expect(m.engagementRate).toBeCloseTo(0.2);
    expect(m.clickThroughRate).toBeCloseTo(0.2);
    expect(m.conversionRate).toBeCloseTo(0.2);
    expect(m.revenuePerView).toBeCloseTo(0.5);
  });

  it('returns all zeros for a zero-view video with zero counters', () => {
    const m = calculateMetrics(perf({ views: 0 }));
    expect(m.engagementRate).toBe(0);
    expect(m.clickThroughRate).toBe(0);
    expect(m.conversionRate).toBe(0);
    expect(m.revenuePerView).toBe(0);
  });

  it('treats zero views as 1 in the denominator (never divides by zero)', () => {
    const m = calculateMetrics(perf({ views: 0, likes: 3 }));
    expect(m.engagementRate).toBe(3);
    expect(Number.isFinite(m.engagementRate)).toBe(true);
  });

  it('returns 0 conversion rate when there were no clicks (never NaN)', () => {
    const m = calculateMetrics(perf({ views: 10, clicks: 0, conversions: 5 }));
    expect(m.conversionRate).toBe(0);
    expect(Number.isNaN(m.conversionRate)).toBe(false);
  });

  it('computes conversion rate from clicks when present', () => {
    const m = calculateMetrics(perf({ views: 10, clicks: 10, conversions: 3 }));
    expect(m.conversionRate).toBeCloseTo(0.3);
  });
});

describe('inferCategory', () => {
  it.each<[string, ProductCategory]>([
    ['Vitamin D3 Drops', 'supplements'],
    ['Resistance Band Set', 'fitness-tools'],
    ['Deep Tissue Massage Gun', 'recovery'],
    ['Melatonin Sleep Gummies', 'sleep-wellness'],
    ['Waist Trimmer Belt', 'weight-management'],
  ])('maps %j to %s', (name, expected) => {
    expect(inferCategory(name)).toBe(expected);
  });

  it('is case-insensitive', () => {
    expect(inferCategory('COLLAGEN PEPTIDES')).toBe('supplements');
  });

  it('matches on substrings (massag → recovery)', () => {
    expect(inferCategory('Handheld Massager')).toBe('recovery');
  });

  it('falls back to the default category when nothing matches', () => {
    expect(inferCategory('Mystery Wellness Gadget')).toBe(DEFAULT_CATEGORY);
    expect(DEFAULT_CATEGORY).toBe('general-health');
  });

  it('resolves keyword overlap by ladder order: "sleep tracker" → fitness-tools', () => {
    // `tracker` (fitness-tools) is checked before `sleep` (sleep-wellness).
    expect(inferCategory('Sleep Tracker Ring')).toBe('fitness-tools');
  });

  it('resolves keyword overlap by ladder order: "weighted blanket" → sleep-wellness', () => {
    // Matches both `blanket` (sleep-wellness, row 4) and `weight` (weight-management,
    // row 5). The earlier row wins, so blanket beats weight here.
    expect(inferCategory('Weighted Blanket')).toBe('sleep-wellness');
  });
});

describe('classifyCategoriesByEngagement', () => {
  it('returns empty buckets for an empty input', () => {
    expect(classifyCategoriesByEngagement([])).toEqual({ highPerforming: [], avoid: [] });
  });

  it('classifies neither bucket for a single category (it is its own median)', () => {
    const scores: CategoryEngagement[] = [{ category: 'supplements', avgEngagement: 5 }];
    expect(classifyCategoriesByEngagement(scores)).toEqual({ highPerforming: [], avoid: [] });
  });

  it('splits high above 1.2x median and avoid below 0.5x median, in descending order', () => {
    const scores: CategoryEngagement[] = [
      { category: 'recovery', avgEngagement: 4 },
      { category: 'supplements', avgEngagement: 10 },
      { category: 'sleep-wellness', avgEngagement: 1 },
      { category: 'fitness-tools', avgEngagement: 5 },
    ];
    // sorted desc: [10, 5, 4, 1]; median = index floor(4/2)=2 → 4.
    // high: > 4*1.2=4.8 → supplements(10), fitness-tools(5); avoid: < 4*0.5=2 → sleep-wellness(1).
    expect(classifyCategoriesByEngagement(scores)).toEqual({
      highPerforming: ['supplements', 'fitness-tools'],
      avoid: ['sleep-wellness'],
    });
  });

  it('picks the lower of two middle values as the median on an even count', () => {
    const scores: CategoryEngagement[] = [
      { category: 'supplements', avgEngagement: 10 },
      { category: 'recovery', avgEngagement: 2 },
    ];
    // sorted desc: [10, 2]; median = index floor(2/2)=1 → 2.
    // high: > 2*1.2=2.4 → supplements; avoid: < 2*0.5=1 → none.
    expect(classifyCategoriesByEngagement(scores)).toEqual({
      highPerforming: ['supplements'],
      avoid: [],
    });
  });

  it('does not mutate the caller array', () => {
    const scores: CategoryEngagement[] = [
      { category: 'recovery', avgEngagement: 4 },
      { category: 'supplements', avgEngagement: 10 },
    ];
    const snapshot = scores.map((s) => s.category);
    classifyCategoriesByEngagement(scores);
    expect(scores.map((s) => s.category)).toEqual(snapshot);
  });

  it('pins the threshold multipliers', () => {
    expect(HIGH_PERFORMER_MEDIAN_MULTIPLIER).toBe(1.2);
    expect(AVOID_MEDIAN_MULTIPLIER).toBe(0.5);
  });
});
