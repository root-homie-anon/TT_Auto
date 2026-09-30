import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  QueuedProduct,
  AssetManifest,
  ProductScript,
  FailRecord,
  ProductStatus,
} from '../../src/shared/types.js';
import {
  MISSING_MANIFEST_FOR_SCRIPT,
  MISSING_MANIFEST_FOR_VIDEO,
  MISSING_SCRIPT_FOR_VIDEO,
  RETRYABLE_STATUSES,
  type FailedStatus,
} from '../../src/shared/retry-policy.js';

// ---------------------------------------------------------------------------
// The first test file for `scripts/run-retry.ts`, the largest untested unit in
// the repo (0% coverage, 64 branches / 148 statements). It was untestable
// rather than untested: the module called `main()` at import time, so reaching
// `retryProduct` meant acquiring the pipeline lock and retrying real products.
// The entry point is now guarded and `retryProduct` exported.
//
// What is under test is the *consumer* half of the two outcome contracts TD7
// and TD8 introduced. Both of those changes made a stage report its own
// structural reason; both were pinned on the producing side only. This call
// site is what turns that reason into a `FailRecord` and a next status, and
// nothing was checking that it reads the reason at all.
//
// Boundary mocks only: fs, config, state, lock, and the three stage modules.
// `retry-policy.ts` and `retry-runner.ts` stay REAL, so the dispatch and the
// dead-letter arithmetic are exercised against the genuine decision tables
// rather than against a restatement of them.
// ---------------------------------------------------------------------------

const {
  mockExistsSync,
  mockReadFileSync,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockAppendError,
  mockAcquireLock,
  mockCollectAssets,
  mockWriteScript,
  mockProduceVideo,
} = vi.hoisted(() => ({
  mockExistsSync: vi.fn(),
  mockReadFileSync: vi.fn(),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockAppendError: vi.fn(),
  mockAcquireLock: vi.fn(() => true),
  mockCollectAssets: vi.fn(),
  mockWriteScript: vi.fn(),
  mockProduceVideo: vi.fn(),
}));

vi.mock('dotenv/config', () => ({}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, existsSync: mockExistsSync, readFileSync: mockReadFileSync };
});

vi.mock('../../src/shared/config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-retry-test',
  loadConfig: () => ({ retry: {} }),
  validateEnvironment: () => undefined,
}));

vi.mock('../../src/shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  appendError: mockAppendError,
  getRetryableProducts: vi.fn(() => []),
}));

vi.mock('../../src/shared/lock.js', () => ({
  acquireLock: mockAcquireLock,
  releaseLock: vi.fn(),
  getLockInfo: vi.fn(() => null),
}));

vi.mock('../../src/asset-collector/index.js', () => ({ collectAssets: mockCollectAssets }));
vi.mock('../../src/scriptwriter/index.js', () => ({ writeScript: mockWriteScript }));
vi.mock('../../src/video-producer/index.js', () => ({ produceVideo: mockProduceVideo }));

const runRetry = await import('../run-retry.js');
const { retryProduct } = runRetry;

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

const MANIFEST = { productId: 'shop-1' } as unknown as AssetManifest;
const SCRIPT = { productId: 'shop-1' } as unknown as ProductScript;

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
    rating: 4.8,
    reviewCount: 50,
    sellerName: 'Seller',
    imageUrl: 'https://example.test/i.jpg',
    ...overrides,
  } as QueuedProduct;
}

/**
 * A mutable queue behind `readProductQueue`/`writeProductQueue`.
 *
 * `retryProduct` reads the queue twice — once to reset the status before the
 * stage runs and once after, to see what the stage recorded — so a fixed
 * `mockResolvedValue` would hide the interaction being tested. The stage mock
 * can mutate this between the two reads, which is exactly how a real stage
 * appends its own `FailRecord`.
 */
let queue: QueuedProduct[] = [];

function installQueue(...products: QueuedProduct[]): void {
  queue = products.map((p) => ({ ...p }));
  mockReadProductQueue.mockImplementation(() => queue.map((p) => ({ ...p })));
  mockWriteProductQueue.mockImplementation((next: QueuedProduct[]) => {
    queue = next.map((p) => ({ ...p }));
  });
}

/** The product as it stands on disk after the run. */
function persisted(id = 'p-1'): QueuedProduct {
  const found = queue.find((p) => p.id === id);
  if (!found) throw new Error(`${id} not in queue`);
  return found;
}

function history(id = 'p-1'): FailRecord[] {
  return persisted(id).failHistory ?? [];
}

/** Puts a manifest and/or script on the fake disk for `shop-1`. */
function onDisk(files: { manifest?: boolean; script?: boolean }): void {
  mockExistsSync.mockImplementation((path: unknown) => {
    const p = String(path);
    if (p.endsWith('meta.json')) return files.manifest === true;
    if (p.endsWith('script.json')) return files.script === true;
    return false;
  });
  mockReadFileSync.mockImplementation((path: unknown) => {
    const p = String(path);
    if (p.endsWith('meta.json')) return JSON.stringify(MANIFEST);
    if (p.endsWith('script.json')) return JSON.stringify(SCRIPT);
    throw new Error(`unexpected read: ${p}`);
  });
}

// `vi.clearAllMocks()` clears call history but NOT implementations, so an
// implementation installed in one test answers every later one that forgets to
// install its own. Reset, so a missing `installQueue` fails loudly instead of
// quietly inheriting the previous test's disk.
beforeEach(() => {
  vi.resetAllMocks();
  queue = [];
});

// ---------------------------------------------------------------------------
// The entry-point guard
// ---------------------------------------------------------------------------

describe('import safety', () => {
  it('does not start the sweep when the module is imported rather than run', () => {
    expect(lockAttemptsDuringImport).toBe(0);
  });

  it('still exports the retry entry point it guards', () => {
    expect(typeof retryProduct).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// Stage dispatch
// ---------------------------------------------------------------------------

describe('stage dispatch', () => {
  it('routes assets_failed to the asset collector', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockResolvedValue({ ok: true, manifest: MANIFEST });

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(mockCollectAssets).toHaveBeenCalledTimes(1);
  });

  it('routes script_failed to the scriptwriter with the manifest from disk', async () => {
    installQueue(makeProduct({ status: 'script_failed' }));
    onDisk({ manifest: true });
    mockWriteScript.mockResolvedValue({ ok: true, script: SCRIPT });

    await retryProduct(makeProduct({ status: 'script_failed' }), undefined);

    expect(mockWriteScript).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-1' }),
      MANIFEST,
    );
  });

  it('routes video_failed to the video producer with both inputs from disk', async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({ manifest: true, script: true });
    mockProduceVideo.mockResolvedValue({ ok: true, result: {} });

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(mockProduceVideo).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-1' }),
      SCRIPT,
      MANIFEST,
    );
  });

  it('does not run the script stage for a video retry', async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({ manifest: true, script: true });
    mockProduceVideo.mockResolvedValue({ ok: true, result: {} });

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(mockWriteScript).not.toHaveBeenCalled();
  });

  it('refuses a status no policy covers', async () => {
    installQueue(makeProduct({ status: 'queued' }));
    onDisk({});

    const ok = await retryProduct(makeProduct({ status: 'queued' }), undefined);

    expect(ok).toBe(false);
  });

  /*
   * The dispatch is an if/else-if chain with no final `else`, and what makes it
   * exhaustive is agreement with `resolveRetryInputs` — nothing structural. If
   * the two ever disagree, no stage runs, the attempt is still spent, and the
   * fallback 'Retry failed' is recorded, which matches no structural signature.
   * That would be silent, so the property is asserted directly: every retryable
   * status whose inputs are present must reach a stage.
   */
  it('reaches a stage for every retryable status once its inputs are on disk', async () => {
    const calls: Record<FailedStatus, () => number> = {
      assets_failed: () => mockCollectAssets.mock.calls.length,
      script_failed: () => mockWriteScript.mock.calls.length,
      video_failed: () => mockProduceVideo.mock.calls.length,
    };

    for (const status of RETRYABLE_STATUSES) {
      vi.resetAllMocks();
      installQueue(makeProduct({ status }));
      onDisk({ manifest: true, script: true });
      mockCollectAssets.mockResolvedValue({ ok: true, manifest: MANIFEST });
      mockWriteScript.mockResolvedValue({ ok: true, script: SCRIPT });
      mockProduceVideo.mockResolvedValue({ ok: true, result: {} });

      await retryProduct(makeProduct({ status }), undefined);

      expect(calls[status]()).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// Structural reasons travel from the stage to the FailRecord (TD7 + TD8)
// ---------------------------------------------------------------------------

describe('structural failure reasons', () => {
  it("records the asset collector's own reason rather than the generic fallback", async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'Insufficient images' });

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(history()[0]?.error).toBe('Insufficient images');
  });

  it('dead-letters a structural assets failure on the first attempt', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'Insufficient images' });

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(persisted().status).toBe('dead_letter');
  });

  it("records the scriptwriter's validation reason (TD8)", async () => {
    installQueue(makeProduct({ status: 'script_failed' }));
    onDisk({ manifest: true });
    mockWriteScript.mockResolvedValue({ ok: false, error: 'Asset validation failed' });

    await retryProduct(makeProduct({ status: 'script_failed' }), undefined);

    expect(history()[0]?.error).toBe('Asset validation failed');
  });

  it("records the video producer's validation reason (TD8)", async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({ manifest: true, script: true });
    mockProduceVideo.mockResolvedValue({ ok: false, error: 'Input validation failed' });

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(history()[0]?.error).toBe('Input validation failed');
  });

  it('dead-letters a structural video failure on the first attempt', async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({ manifest: true, script: true });
    mockProduceVideo.mockResolvedValue({ ok: false, error: 'Input validation failed' });

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(persisted().status).toBe('dead_letter');
  });

  it('keeps a non-structural failure retryable instead of dead-lettering it', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockResolvedValue({ ok: false, error: 'ScrapeCreators 503' });

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(persisted().status).toBe('assets_failed');
  });
});

// ---------------------------------------------------------------------------
// Missing on-disk inputs
// ---------------------------------------------------------------------------

describe('missing inputs', () => {
  it('records the structural missing-manifest signature for a script retry', async () => {
    installQueue(makeProduct({ status: 'script_failed' }));
    onDisk({});

    await retryProduct(makeProduct({ status: 'script_failed' }), undefined);

    expect(history()[0]?.error).toBe(MISSING_MANIFEST_FOR_SCRIPT);
  });

  it('runs no stage when the manifest a script retry needs is gone', async () => {
    installQueue(makeProduct({ status: 'script_failed' }));
    onDisk({});

    await retryProduct(makeProduct({ status: 'script_failed' }), undefined);

    expect(mockWriteScript).not.toHaveBeenCalled();
  });

  it('reports the manifest first when a video retry is missing both inputs', async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({});

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(history()[0]?.error).toBe(MISSING_MANIFEST_FOR_VIDEO);
  });

  it('reports the missing script when only the script is gone', async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({ manifest: true });

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(history()[0]?.error).toBe(MISSING_SCRIPT_FOR_VIDEO);
  });
});

// ---------------------------------------------------------------------------
// The double-record guard
// ---------------------------------------------------------------------------

describe('failure records', () => {
  /*
   * A stage that appends its own `FailRecord` must not have a second one added
   * on top: two records for one attempt spend two of the stage's attempts and
   * dead-letter the product an attempt early. The stage mock writes through the
   * queue here precisely so the guard is exercised against a real second read.
   */
  it('adds no record of its own when the stage already appended one', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockImplementation(async () => {
      queue = queue.map((p) => ({
        ...p,
        failHistory: [
          ...(p.failHistory ?? []),
          {
            status: 'assets_failed' as ProductStatus,
            error: 'ScrapeCreators 503',
            timestamp: '2026-09-30T00:00:00.000Z',
            attempt: 1,
          },
        ],
      }));
      return { ok: false, error: 'ScrapeCreators 503' };
    });

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(history().filter((r) => r.status === 'assets_failed')).toHaveLength(1);
  });

  it("prefers the stage's recorded error over the fallback when both exist", async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockImplementation(async () => {
      queue = queue.map((p) => ({
        ...p,
        failHistory: [
          {
            status: 'assets_failed' as ProductStatus,
            error: 'Insufficient images',
            timestamp: '2026-09-30T00:00:00.000Z',
            attempt: 1,
          },
        ],
      }));
      return { ok: false, error: 'Insufficient images' };
    });

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(persisted().status).toBe('dead_letter');
  });

  it('dead-letters once the stage cap is reached by accumulated history', async () => {
    const priorAttempts: FailRecord[] = [1, 2].map((attempt) => ({
      status: 'video_failed' as ProductStatus,
      error: 'ffmpeg exited 1',
      timestamp: '2026-09-29T00:00:00.000Z',
      attempt,
    }));
    installQueue(
      makeProduct({ status: 'video_failed', retryCount: 1, failHistory: priorAttempts }),
    );
    onDisk({ manifest: true, script: true });
    mockProduceVideo.mockResolvedValue({ ok: false, error: 'ffmpeg exited 1' });

    await retryProduct(
      makeProduct({ status: 'video_failed', retryCount: 1, failHistory: priorAttempts }),
      undefined,
    );

    expect(persisted().status).toBe('dead_letter');
  });
});

// ---------------------------------------------------------------------------
// Bookkeeping
// ---------------------------------------------------------------------------

describe('bookkeeping', () => {
  it('resets the status to the stage input before running the stage', async () => {
    installQueue(makeProduct({ status: 'video_failed' }));
    onDisk({ manifest: true, script: true });
    let statusDuringStage: ProductStatus | undefined;
    mockProduceVideo.mockImplementation(async () => {
      statusDuringStage = persisted().status;
      return { ok: true, result: {} };
    });

    await retryProduct(makeProduct({ status: 'video_failed' }), undefined);

    expect(statusDuringStage).toBe('script_ready');
  });

  it('increments the global retry count', async () => {
    installQueue(makeProduct({ status: 'assets_failed', retryCount: 2 }));
    onDisk({});
    mockCollectAssets.mockResolvedValue({ ok: true, manifest: MANIFEST });

    await retryProduct(makeProduct({ status: 'assets_failed', retryCount: 2 }), undefined);

    expect(persisted().retryCount).toBe(3);
  });

  it('returns true when the stage succeeded', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockResolvedValue({ ok: true, manifest: MANIFEST });

    const ok = await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(ok).toBe(true);
  });

  it('returns false when the product is no longer in the queue', async () => {
    installQueue();

    const ok = await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(ok).toBe(false);
  });

  it('runs no stage when the product is no longer in the queue', async () => {
    installQueue();

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(mockCollectAssets).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// A stage that throws
// ---------------------------------------------------------------------------

describe('a throwing stage', () => {
  it('records the thrown message as the failure reason', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockRejectedValue(new Error('socket hang up'));

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(history()[0]?.error).toBe('socket hang up');
  });

  it('logs the throw to the error log for operator triage', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockRejectedValue(new Error('socket hang up'));

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'retry', productId: 'shop-1' }),
    );
  });

  it('keeps a thrown non-structural error retryable', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockRejectedValue(new Error('socket hang up'));

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(persisted().status).toBe('assets_failed');
  });

  it('stringifies a non-Error throw', async () => {
    installQueue(makeProduct({ status: 'assets_failed' }));
    onDisk({});
    mockCollectAssets.mockRejectedValue('plain string failure');

    await retryProduct(makeProduct({ status: 'assets_failed' }), undefined);

    expect(history()[0]?.error).toBe('plain string failure');
  });
});
