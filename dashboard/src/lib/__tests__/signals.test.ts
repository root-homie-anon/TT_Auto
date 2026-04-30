import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getFreshnessState,
  formatLastAnalysisAge,
  getActiveInfluences,
  formatCategoryList,
} from '../signals';
import type { AnalystSignals } from '../state-reader';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

function makeSignals(overrides: Partial<AnalystSignals> = {}): AnalystSignals {
  return {
    updatedAt: new Date().toISOString(),
    highPerformingCategories: [],
    avoidCategories: [],
    winningFormats: [],
    winningHookPatterns: [],
    minCommissionRateThreshold: 0,
    contributingVideoCount: 5,
    notes: '',
    ...overrides,
  };
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

// ─── getFreshnessState ────────────────────────────────────────────────────────

describe('getFreshnessState', () => {
  it('returns empty for null signals', () => {
    expect(getFreshnessState(null)).toEqual({ status: 'empty' });
  });

  it('returns fresh for recent signals with enough videos', () => {
    const signals = makeSignals({ updatedAt: new Date().toISOString(), contributingVideoCount: 3 });
    expect(getFreshnessState(signals)).toEqual({ status: 'fresh' });
  });

  it('returns stale/age when signals are older than 14 days', () => {
    const signals = makeSignals({ updatedAt: daysAgoIso(15), contributingVideoCount: 10 });
    const result = getFreshnessState(signals);
    expect(result.status).toBe('stale');
    if (result.status === 'stale') {
      expect(result.reason).toBe('age');
      expect((result as { daysAgo: number }).daysAgo).toBeGreaterThanOrEqual(15);
    }
  });

  it('returns stale/insufficient when contributingVideoCount < 3, even if recent', () => {
    const signals = makeSignals({ updatedAt: new Date().toISOString(), contributingVideoCount: 2 });
    const result = getFreshnessState(signals);
    expect(result.status).toBe('stale');
    if (result.status === 'stale') {
      expect(result.reason).toBe('insufficient');
      expect((result as { count: number }).count).toBe(2);
    }
  });

  it('returns stale/insufficient for contributingVideoCount = 0', () => {
    const signals = makeSignals({ contributingVideoCount: 0 });
    const result = getFreshnessState(signals);
    expect(result.status).toBe('stale');
    if (result.status === 'stale') {
      expect(result.reason).toBe('insufficient');
    }
  });

  it('prioritises insufficient-data over age when both conditions fail', () => {
    const signals = makeSignals({ updatedAt: daysAgoIso(20), contributingVideoCount: 1 });
    const result = getFreshnessState(signals);
    // insufficient check runs first per spec
    expect(result.status).toBe('stale');
    if (result.status === 'stale') {
      expect(result.reason).toBe('insufficient');
    }
  });

  it('treats missing contributingVideoCount (undefined) as 0 — stale', () => {
    // Simulates old analyst-signals.json before C1 added the field
    const signals = makeSignals({ contributingVideoCount: undefined as unknown as number });
    const result = getFreshnessState(signals);
    expect(result.status).toBe('stale');
  });
});

// ─── formatLastAnalysisAge ────────────────────────────────────────────────────

describe('formatLastAnalysisAge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-29T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns "just now" for timestamps within the last minute', () => {
    const now = new Date('2026-04-29T11:59:30Z').toISOString();
    expect(formatLastAnalysisAge(now)).toBe('just now');
  });

  it('returns minutes for sub-hour timestamps', () => {
    const thirtyMinsAgo = new Date('2026-04-29T11:30:00Z').toISOString();
    expect(formatLastAnalysisAge(thirtyMinsAgo)).toBe('30m ago');
  });

  it('returns hours for sub-day timestamps', () => {
    const twoHoursAgo = new Date('2026-04-29T10:00:00Z').toISOString();
    expect(formatLastAnalysisAge(twoHoursAgo)).toBe('2h ago');
  });

  it('returns plain days for timestamps within 14 days', () => {
    const threeDaysAgo = new Date('2026-04-26T12:00:00Z').toISOString();
    expect(formatLastAnalysisAge(threeDaysAgo)).toBe('3 days ago');
  });

  it('returns singular "1 day ago" for one day', () => {
    const oneDayAgo = new Date('2026-04-28T12:00:00Z').toISOString();
    expect(formatLastAnalysisAge(oneDayAgo)).toBe('1 day ago');
  });

  it('prefixes "stale · " for timestamps older than 14 days', () => {
    const seventeenDaysAgo = new Date('2026-04-12T12:00:00Z').toISOString();
    expect(formatLastAnalysisAge(seventeenDaysAgo)).toBe('stale · 17 days ago');
  });
});

// ─── getActiveInfluences ──────────────────────────────────────────────────────

describe('getActiveInfluences', () => {
  it('returns empty array when all rules are at defaults (no active adjustments)', () => {
    const signals = makeSignals({
      minCommissionRateThreshold: 0,
      avoidCategories: [],
      highPerformingCategories: [],
    });
    expect(getActiveInfluences(signals)).toEqual([]);
  });

  it('includes commission-floor rule when threshold > 0', () => {
    const signals = makeSignals({ minCommissionRateThreshold: 0.15 });
    const influences = getActiveInfluences(signals);
    const rule = influences.find((i) => i.rule === 'commission-floor');
    expect(rule).toBeDefined();
    expect(rule?.effect).toBe('gate');
    expect(rule?.detail).toContain('15%');
    expect(rule?.color).toBe('amber');
  });

  it('does NOT include commission-floor rule when threshold is 0', () => {
    const signals = makeSignals({ minCommissionRateThreshold: 0 });
    const influences = getActiveInfluences(signals);
    expect(influences.find((i) => i.rule === 'commission-floor')).toBeUndefined();
  });

  it('includes avoid-categories rule when avoidCategories has entries', () => {
    const signals = makeSignals({ avoidCategories: ['supplements'] });
    const influences = getActiveInfluences(signals);
    const rule = influences.find((i) => i.rule === 'avoid-categories');
    expect(rule).toBeDefined();
    expect(rule?.effect).toBe('cap · 50');
    expect(rule?.detail).toContain('supplements');
    expect(rule?.color).toBe('rose');
  });

  it('includes high-perf-boost rule when highPerformingCategories has entries', () => {
    const signals = makeSignals({ highPerformingCategories: ['recovery', 'fitness-tools'] });
    const influences = getActiveInfluences(signals);
    const rule = influences.find((i) => i.rule === 'high-perf-boost');
    expect(rule).toBeDefined();
    expect(rule?.effect).toBe('+10');
    expect(rule?.detail).toContain('recovery');
    expect(rule?.color).toBe('emerald');
  });

  it('returns all three rules when all are configured', () => {
    const signals = makeSignals({
      minCommissionRateThreshold: 0.10,
      avoidCategories: ['supplements'],
      highPerformingCategories: ['recovery'],
    });
    const influences = getActiveInfluences(signals);
    expect(influences).toHaveLength(3);
    const rules = influences.map((i) => i.rule);
    expect(rules).toContain('commission-floor');
    expect(rules).toContain('avoid-categories');
    expect(rules).toContain('high-perf-boost');
  });

  it('returns ordered: commission-floor → avoid → high-perf', () => {
    const signals = makeSignals({
      minCommissionRateThreshold: 0.10,
      avoidCategories: ['supplements'],
      highPerformingCategories: ['recovery'],
    });
    const influences = getActiveInfluences(signals);
    expect(influences[0]?.rule).toBe('commission-floor');
    expect(influences[1]?.rule).toBe('avoid-categories');
    expect(influences[2]?.rule).toBe('high-perf-boost');
  });

  it('handles missing/undefined array fields defensively (old file format)', () => {
    const signals = makeSignals({
      avoidCategories: undefined as unknown as string[],
      highPerformingCategories: undefined as unknown as string[],
    });
    expect(() => getActiveInfluences(signals)).not.toThrow();
    expect(getActiveInfluences(signals)).toEqual([]);
  });
});

// ─── formatCategoryList ───────────────────────────────────────────────────────

describe('formatCategoryList', () => {
  it('returns empty string for empty array', () => {
    expect(formatCategoryList([])).toBe('');
  });

  it('formats a single category', () => {
    expect(formatCategoryList(['recovery'])).toBe('recovery (1)');
  });

  it('formats two categories joined with comma', () => {
    expect(formatCategoryList(['recovery', 'fitness-tools'])).toBe(
      'recovery, fitness-tools (2)',
    );
  });

  it('caps visible categories at 3 and shows overflow count', () => {
    expect(formatCategoryList(['a', 'b', 'c', 'd'])).toBe('a, b, c + 1 more (4)');
  });

  it('shows exactly 3 without overflow indicator when count = 3', () => {
    expect(formatCategoryList(['a', 'b', 'c'])).toBe('a, b, c (3)');
  });
});
