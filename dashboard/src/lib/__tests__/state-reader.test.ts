/**
 * state-reader.ts coverage — the dashboard's read-only state aggregator. Last
 * uncovered dashboard lib module (TD5 matrix-widening).
 *
 * BOUNDARY-MOCK PATTERN:
 *   state-reader.ts is a thin fs shell: readJson() lenient-parses each state
 *   file, readLiveRunning() checks lockfile PID liveness, and getAllState()
 *   assembles the DashboardData. `fs` is mocked at the system boundary with an
 *   in-memory store keyed by basename (matching the dead-letter/approval
 *   harness), and `process.kill` is spied so the liveness probe is driven
 *   deterministically without a real process. Exercised through the exported
 *   getAllState() against real control flow — zero disk, zero production change.
 *   Assertions verify observable behaviour (returned data, applied fallbacks),
 *   not mock call counts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// In-memory fs store keyed by basename — hoisted so the mock factory and the
// tests share the same Map.
const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }));

vi.mock('fs', () => {
  const base = (p: unknown): string => String(p).split('/').pop() ?? '';
  return {
    existsSync: (p: unknown): boolean => store.has(base(p)),
    readFileSync: (p: unknown): string => {
      const v = store.get(base(p));
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return v;
    },
  };
});

import {
  getAllState,
  type QueuedProduct,
  type AnalystSignals,
  type LastRun,
  type PipelineError,
} from '../state-reader';

// ─── Fixtures ───────────────────────────────────────────────────────────────

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'p1',
    productName: 'Magnesium Glycinate',
    productUrl: 'https://shop.tiktok.com/p1',
    tiktokShopId: 'shop-1',
    category: 'supplements',
    commissionRate: 20,
    shopPerformanceScore: 96,
    score: 71,
    scoreBreakdown: {
      salesVelocity: 30,
      shopPerformance: 20,
      videoEngagement: 15,
      assetAvailability: 6,
    },
    researchedAt: '2026-07-01T00:00:00.000Z',
    status: 'queued',
    soldCount: 60000,
    price: '$24.99',
    rating: 4.8,
    reviewCount: 150,
    sellerName: 'HealthCo',
    imageUrl: 'https://img/1.jpg',
    ...overrides,
  };
}

function set(filename: string, value: unknown): void {
  store.set(filename, typeof value === 'string' ? value : JSON.stringify(value));
}

beforeEach(() => {
  store.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── readJson fallbacks (via getAllState) ────────────────────────────────────

describe('getAllState — empty state dir', () => {
  it('returns array fallbacks for every list-shaped file when nothing exists', () => {
    const data = getAllState();
    expect(data.productQueue).toEqual([]);
    expect(data.videoQueue).toEqual([]);
    expect(data.posted).toEqual([]);
    expect(data.researchLog).toEqual([]);
    expect(data.errors).toEqual([]);
  });

  it('returns null for the nullable analystSignals and lastRun when absent', () => {
    const data = getAllState();
    expect(data.analystSignals).toBeNull();
    expect(data.lastRun).toBeNull();
  });

  it('returns an empty config object when config.json is absent', () => {
    expect(getAllState().config).toEqual({});
  });

  it('reports liveRunning=false when no lockfile exists', () => {
    expect(getAllState().liveRunning).toBe(false);
  });
});

describe('getAllState — valid state files', () => {
  it('parses product-queue.json into the productQueue field', () => {
    set('product-queue.json', [makeProduct()]);
    const data = getAllState();
    expect(data.productQueue).toHaveLength(1);
    expect(data.productQueue[0]!.id).toBe('p1');
  });

  it('parses analyst-signals.json into a non-null analystSignals object', () => {
    const signals: AnalystSignals = {
      updatedAt: '2026-07-01T00:00:00.000Z',
      highPerformingCategories: ['supplements'],
      avoidCategories: [],
      winningFormats: ['voiceover'],
      winningHookPatterns: [],
      minCommissionRateThreshold: 15,
      contributingVideoCount: 4,
      notes: '',
    };
    set('analyst-signals.json', signals);
    expect(getAllState().analystSignals).toEqual(signals);
  });

  it('parses last-run.json into a non-null lastRun object', () => {
    const lastRun: LastRun = {
      timestamp: '2026-07-01T00:00:00.000Z',
      productsFound: 5,
      videosProduced: 3,
      errors: [],
    };
    set('last-run.json', lastRun);
    expect(getAllState().lastRun).toEqual(lastRun);
  });

  it('parses errors.json into the errors field', () => {
    const errors: PipelineError[] = [
      { timestamp: '2026-07-01T00:00:00.000Z', agent: 'researcher', message: 'boom' },
    ];
    set('errors.json', errors);
    expect(getAllState().errors).toEqual(errors);
  });
});

describe('getAllState — malformed JSON falls back leniently', () => {
  it('falls back to the array default when a list file holds invalid JSON', () => {
    set('product-queue.json', '{ not json');
    expect(getAllState().productQueue).toEqual([]);
  });

  it('falls back to null when analyst-signals.json holds invalid JSON', () => {
    set('analyst-signals.json', 'undefined');
    expect(getAllState().analystSignals).toBeNull();
  });

  it('falls back to an empty object when config.json holds invalid JSON', () => {
    set('config.json', '<<<broken>>>');
    expect(getAllState().config).toEqual({});
  });

  it('parses config.json into the config field when valid', () => {
    set('config.json', { channel: { pilot_program_active: true } });
    expect(getAllState().config).toEqual({ channel: { pilot_program_active: true } });
  });
});

// ─── readLiveRunning — lockfile PID liveness ─────────────────────────────────

describe('getAllState — liveRunning lockfile probe', () => {
  it('returns false when the lockfile PID is not a number', () => {
    set('.lock', 'not-a-pid\n');
    const kill = vi.spyOn(process, 'kill');
    expect(getAllState().liveRunning).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it('returns true when the lockfile PID is a live process', () => {
    set('.lock', '4321\nextra metadata line');
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    expect(getAllState().liveRunning).toBe(true);
  });

  it('passes the parsed PID and signal 0 to the liveness probe', () => {
    set('.lock', '4321\n');
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    getAllState();
    expect(kill).toHaveBeenCalledWith(4321, 0);
  });

  it('returns false when the liveness probe throws (dead PID)', () => {
    set('.lock', '9999\n');
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    });
    expect(getAllState().liveRunning).toBe(false);
  });
});

/**
 * TD3 regression guard — the dashboard reads config.json per request.
 *
 * `getAllState()` re-reads config.json on every call and the pipeline route is
 * force-dynamic, so an edit is visible on the next refresh without restarting
 * the dev server. Hoisting the read to module scope would repeal that silently,
 * which is exactly what TD3 assumed had already happened.
 */
describe('getAllState — config hot-reload contract', () => {
  it('reflects a config.json edit on the next call', () => {
    set('config.json', { channel: { maxVideosPerWeek: 5 } });
    expect(getAllState().config).toEqual({ channel: { maxVideosPerWeek: 5 } });

    set('config.json', { channel: { maxVideosPerWeek: 9 } });
    expect(getAllState().config).toEqual({ channel: { maxVideosPerWeek: 9 } });
  });

  it('picks up a config.json that appears after the first call', () => {
    expect(getAllState().config).toEqual({});
    set('config.json', { features: { autoPost: true } });
    expect(getAllState().config).toEqual({ features: { autoPost: true } });
  });

  it('falls back to an empty config rather than serving the previous one when the file goes malformed', () => {
    set('config.json', { features: { autoPost: true } });
    expect(getAllState().config).toEqual({ features: { autoPost: true } });

    set('config.json', '{ not json');
    expect(getAllState().config).toEqual({});
  });
});
