import { describe, it, expect } from 'vitest';
import {
  countQueueStatuses,
  formatLoggedError,
  isFailureEntry,
  mergeRunErrors,
  terminalStage,
} from '../run-summary.js';
import type { PipelineError, ProductStatus, QueuedProduct } from '../types.js';

const START = new Date('2026-09-23T10:00:00.000Z').getTime();

function product(status: ProductStatus, id = 'p1'): QueuedProduct {
  return {
    id,
    productName: 'Test Product',
    productUrl: 'https://example.test/p',
    tiktokShopId: 'shop-1',
    category: 'supplements',
    commissionRate: 0.2,
    shopPerformanceScore: 50,
    score: 50,
    scoreBreakdown: {} as QueuedProduct['scoreBreakdown'],
    researchedAt: '2026-09-23T09:00:00.000Z',
    status,
    soldCount: 10,
    price: '$10',
    rating: 4.5,
    reviewCount: 10,
    sellerName: 'Seller',
  } as QueuedProduct;
}

function logged(overrides: Partial<PipelineError> = {}): PipelineError {
  return {
    timestamp: new Date(START + 1_000).toISOString(),
    agent: 'video-producer',
    message: 'ffmpeg exited 1',
    ...overrides,
  };
}

describe('countQueueStatuses', () => {
  it('counts a product parked at assets_ready as assets collected', () => {
    expect(countQueueStatuses([product('assets_ready')]).assetsReady).toBe(1);
  });

  it('still counts assets for a product that has moved on to video_ready', () => {
    expect(countQueueStatuses([product('video_ready')]).assetsReady).toBe(1);
  });

  it('does not count a product that failed before assets', () => {
    expect(countQueueStatuses([product('assets_failed')]).assetsReady).toBe(0);
  });

  it('counts assets failures', () => {
    expect(countQueueStatuses([product('assets_failed')]).assetsFailed).toBe(1);
  });

  it('does not count assets_ready as a script written', () => {
    expect(countQueueStatuses([product('assets_ready')]).scriptsReady).toBe(0);
  });

  it('counts a product at post_ready as a script written', () => {
    expect(countQueueStatuses([product('post_ready')]).scriptsReady).toBe(1);
  });

  it('counts script failures', () => {
    expect(countQueueStatuses([product('script_failed')]).scriptsFailed).toBe(1);
  });

  it('counts video failures', () => {
    expect(countQueueStatuses([product('video_failed')]).videosFailed).toBe(1);
  });

  it('reports zeros for an empty queue', () => {
    expect(countQueueStatuses([])).toEqual({
      assetsReady: 0,
      assetsFailed: 0,
      scriptsReady: 0,
      scriptsFailed: 0,
      videosFailed: 0,
    });
  });

  it('counts across a mixed queue without double-counting a product', () => {
    const counts = countQueueStatuses([
      product('assets_ready', 'a'),
      product('script_ready', 'b'),
      product('video_ready', 'c'),
      product('assets_failed', 'd'),
      product('script_failed', 'e'),
      product('video_failed', 'f'),
    ]);
    expect(counts).toEqual({
      assetsReady: 3,
      assetsFailed: 1,
      scriptsReady: 2,
      scriptsFailed: 1,
      videosFailed: 1,
    });
  });
});

describe('isFailureEntry', () => {
  it('treats an entry with no level as a failure — the agents that report real failures omit it', () => {
    expect(isFailureEntry(logged({ level: undefined }))).toBe(true);
  });

  it('treats an explicit error as a failure', () => {
    expect(isFailureEntry(logged({ level: 'error' }))).toBe(true);
  });

  it('treats a warn as a failure', () => {
    expect(isFailureEntry(logged({ level: 'warn' }))).toBe(true);
  });

  it('does not treat an info entry as a failure', () => {
    expect(isFailureEntry(logged({ level: 'info' }))).toBe(false);
  });
});

describe('formatLoggedError', () => {
  it('prefixes the agent that reported it', () => {
    expect(formatLoggedError(logged({ agent: 'poster', message: 'boom' }))).toBe('[poster] boom');
  });

  it('appends the product id when the entry names one', () => {
    expect(formatLoggedError(logged({ agent: 'poster', message: 'boom', productId: 'p9' }))).toBe(
      '[poster] boom (p9)',
    );
  });
});

describe('mergeRunErrors', () => {
  it('keeps what the pipeline caught itself', () => {
    expect(mergeRunErrors({ caught: ['thrown'], logged: [], startTime: START })).toEqual(['thrown']);
  });

  it('adds a failure an agent logged during the run', () => {
    const merged = mergeRunErrors({ caught: [], logged: [logged()], startTime: START });
    expect(merged).toEqual(['[video-producer] ffmpeg exited 1']);
  });

  it('drops entries logged before this run started', () => {
    const stale = logged({ timestamp: new Date(START - 1).toISOString() });
    expect(mergeRunErrors({ caught: [], logged: [stale], startTime: START })).toEqual([]);
  });

  it('keeps an entry logged at exactly the start instant', () => {
    const boundary = logged({ timestamp: new Date(START).toISOString() });
    expect(mergeRunErrors({ caught: [], logged: [boundary], startTime: START })).toHaveLength(1);
  });

  it('does not list a caught error a second time when its agent also logged it', () => {
    const merged = mergeRunErrors({
      caught: ['ffmpeg exited 1'],
      logged: [logged()],
      startTime: START,
    });
    expect(merged).toEqual(['ffmpeg exited 1']);
  });

  it('omits a successful retry-sweep reset — it is logged at info, not a failure', () => {
    const sweep = logged({
      agent: 'retry-sweep',
      level: 'info',
      message: 'Retry sweep: reset video_failed → script_ready',
    });
    expect(mergeRunErrors({ caught: [], logged: [sweep], startTime: START })).toEqual([]);
  });

  it('omits a reclaimed stale lock — also logged at info', () => {
    const reclaim = logged({
      agent: 'lock',
      level: 'info',
      message: 'Reclaimed stale lock from dead process pid=123',
    });
    expect(mergeRunErrors({ caught: [], logged: [reclaim], startTime: START })).toEqual([]);
  });

  it('still reports a real failure logged in the same run as an info entry', () => {
    const merged = mergeRunErrors({
      caught: [],
      logged: [
        logged({ agent: 'retry-sweep', level: 'info', message: 'Retry sweep: reset' }),
        logged({ agent: 'poster', level: 'error', message: 'upload rejected' }),
      ],
      startTime: START,
    });
    expect(merged).toEqual(['[poster] upload rejected']);
  });
});

describe('terminalStage', () => {
  it('records a clean run as done', () => {
    expect(terminalStage([])).toBe('done');
  });

  it('records a run with errors as failed', () => {
    expect(terminalStage(['[poster] upload rejected'])).toBe('failed');
  });

  it('records a run whose only log entry was a retry-sweep reset as done', () => {
    // The defect this module was extracted to fix: the sweep's own success
    // message marked the whole run failed in last-run.json.
    const errors = mergeRunErrors({
      caught: [],
      logged: [logged({ agent: 'retry-sweep', level: 'info', message: 'Retry sweep: reset' })],
      startTime: START,
    });
    expect(terminalStage(errors)).toBe('done');
  });
});
