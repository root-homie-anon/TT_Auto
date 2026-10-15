import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { QueuedProduct } from '../../src/shared/types.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/run-pipeline.ts` — the pipeline's own entry
// point, and the largest untested unit left in the repo now that `run-retry.ts`
// has one. Like that file, it was untestable rather than untested: the module
// called `main()` at import time, so importing it to reach `main` would
// validate the environment, take the pipeline lock, and start doing real
// research. The entry point is now guarded and `main` exported, the same change
// and the same guard as `run-retry.ts`.
//
// What is under test is the part of the pipeline that is NOT any one stage: the
// order the stages run in, what happens to the lock and to `last-run.json` when
// a stage throws or the run stops early, and whether the failures step 7 reports
// reach the summary. Those are the properties that only exist in this file — no
// stage module can be asked about them.
//
// Boundary mocks only: config, state, lock, and the seven stage modules.
// `retry-policy.ts`, `retry-runner.ts`, `packaging-sweep.ts` and
// `run-summary.ts` stay REAL, so the sweep's decision table and the summary's
// arithmetic are exercised against the genuine implementations rather than
// against a restatement of them.
//
// The retry-sweep fixtures deliberately contain no `video_failed` product.
// `hasFfmpegHalt` probes for a real ffmpeg binary, so an assertion that depended
// on it would pass or fail with the machine — the definition of a flaky test.
// The halt branch belongs to `retry-runner`'s own suite, which can fake the probe.
// ---------------------------------------------------------------------------

const {
  mockRunResearcher,
  mockCollectAllAssets,
  mockWriteAllScripts,
  mockProduceAllVideos,
  mockBuildPostingPackage,
  mockGetDailyBriefing,
  mockIsAtPostingLimit,
  mockAnalyzePerformance,
  mockGenerateSignals,
  mockPostApprovedVideos,
  mockReadProductQueue,
  mockReadErrors,
  mockWriteLastRun,
  mockTrimErrors,
  mockGetRetryableProducts,
  mockUpdateProduct,
  mockAppendError,
  mockAcquireLock,
  mockReleaseLock,
} = vi.hoisted(() => ({
  mockRunResearcher: vi.fn(),
  mockCollectAllAssets: vi.fn(),
  mockWriteAllScripts: vi.fn(),
  mockProduceAllVideos: vi.fn(),
  mockBuildPostingPackage: vi.fn(),
  mockGetDailyBriefing: vi.fn(() => 'briefing'),
  mockIsAtPostingLimit: vi.fn(() => false),
  mockAnalyzePerformance: vi.fn(),
  mockGenerateSignals: vi.fn(),
  mockPostApprovedVideos: vi.fn(),
  mockReadProductQueue: vi.fn<() => QueuedProduct[]>(),
  mockReadErrors: vi.fn(() => []),
  mockWriteLastRun: vi.fn(),
  mockTrimErrors: vi.fn(),
  mockGetRetryableProducts: vi.fn<() => QueuedProduct[]>(),
  mockUpdateProduct: vi.fn(),
  mockAppendError: vi.fn(),
  mockAcquireLock: vi.fn(() => true),
  mockReleaseLock: vi.fn(),
}));

vi.mock('dotenv/config', () => ({}));

vi.mock('../../src/researcher/index.js', () => ({ runResearcher: mockRunResearcher }));
vi.mock('../../src/asset-collector/index.js', () => ({ collectAllAssets: mockCollectAllAssets }));
vi.mock('../../src/scriptwriter/index.js', () => ({ writeAllScripts: mockWriteAllScripts }));
vi.mock('../../src/video-producer/index.js', () => ({ produceAllVideos: mockProduceAllVideos }));
vi.mock('../../src/content-manager/index.js', () => ({
  buildPostingPackage: mockBuildPostingPackage,
  getDailyBriefing: mockGetDailyBriefing,
  isAtPostingLimit: mockIsAtPostingLimit,
}));
vi.mock('../../src/analyst/index.js', () => ({
  analyzePerformance: mockAnalyzePerformance,
  generateSignals: mockGenerateSignals,
}));
vi.mock('../../src/poster/index.js', () => ({ postApprovedVideos: mockPostApprovedVideos }));
vi.mock('../../src/poster/platform-poster.js', () => ({ createPlatformPoster: () => ({}) }));

vi.mock('../../src/shared/config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-pipeline-test',
  loadConfig: () => ({ retry: {} }),
  validateEnvironment: () => undefined,
}));

vi.mock('../../src/shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  readErrors: mockReadErrors,
  writeLastRun: mockWriteLastRun,
  trimErrors: mockTrimErrors,
  getRetryableProducts: mockGetRetryableProducts,
  updateProduct: mockUpdateProduct,
  appendError: mockAppendError,
}));

vi.mock('../../src/shared/lock.js', () => ({
  acquireLock: mockAcquireLock,
  releaseLock: mockReleaseLock,
  getLockInfo: vi.fn(() => null),
}));

const { main } = await import('../run-pipeline.js');

/*
 * Captured at module scope, before any `beforeEach` clears call history: the
 * number of times importing the module tried to take the pipeline lock. This is
 * the property that makes the file testable at all, so it is asserted rather
 * than assumed — `main()` used to run unconditionally at import.
 */
const lockAttemptsDuringImport = mockAcquireLock.mock.calls.length;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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
    status: 'assets_failed',
    soldCount: 100,
    price: '$20',
    ...overrides,
  } as unknown as QueuedProduct;
}

const NO_POSTER_ACTIVITY = { postedCount: 0, skippedCount: 0, failures: [], unrecorded: [] };

/** The last `writeLastRun` payload — the terminal record the `finally` writes. */
const lastRunRecord = (): Record<string, unknown> =>
  mockWriteLastRun.mock.calls.at(-1)?.[0] as Record<string, unknown>;

/** Every stage name passed to `writeLastRun`, in call order. */
const heartbeatStages = (): unknown[] =>
  mockWriteLastRun.mock.calls.map((call) => (call[0] as { currentStage: unknown }).currentStage);

beforeEach(() => {
  vi.clearAllMocks();
  // `clearAllMocks` erases call history but keeps implementations, so every
  // default a test depends on is restated here rather than assumed to survive.
  mockAcquireLock.mockReturnValue(true);
  mockRunResearcher.mockResolvedValue([makeProduct({ status: 'queued' })]);
  mockCollectAllAssets.mockResolvedValue(undefined);
  mockWriteAllScripts.mockResolvedValue(undefined);
  mockProduceAllVideos.mockResolvedValue(1);
  mockReadProductQueue.mockReturnValue([]);
  mockReadErrors.mockReturnValue([]);
  mockGetRetryableProducts.mockReturnValue([]);
  mockGetDailyBriefing.mockReturnValue('briefing');
  mockIsAtPostingLimit.mockReturnValue(false);
  mockPostApprovedVideos.mockResolvedValue(NO_POSTER_ACTIVITY);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('run-pipeline module import', () => {
  it('does not take the pipeline lock merely because it was imported', () => {
    // The whole reason this file can exist. Before the entry-point guard,
    // importing the module ran the pipeline.
    expect(lockAttemptsDuringImport).toBe(0);
  });
});

describe('run-pipeline main() — the lock', () => {
  it('runs no stage when the pipeline is already locked', async () => {
    mockAcquireLock.mockReturnValue(false);
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => {
        // The real `process.exit` never returns. A spy that does would let
        // execution fall through into the run the lock exists to prevent, and
        // the test would pass while asserting the opposite of the truth.
        throw new Error('process.exit');
      }) as never);

    await expect(main()).rejects.toThrow('process.exit');

    expect(mockRunResearcher).not.toHaveBeenCalled();
    exit.mockRestore();
  });

  it('exits non-zero when the pipeline is already locked', async () => {
    mockAcquireLock.mockReturnValue(false);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);

    await expect(main()).rejects.toThrow('process.exit');

    expect(exit).toHaveBeenCalledWith(1);
    exit.mockRestore();
  });

  it('does not release a lock it never acquired', async () => {
    // The `releaseLock` call lives in the `finally` of a `try` that is entered
    // only after the lock is taken, so a refused run must not touch it.
    mockAcquireLock.mockReturnValue(false);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);

    await expect(main()).rejects.toThrow('process.exit');

    expect(mockReleaseLock).not.toHaveBeenCalled();
    exit.mockRestore();
  });

  it('releases the lock when a stage throws', async () => {
    mockRunResearcher.mockRejectedValue(new Error('researcher exploded'));

    await main();

    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });

  it('releases the lock when the run stops early for want of products', async () => {
    // The early `return` sits inside the `try`, so the `finally` still runs.
    // That is easy to break by moving the guard above the `try`.
    mockRunResearcher.mockResolvedValue([]);

    await main();

    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });
});

describe('run-pipeline main() — stage sequencing', () => {
  it('trims the error log before doing any work', async () => {
    await main();

    expect(mockTrimErrors).toHaveBeenCalledTimes(1);
  });

  it('runs the stages in pipeline order', async () => {
    await main();

    expect(heartbeatStages()).toEqual([
      'research',
      'assets',
      'script',
      'video',
      'package',
      'analyst',
      'done',
    ]);
  });

  it('collects no assets when research found nothing', async () => {
    mockRunResearcher.mockResolvedValue([]);

    await main();

    expect(mockCollectAllAssets).not.toHaveBeenCalled();
  });

  it('records only the research heartbeat when the run stops for want of products', async () => {
    // The stop is a `return`, so the terminal record the `finally` writes is the
    // only other entry — no later stage may claim to have started.
    mockRunResearcher.mockResolvedValue([]);

    await main();

    expect(heartbeatStages()).toEqual(['research', 'done']);
  });

  it('reports the products research actually found', async () => {
    mockRunResearcher.mockResolvedValue([makeProduct(), makeProduct({ id: 'p-2' })]);

    await main();

    expect(lastRunRecord()['productsFound']).toBe(2);
  });

  it('reports the video count the producer returned', async () => {
    mockProduceAllVideos.mockResolvedValue(7);

    await main();

    expect(lastRunRecord()['videosProduced']).toBe(7);
  });
});

describe('run-pipeline main() — the retry sweep', () => {
  it('resets an eligible product to the state its stage policy retries into', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct({ status: 'assets_failed' })]);

    await main();

    expect(mockUpdateProduct).toHaveBeenCalledWith(
      'p-1',
      expect.objectContaining({ status: 'queued' }),
    );
  });

  it('counts the reset as the product’s next attempt', async () => {
    mockGetRetryableProducts.mockReturnValue([
      makeProduct({ status: 'assets_failed', retryCount: 2 } as Partial<QueuedProduct>),
    ]);

    await main();

    expect(mockUpdateProduct).toHaveBeenCalledWith(
      'p-1',
      expect.objectContaining({ retryCount: 3 }),
    );
  });

  it('treats a product that has never been retried as being on its first attempt', async () => {
    // `retryCount` is optional, and `(undefined ?? 0) + 1` is the only thing
    // standing between that and an attempt numbered NaN.
    mockGetRetryableProducts.mockReturnValue([makeProduct({ status: 'assets_failed' })]);

    await main();

    expect(mockUpdateProduct).toHaveBeenCalledWith(
      'p-1',
      expect.objectContaining({ retryCount: 1 }),
    );
  });

  it('logs the reset so the run leaves a trail of what it retried', async () => {
    mockGetRetryableProducts.mockReturnValue([makeProduct({ status: 'assets_failed' })]);

    await main();

    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'retry-sweep', productId: 'p-1' }),
    );
  });

  it('resets nothing when no product is eligible', async () => {
    mockGetRetryableProducts.mockReturnValue([]);

    await main();

    expect(mockUpdateProduct).not.toHaveBeenCalled();
  });
});

describe('run-pipeline main() — what reaches the run record', () => {
  it('records the message of a stage that threw', async () => {
    mockRunResearcher.mockRejectedValue(new Error('researcher exploded'));

    await main();

    expect(lastRunRecord()['errors']).toContain('researcher exploded');
  });

  it('marks the run failed when a stage threw', async () => {
    mockRunResearcher.mockRejectedValue(new Error('researcher exploded'));

    await main();

    expect(lastRunRecord()['currentStage']).toBe('failed');
  });

  it('marks the run done when every stage succeeded', async () => {
    await main();

    expect(lastRunRecord()['currentStage']).toBe('done');
  });

  it('records a poster failure even though the poster itself did not throw', async () => {
    // Step 7 reports its failures in a result object rather than by throwing, so
    // nothing in the `catch` can see them. This is the one path by which a
    // failed run still looks clean unless the call site folds them in.
    mockPostApprovedVideos.mockResolvedValue({
      postedCount: 0,
      skippedCount: 0,
      failures: [{ videoId: 'v-9', error: 'upload rejected' }],
      unrecorded: [],
    });

    await main();

    expect(lastRunRecord()['errors']).toContain('poster: v-9 — upload rejected');
  });

  it('records a live-but-unrecorded post as a run error naming the url', async () => {
    // A post the platform accepted but that posted.json never recorded is not a
    // poster failure, so it travels in its own list — and it is the one outcome
    // an operator must not miss, because re-approving the video posts it twice.
    mockPostApprovedVideos.mockResolvedValue({
      postedCount: 1,
      skippedCount: 0,
      failures: [],
      unrecorded: [
        {
          videoId: 'v-9',
          productSlug: 'mag',
          tiktokVideoUrl: 'https://tiktok.com/v/live-9',
          error: 'ENOSPC',
        },
      ],
    });

    await main();

    expect(lastRunRecord()['errors']).toContain(
      'poster: v-9 is LIVE at https://tiktok.com/v/live-9 but was not recorded — ' +
        'reconcile before re-approving (ENOSPC)',
    );
  });

  it('marks the run failed on a live-but-unrecorded post alone', async () => {
    mockPostApprovedVideos.mockResolvedValue({
      postedCount: 1,
      skippedCount: 0,
      failures: [],
      unrecorded: [
        {
          videoId: 'v-9',
          productSlug: 'mag',
          tiktokVideoUrl: 'https://tiktok.com/v/live-9',
          error: 'ENOSPC',
        },
      ],
    });

    await main();

    expect(lastRunRecord()['currentStage']).toBe('failed');
  });

  it('marks the run failed on a poster failure alone', async () => {
    // The consequence of the test above, and the reason it matters: a run whose
    // only failure was reported rather than thrown must not be recorded as done.
    mockPostApprovedVideos.mockResolvedValue({
      postedCount: 0,
      skippedCount: 0,
      failures: [{ videoId: 'v-9', error: 'upload rejected' }],
      unrecorded: [],
    });

    await main();

    expect(lastRunRecord()['currentStage']).toBe('failed');
  });
});
