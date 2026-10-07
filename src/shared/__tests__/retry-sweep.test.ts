import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ─── Hoist mock factories before any imports ─────────────────────────────────

const {
  mockReadFileSync,
  mockWriteFileSync,
  mockExistsSync,
  mockMkdirSync,
} = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockExistsSync: vi.fn(),
  mockMkdirSync: vi.fn(),
}));

vi.mock('fs', () => ({
  readFileSync: mockReadFileSync,
  writeFileSync: mockWriteFileSync,
  existsSync: mockExistsSync,
  mkdirSync: mockMkdirSync,
}));

vi.mock('../config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-test',
  loadConfig: () => ({
    scoring: {
      minScoreToQueue: 65,
      weights: { salesVelocity: 0.35, shopPerformance: 0.30, videoEngagement: 0.20, assetAvailability: 0.15 },
    },
    channel: { pilotProgramActive: true },
    video: { fontPath: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' },
  }),
}));

import { getRetryableProducts } from '../state.js';
import type { QueuedProduct, FailRecord } from '../types.js';

// ─── Fixture helpers ──────────────────────────────────────────────────────────

function makeProduct(
  overrides: Partial<QueuedProduct> & { status: QueuedProduct['status'] },
): QueuedProduct {
  return {
    id: 'prod-001',
    productName: 'Test Product',
    productUrl: 'https://example.com/product/1',
    tiktokShopId: 'shop-001',
    category: 'supplements',
    commissionRate: 10,
    shopPerformanceScore: 95,
    score: 75,
    scoreBreakdown: { salesVelocity: 30, shopPerformance: 20, videoEngagement: 15, assetAvailability: 10 },
    researchedAt: new Date().toISOString(),
    soldCount: 100,
    price: '$19.99',
    rating: 4.5,
    reviewCount: 200,
    sellerName: 'Test Seller',
    imageUrl: 'https://example.com/image.jpg',
    retryCount: 0,
    failHistory: [],
    ...overrides,
  };
}

function makeFailRecord(
  status: FailRecord['status'],
  error: string,
  attempt = 1,
): FailRecord {
  return {
    status,
    error,
    timestamp: new Date().toISOString(),
    attempt,
  };
}

function setupQueue(products: QueuedProduct[]): void {
  mockExistsSync.mockReturnValue(true);
  mockMkdirSync.mockReturnValue(undefined);
  mockReadFileSync.mockReturnValue(JSON.stringify(products));
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('getRetryableProducts', () => {
  const NOW = new Date('2026-04-20T12:00:00.000Z');

  beforeEach(() => {
    mockExistsSync.mockReturnValue(true);
    mockMkdirSync.mockReturnValue(undefined);
    mockWriteFileSync.mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // ── Within cooldown — product is skipped ─────────────────────────────────

  it('skips assets_failed product whose cooldown has not elapsed (30 min)', () => {
    // lastRetryAt = 15 minutes ago — within the 30-min cooldown
    const lastRetryAt = new Date(NOW.getTime() - 15 * 60 * 1000).toISOString();
    const product = makeProduct({
      status: 'assets_failed',
      lastRetryAt,
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: timeout', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips script_failed product whose cooldown has not elapsed (5 min)', () => {
    const lastRetryAt = new Date(NOW.getTime() - 2 * 60 * 1000).toISOString(); // 2 min ago
    const product = makeProduct({
      status: 'script_failed',
      lastRetryAt,
      failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips video_failed product whose cooldown has not elapsed (60 min)', () => {
    const lastRetryAt = new Date(NOW.getTime() - 30 * 60 * 1000).toISOString(); // 30 min ago
    const product = makeProduct({
      status: 'video_failed',
      lastRetryAt,
      failHistory: [makeFailRecord('video_failed', 'Video production failed: ffmpeg error', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  // ── Past cooldown + under max — product is retried ───────────────────────

  it('returns assets_failed product past cooldown with attempt count below max', () => {
    const lastRetryAt = new Date(NOW.getTime() - 31 * 60 * 1000).toISOString(); // 31 min ago
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 1,
      lastRetryAt,
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: rate limit', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('prod-001');
  });

  it('returns script_failed product past cooldown with attempt count below max', () => {
    const lastRetryAt = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString(); // 6 min ago
    const product = makeProduct({
      status: 'script_failed',
      retryCount: 1,
      lastRetryAt,
      failHistory: [makeFailRecord('script_failed', 'Script generation failed: parse error', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('prod-001');
  });

  it('returns video_failed product past cooldown with attempt count below max', () => {
    const lastRetryAt = new Date(NOW.getTime() - 61 * 60 * 1000).toISOString(); // 61 min ago
    const product = makeProduct({
      status: 'video_failed',
      retryCount: 1,
      lastRetryAt,
      failHistory: [makeFailRecord('video_failed', 'Video production failed: ffmpeg error', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(1);
  });

  it('returns product with no lastRetryAt (first ever failure — no cooldown applied)', () => {
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: 429', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(1);
  });

  // ── retryCount verifies per-stage cap, not global ────────────────────────

  it('uses per-stage FailRecord count (not global retryCount) to enforce the cap', () => {
    // This product failed assets once and script twice — it's at max for script (3 attempts)
    // but assets cap is also 3 so assets_failed with 1 record should still be retryable
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 3, // global retryCount is 3, but per-stage assets cap is also 3
      lastRetryAt: undefined,
      failHistory: [
        makeFailRecord('assets_failed', 'Detail fetch failed: 429', 1), // only 1 assets_failed record
        makeFailRecord('script_failed', 'Script generation failed', 1),
        makeFailRecord('script_failed', 'Script generation failed', 2),
      ],
    });
    setupQueue([product]);

    // Per-stage: only 1 assets_failed record — max is 3 — should be retryable
    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(1);
  });

  // ── At max attempts — stays failed ───────────────────────────────────────

  it('skips assets_failed product at max per-stage attempts (3 FailRecords)', () => {
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 3,
      lastRetryAt: undefined,
      failHistory: [
        makeFailRecord('assets_failed', 'Detail fetch failed: 429', 1),
        makeFailRecord('assets_failed', 'Detail fetch failed: 429', 2),
        makeFailRecord('assets_failed', 'Detail fetch failed: 429', 3),
      ],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips video_failed product at max per-stage attempts (2 FailRecords)', () => {
    const product = makeProduct({
      status: 'video_failed',
      retryCount: 2,
      lastRetryAt: undefined,
      failHistory: [
        makeFailRecord('video_failed', 'Video production failed', 1),
        makeFailRecord('video_failed', 'Video production failed', 2),
      ],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  // ── Structural-failure — stays failed regardless of cooldown ─────────────

  it('skips assets_failed with "Insufficient images" regardless of cooldown elapsed', () => {
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 0,
      lastRetryAt: undefined, // no cooldown concern
      failHistory: [makeFailRecord('assets_failed', 'Insufficient images: 1/3', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips script_failed with "Asset manifest not found" structural signature', () => {
    const product = makeProduct({
      status: 'script_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('script_failed', 'Asset manifest not found', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips script_failed with "Asset validation failed" structural signature', () => {
    const product = makeProduct({
      status: 'script_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('script_failed', 'Asset validation failed: Only 1/3 images exist on disk', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips video_failed with "ffmpeg not installed or not in PATH" structural signature', () => {
    const product = makeProduct({
      status: 'video_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('video_failed', 'ffmpeg not installed or not in PATH', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips video_failed with "Missing manifest file on disk" structural signature', () => {
    const product = makeProduct({
      status: 'video_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('video_failed', 'Missing manifest file on disk for script_ready product', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips video_failed with "Missing script file on disk" structural signature', () => {
    const product = makeProduct({
      status: 'video_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('video_failed', 'Missing script file on disk for script_ready product', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  it('skips video_failed with "Input validation failed" structural signature', () => {
    const product = makeProduct({
      status: 'video_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('video_failed', 'Input validation failed: Script has no hook text', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  // ── Non-failed statuses are never returned ───────────────────────────────

  it('ignores products in non-failed statuses', () => {
    const products: QueuedProduct[] = [
      makeProduct({ id: 'p1', status: 'queued' }),
      makeProduct({ id: 'p2', status: 'assets_ready' }),
      makeProduct({ id: 'p3', status: 'script_ready' }),
      makeProduct({ id: 'p4', status: 'video_ready' }),
      makeProduct({ id: 'p5', status: 'post_ready' }),
      makeProduct({ id: 'p6', status: 'posted' }),
      makeProduct({ id: 'p7', status: 'dead_letter' }),
    ];
    setupQueue(products);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(0);
  });

  // ── B4 consecutive-retry guard (runStartTime) ────────────────────────────

  it('without runStartTime, retries a cooldown-elapsed product (guard opt-in only)', () => {
    // 6 min ago > 5 min script cooldown — eligible when no run window is passed
    const lastRetryAt = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString();
    const product = makeProduct({
      status: 'script_failed',
      retryCount: 1,
      lastRetryAt,
      failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW, undefined /* no runStartTime */);
    expect(result).toHaveLength(1);
  });

  it('skips a product already retried this run even after its cooldown has elapsed', () => {
    // The distinguishing case: the 5-min script cooldown HAS elapsed (retry was 6 min
    // before NOW), so the cooldown check alone would retry it — but the retry happened
    // inside the current run window, so the B4 guard skips it.
    const runStart = new Date(NOW.getTime() - 10 * 60 * 1000); // run began 10 min ago
    const lastRetryAt = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString(); // retried 6 min ago, in-window
    const product = makeProduct({
      status: 'script_failed',
      retryCount: 1,
      lastRetryAt,
      failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
    });
    setupQueue([product]);

    expect(getRetryableProducts(NOW, undefined)).toHaveLength(1); // cooldown-only: eligible
    expect(getRetryableProducts(NOW, undefined, runStart)).toHaveLength(0); // guarded out
  });

  it('still retries a product whose last retry predates the current run window', () => {
    const runStart = new Date(NOW.getTime() - 5 * 60 * 1000); // run began 5 min ago
    const lastRetryAt = new Date(NOW.getTime() - 31 * 60 * 1000).toISOString(); // retried 31 min ago, before run
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 1,
      lastRetryAt,
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: rate limit', 1)],
    });
    setupQueue([product]);

    const result = getRetryableProducts(NOW, undefined, runStart);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('prod-001');
  });

  it('never guards out a first-ever failure (no lastRetryAt) under runStartTime', () => {
    const runStart = new Date(NOW.getTime() - 5 * 60 * 1000);
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: 429', 1)],
    });
    setupQueue([product]);

    expect(getRetryableProducts(NOW, undefined, runStart)).toHaveLength(1);
  });

  // ── An unparseable lastRetryAt: the two guards point OPPOSITE ways ───────
  /*
   * `lastRetryAt` is read straight off product-queue.json by `readJson` with no
   * validation, so an older file format or a hand-edit reaches both guards as a string
   * that `new Date()` cannot parse. Every comparison against NaN is false, which used to
   * make BOTH guards answer "go ahead".
   *
   * The resolution is deliberately asymmetric, and these tests are what pin it:
   *
   *   - The in-run guard (`wasRetriedInRun`) now fails CLOSED. It protects a stated
   *     invariant — one retry per product per run — and a guard that cannot verify must
   *     not authorize.
   *   - The per-stage cooldown does NOT fail closed. Refusing the product there would
   *     strand it forever: the stamp is only ever rewritten BY a retry, so a product the
   *     cooldown rejects is never retried and never dead-lettered either. Leaving it
   *     eligible means the manual runner retries it once, rewrites the stamp, and the
   *     record self-heals.
   *
   * Together: inside a pipeline run the product is held back, and the manual sweep is
   * what repairs it. Neither direction is an accident and both are asserted.
   */
  it.each(['not-a-date', 'yesterday', '2026-13-45T99:99:99Z'])(
    'leaves a product with an unparseable lastRetryAt eligible for the manual sweep (%s)',
    (corrupt) => {
      const product = makeProduct({
        status: 'script_failed',
        retryCount: 1,
        lastRetryAt: corrupt,
        failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
      });
      setupQueue([product]);

      expect(getRetryableProducts(NOW, undefined /* no run window */)).toHaveLength(1);
    },
  );

  it.each(['not-a-date', 'yesterday', '2026-13-45T99:99:99Z'])(
    'guards that same product out of the in-run sweep instead of retrying it again (%s)',
    (corrupt) => {
      const runStart = new Date(NOW.getTime() - 10 * 60 * 1000);
      const product = makeProduct({
        status: 'script_failed',
        retryCount: 1,
        lastRetryAt: corrupt,
        failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
      });
      setupQueue([product]);

      expect(getRetryableProducts(NOW, undefined, runStart)).toHaveLength(0);
    },
  );

  /*
   * The control the two blocks above need. Both assert a length against a corrupt stamp,
   * and a sweep that returned [] for every input — or [product] for every input — would
   * satisfy one of them for the wrong reason. This pins that the SAME product with a
   * VALID recent stamp is still refused by the cooldown, so the manual-sweep result above
   * is specifically about the corrupt stamp and not about the fixture being eligible
   * regardless.
   */
  it('still enforces the cooldown for the same product with a valid recent stamp', () => {
    const product = makeProduct({
      status: 'script_failed',
      retryCount: 1,
      lastRetryAt: new Date(NOW.getTime() - 60 * 1000).toISOString(), // 1 min < 5 min cooldown
      failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
    });
    setupQueue([product]);

    expect(getRetryableProducts(NOW, undefined)).toHaveLength(0);
  });

  it('is not rescued by a healthy retryCount when the stamp itself is corrupt', () => {
    // retryCount is a separate, parseable field; the gate that distrusts timing data is
    // the stamp, so a plausible-looking retryCount must not substitute for it.
    const runStart = new Date(NOW.getTime() - 10 * 60 * 1000);
    const product = makeProduct({
      status: 'assets_failed',
      retryCount: 1,
      lastRetryAt: 'not-a-date',
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: 429', 1)],
    });
    setupQueue([product]);

    expect(getRetryableProducts(NOW, undefined, runStart)).toHaveLength(0);
  });

  // ── Mixed queue — only eligible products returned ────────────────────────

  it('returns only eligible products from a mixed queue', () => {
    const eligible = makeProduct({
      id: 'eligible',
      status: 'script_failed',
      retryCount: 0,
      lastRetryAt: new Date(NOW.getTime() - 10 * 60 * 1000).toISOString(), // 10 min ago > 5 min cooldown
      failHistory: [makeFailRecord('script_failed', 'Script generation failed: 503', 1)],
    });
    const withinCooldown = makeProduct({
      id: 'within-cooldown',
      status: 'assets_failed',
      retryCount: 0,
      lastRetryAt: new Date(NOW.getTime() - 5 * 60 * 1000).toISOString(), // 5 min ago < 30 min cooldown
      failHistory: [makeFailRecord('assets_failed', 'Detail fetch failed: 429', 1)],
    });
    const structural = makeProduct({
      id: 'structural',
      status: 'video_failed',
      retryCount: 0,
      lastRetryAt: undefined,
      failHistory: [makeFailRecord('video_failed', 'Input validation failed: missing hook', 1)],
    });
    const atMax = makeProduct({
      id: 'at-max',
      status: 'assets_failed',
      retryCount: 3,
      lastRetryAt: undefined,
      failHistory: [
        makeFailRecord('assets_failed', 'Detail fetch failed', 1),
        makeFailRecord('assets_failed', 'Detail fetch failed', 2),
        makeFailRecord('assets_failed', 'Detail fetch failed', 3),
      ],
    });

    setupQueue([eligible, withinCooldown, structural, atMax]);

    const result = getRetryableProducts(NOW);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe('eligible');
  });
});
