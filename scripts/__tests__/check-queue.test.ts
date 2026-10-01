import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { QueuedProduct } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/check-queue.ts`. It is the one pure read
// among the ten operator entry points — no lock, no writes — so unlike the
// others it was not dangerous to import, merely unreachable: `main()` ran at
// import time, so there was no symbol to call.
//
// What is worth pinning is the triage, because two of the groupings are
// decisions rather than formatting:
//
//   - `failed` is the three retryable stage failures and deliberately EXCLUDES
//     `dead_letter`, which gets its own section. Folding dead letters in would
//     print "Run: npm run retry" for products the retry policy will never pick
//     up, which is advice that silently does nothing.
//   - the status tally covers every status; the sections below it cover five.
//     A product can therefore be counted and not listed, and that is correct.
//
// Boundary mocks only: state and the content manager's briefing.
// ---------------------------------------------------------------------------

const {
  mockReadProductQueue,
  mockReadVideoQueue,
  mockReadLastRun,
  mockGetDailyBriefing,
} = vi.hoisted(() => ({
  mockReadProductQueue: vi.fn(),
  mockReadVideoQueue: vi.fn(),
  mockReadLastRun: vi.fn(),
  mockGetDailyBriefing: vi.fn(() => 'BRIEFING BODY'),
}));

vi.mock('../../src/shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  readVideoQueue: mockReadVideoQueue,
  readLastRun: mockReadLastRun,
}));
vi.mock('../../src/content-manager/index.js', () => ({
  getDailyBriefing: mockGetDailyBriefing,
}));

import { main } from '../check-queue.js';

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'p-1',
    productName: 'Magnesium Glycinate 500mg',
    productUrl: 'https://example.test/p-1',
    tiktokShopId: 'shop-1',
    category: 'supplements',
    commissionRate: 0.2,
    shopPerformanceScore: 97,
    score: 80,
    scoreBreakdown: {},
    researchedAt: '2026-09-01T00:00:00.000Z',
    status: 'queued',
    soldCount: 100,
    price: '$20',
    rating: 4.8,
    reviewCount: 50,
    sellerName: 'Seller',
    imageUrl: 'https://example.test/i.jpg',
    ...overrides,
  } as QueuedProduct;
}

let logSpy: ReturnType<typeof vi.spyOn>;

/** Everything the script printed, as one searchable string. */
function output(): string {
  return logSpy.mock.calls.map((c: unknown[]) => c.map(String).join(' ')).join('\n');
}

beforeEach(() => {
  vi.clearAllMocks();
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  mockReadProductQueue.mockReturnValue([]);
  mockReadVideoQueue.mockReturnValue([]);
  mockReadLastRun.mockReturnValue(null);
  mockGetDailyBriefing.mockReturnValue('BRIEFING BODY');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('check-queue writes nothing', () => {
  // The reason this file can be imported at all. If a write ever appears here,
  // `npm run queue` stops being safe to run while the pipeline is working.
  it('reads the queues and takes no lock', async () => {
    const lock = await import('../../src/shared/lock.js');
    const acquire = vi.spyOn(lock, 'acquireLock');
    main();
    expect(acquire).not.toHaveBeenCalled();
  });
});

describe('check-queue status tally', () => {
  it('counts every product by status', () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ id: 'a', status: 'queued' }),
      makeProduct({ id: 'b', status: 'queued' }),
      makeProduct({ id: 'c', status: 'video_ready' }),
    ]);
    main();
    expect(output()).toContain('queued: 2');
  });

  it('reports the queue total', () => {
    mockReadProductQueue.mockReturnValue([makeProduct(), makeProduct({ id: 'b' })]);
    main();
    expect(output()).toContain('Product queue: 2 total');
  });

  // `video_ready` has no section of its own. It must still be counted, or the
  // tally and the sections would have to agree and the tally would be a lie.
  it('counts a status that no section lists', () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'video_ready' })]);
    main();
    expect(output()).toContain('video_ready: 1');
  });
});

describe('check-queue failure triage', () => {
  it('groups the three retryable stage failures together', () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ id: 'a', status: 'assets_failed' }),
      makeProduct({ id: 'b', status: 'script_failed' }),
      makeProduct({ id: 'c', status: 'video_failed' }),
    ]);
    main();
    expect(output()).toContain('Failed (3)');
  });

  // The distinction that matters: a dead letter is not retryable, so counting
  // it under Failed would attach the "npm run retry" advice to it.
  it('excludes dead letters from the failed count', () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ id: 'a', status: 'assets_failed' }),
      makeProduct({ id: 'b', status: 'dead_letter' }),
    ]);
    main();
    expect(output()).toContain('Failed (1)');
  });

  it('gives dead letters their own count', () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ id: 'a', status: 'assets_failed' }),
      makeProduct({ id: 'b', status: 'dead_letter' }),
    ]);
    main();
    expect(output()).toContain('Dead-lettered (1)');
  });

  it('suggests the retry command when something is retryable', () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'script_failed' })]);
    main();
    expect(output()).toContain('npm run retry');
  });

  // The advice has to be absent when it would do nothing — a dead letter is
  // exactly the case where running retry changes nothing at all.
  it('does not suggest the retry command when only dead letters remain', () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'dead_letter' })]);
    main();
    expect(output()).not.toContain('npm run retry');
  });

  it('reports a retry count that has been incremented', () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ status: 'assets_failed', retryCount: 2 }),
    ]);
    main();
    expect(output()).toContain('2 retries');
  });

  it('omits the retry count for a first failure', () => {
    mockReadProductQueue.mockReturnValue([
      makeProduct({ status: 'assets_failed', retryCount: 0 }),
    ]);
    main();
    expect(output()).not.toContain('0 retries');
  });
});

describe('check-queue stage sections', () => {
  it('lists products awaiting assets', () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'queued' })]);
    main();
    expect(output()).toContain('Queued (awaiting assets)');
  });

  it('lists products awaiting a script or video', () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'assets_ready' })]);
    main();
    expect(output()).toContain('Assets ready (awaiting script/video)');
  });

  it('omits a section with nothing in it', () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'assets_ready' })]);
    main();
    expect(output()).not.toContain('Queued (awaiting assets)');
  });
});

describe('check-queue tail sections', () => {
  it('reports how many videos are ready to post', () => {
    mockReadVideoQueue.mockReturnValue([
      { productName: 'Magnesium', suggestedPostTime: '2026-10-01T12:00:00.000Z' },
    ]);
    main();
    expect(output()).toContain('Videos ready to post: 1');
  });

  it('reports the last run product count', () => {
    mockReadLastRun.mockReturnValue({
      timestamp: '2026-10-01T12:00:00.000Z',
      productsFound: 7,
      errors: [],
    });
    main();
    expect(output()).toContain('Products found: 7');
  });

  it('reports the last run error count only when there were errors', () => {
    mockReadLastRun.mockReturnValue({
      timestamp: '2026-10-01T12:00:00.000Z',
      productsFound: 0,
      errors: [],
    });
    main();
    expect(output()).not.toContain('Errors:');
  });

  it('reports the last run error count when there were errors', () => {
    mockReadLastRun.mockReturnValue({
      timestamp: '2026-10-01T12:00:00.000Z',
      productsFound: 0,
      errors: ['boom', 'bang'],
    });
    main();
    expect(output()).toContain('Errors: 2');
  });

  it('prints the daily briefing', () => {
    main();
    expect(output()).toContain('BRIEFING BODY');
  });
});
