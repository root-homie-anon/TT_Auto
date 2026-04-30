/**
 * C3 — Signal freshness guard logging tests.
 *
 * Verifies that logSignalStatus():
 *   (a) fires the exact spec console log once when signals are > 14 days old
 *   (b) fires the exact spec console log once when contributingVideoCount < 3
 *   (c) fires the exact spec console log once when signals are null
 *   (d) does NOT fire the neutral-weights log when signals are fresh
 *
 * The log line is tested byte-for-byte per the C3 spec:
 *   "[researcher] using neutral signal weights — stale or insufficient data"
 *
 * References:
 *   - C0 design doc: docs/architecture/signal-weights.md §5
 *   - C1 commit: dd492e7
 *   - C3 task: state/backlog.md Phase C
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AnalystSignals } from '../../shared/types.js';

// --- Module mocks (must be hoisted before any imports of the module under test) ---

vi.mock('../../shared/state.js', () => ({
  readProductQueue: vi.fn(() => []),
  writeProductQueue: vi.fn(),
  readPosted: vi.fn(() => []),
  readResearchLog: vi.fn(() => []),
  writeResearchLog: vi.fn(),
  readAnalystSignals: vi.fn(() => null),
  appendError: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  loadConfig: () => ({
    scoring: {
      minScoreToQueue: 65,
      weights: {
        salesVelocity: 0.35,
        shopPerformance: 0.30,
        videoEngagement: 0.20,
        assetAvailability: 0.15,
      },
    },
    channel: {
      pilotProgramActive: true,
      maxVideosPerWeek: 5,
    },
    pipeline: {
      productsPerRun: 5,
    },
  }),
}));

// uuid is used inside runResearcher — mock to avoid native module issues
vi.mock('uuid', () => ({ v4: () => 'test-uuid' }));

// ScrapeCreatorsClient not needed for these unit tests — mock the whole module
vi.mock('../../shared/scrape-creators-client.js', () => ({
  ScrapeCreatorsClient: vi.fn().mockImplementation(() => ({
    searchProducts: vi.fn(async () => ({ success: false, products: [] })),
    getProductDetails: vi.fn(async () => ({ success: false })),
  })),
  getSoldCount: vi.fn(() => 0),
  getRating: vi.fn(() => 0),
  getReviewCount: vi.fn(() => 0),
  getImageUrl: vi.fn(() => ''),
}));

vi.mock('../search-keywords.js', () => ({
  HEALTH_SEARCH_KEYWORDS: { 'general-health': ['health supplement'] },
  getCategoryForKeyword: vi.fn(() => 'general-health'),
}));

import { logSignalStatus } from '../index.js';

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

const SPEC_LOG_LINE = '[researcher] using neutral signal weights — stale or insufficient data';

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

// -----------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------

describe('logSignalStatus — C3 freshness guard', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleSpy.mockRestore();
  });

  // (a) Stale by age — updatedAt > 14 days old
  it('(a) emits spec log line exactly once when signals are older than 14 days', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    const signals = makeSignals({ updatedAt: fifteenDaysAgo, contributingVideoCount: 10 });

    logSignalStatus(signals);

    const calls = consoleSpy.mock.calls.filter((args: unknown[]) => args[0] === SPEC_LOG_LINE);
    expect(calls).toHaveLength(1);
  });

  // (b) Stale by insufficient sample — contributingVideoCount < 3
  it('(b) emits spec log line exactly once when contributingVideoCount < 3', () => {
    const signals = makeSignals({ updatedAt: new Date().toISOString(), contributingVideoCount: 2 });

    logSignalStatus(signals);

    const calls = consoleSpy.mock.calls.filter((args: unknown[]) => args[0] === SPEC_LOG_LINE);
    expect(calls).toHaveLength(1);
  });

  // (c) Null signals — no analyst-signals.json found
  it('(c) emits spec log line exactly once when signals are null', () => {
    logSignalStatus(null);

    const calls = consoleSpy.mock.calls.filter((args: unknown[]) => args[0] === SPEC_LOG_LINE);
    expect(calls).toHaveLength(1);
  });

  // (d) Fresh signals — must NOT emit the neutral-weights log
  it('(d) does NOT emit the neutral-weights log when signals are fresh', () => {
    const signals = makeSignals({
      updatedAt: new Date().toISOString(),
      contributingVideoCount: 5,
    });

    logSignalStatus(signals);

    const calls = consoleSpy.mock.calls.filter((args: unknown[]) => args[0] === SPEC_LOG_LINE);
    expect(calls).toHaveLength(0);
  });

  // Confirm once-per-call semantics — calling twice for the same stale signals emits twice
  // (not once globally). The caller in runResearcher() is responsible for calling once per run.
  it('emits exactly once per call (not memoised globally)', () => {
    const signals = makeSignals({ contributingVideoCount: 0 });

    logSignalStatus(signals);
    logSignalStatus(signals);

    const calls = consoleSpy.mock.calls.filter((args: unknown[]) => args[0] === SPEC_LOG_LINE);
    expect(calls).toHaveLength(2);
  });

  // Byte-for-byte match of the spec line — catches any whitespace/dash drift
  it('log line matches C3 spec exactly (byte-for-byte)', () => {
    logSignalStatus(null);

    const allMessages = consoleSpy.mock.calls.map((args: unknown[]) => args[0] as string);
    expect(allMessages).toContain('[researcher] using neutral signal weights — stale or insufficient data');
  });

  // undefined signals also stale-path
  it('emits spec log line when signals are undefined', () => {
    logSignalStatus(undefined);

    const calls = consoleSpy.mock.calls.filter((args: unknown[]) => args[0] === SPEC_LOG_LINE);
    expect(calls).toHaveLength(1);
  });
});
