import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isStructuralFailure } from '../../shared/retry-policy.js';
import type { AssetManifest, FailRecord, PipelineError, QueuedProduct } from '../../shared/types.js';
import type { SCProductDetailResponse } from '../../shared/scrape-creators-client.js';

// ---------------------------------------------------------------------------
// Boundary mocks — config (project root), the ScrapeCreators HTTP client, state
// persistence, fs writes, and global fetch. The pure collaborators
// (getDetailImageUrl + the in-module extractReviews/extractBenefits/extractSpecs
// helpers) are kept REAL so the manifest is built against genuine parsing.
// ---------------------------------------------------------------------------

const {
  mockGetProductDetails,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockAppendError,
  mockReadErrors,
  mockWriteFileSync,
  mockMkdirSync,
  mockExistsSync,
} = vi.hoisted(() => ({
  mockGetProductDetails: vi.fn(),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockAppendError: vi.fn(),
  mockReadErrors: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockMkdirSync: vi.fn(),
  mockExistsSync: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  getProjectRoot: () => '/tmp/tt-auto-test',
}));

// Keep getDetailImageUrl real; only replace the network-touching client class.
vi.mock('../../shared/scrape-creators-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/scrape-creators-client.js')>();
  return {
    ...actual,
    ScrapeCreatorsClient: class {
      getProductDetails = mockGetProductDetails;
    },
  };
});

vi.mock('../../shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  appendError: mockAppendError,
  readErrors: mockReadErrors,
}));

// Mock only the three fs entry points the module writes through; keep the rest real.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    writeFileSync: mockWriteFileSync,
    mkdirSync: mockMkdirSync,
    existsSync: mockExistsSync,
  };
});

import { collectAssets, collectAllAssets } from '../index.js';
import type { AssetCollectionOutcome } from '../index.js';

/**
 * Narrows a successful outcome. Throws with the reported reason rather than
 * returning undefined, so a manifest assertion that fails because collection
 * failed says WHY instead of reading as a missing field.
 */
const manifestOf = (outcome: AssetCollectionOutcome): AssetManifest => {
  if (!outcome.ok) throw new Error(`expected a successful collection, got: ${outcome.error}`);
  return outcome.manifest;
};

/** Narrows a failed outcome, so a reason assertion cannot pass against `undefined`. */
const errorOf = (outcome: AssetCollectionOutcome): string => {
  if (outcome.ok) throw new Error('expected collection to fail, but it produced a manifest');
  return outcome.error;
};

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

function makeProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'q-1',
    productName: 'Sleep Support Melatonin',
    productUrl: 'https://tiktokshop.com/product/sleep-1',
    tiktokShopId: 'shop-1',
    category: 'sleep-wellness',
    commissionRate: null,
    shopPerformanceScore: 95,
    score: 80,
    scoreBreakdown: { salesVelocity: 70, shopPerformance: 95, videoEngagement: 0, assetAvailability: 50 },
    researchedAt: '2026-07-01T00:00:00.000Z',
    status: 'queued',
    soldCount: 5000,
    price: '$9.99',
    rating: 4.8,
    reviewCount: 150,
    sellerName: 'HealthShop',
    imageUrl: 'https://img/existing.jpg',
    ...overrides,
  };
}

function makeImages(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    height: 800,
    width: 800,
    url_list: [`https://example.com/img${i}.jpg`],
  }));
}

function makeDetails(overrides: Partial<SCProductDetailResponse> = {}): SCProductDetailResponse {
  return {
    success: true,
    product_id: 'shop-1',
    seller_id: 'seller-001',
    seller: { seller_id: 'seller-001', name: 'HealthShop' },
    product_base: {
      title: 'Sleep Support Melatonin 500mg 60 Capsules',
      images: makeImages(5),
      desc_video: { video_infos: [{ main_url: 'https://example.com/product-video.mp4' }] },
    },
    skus: [
      {
        sku_id: 'sku-1',
        stock: 100,
        price: {
          original_price: '24.99',
          real_price: '19.99',
          currency: 'USD',
          currency_symbol: '$',
        },
      },
    ],
    product_detail_review: {
      product_rating: 4.8,
      review_count: 150,
      review_items: [
        {
          review: { review_id: 'r1', rating: 5, display_text: 'This works great for my sleep quality' },
          user: { nick_name: 'Alex' },
        },
        {
          review: { review_id: 'r2', rating: 2, display_text: 'Did not help me at all sadly' },
          user: { nick_name: 'Sam' },
        },
      ],
    },
    related_videos: [],
    ...overrides,
  } as SCProductDetailResponse;
}

/** The queue array from the most recent writeProductQueue(...) call. */
function lastWrittenQueue(): QueuedProduct[] {
  const call = mockWriteProductQueue.mock.calls.at(-1);
  if (!call) throw new Error('writeProductQueue was never called');
  return call[0] as QueuedProduct[];
}

/** The FailRecord collectAllAssets appended for the single product under test. */
function lastFailRecord(): FailRecord {
  const record = lastWrittenQueue()[0]?.failHistory?.at(-1);
  if (!record) throw new Error('no FailRecord was appended');
  return record;
}

/**
 * In-memory stand-in for state/errors.json, so appendError is actually visible to
 * readErrors. The real log persists across attempts, which is the whole reason
 * collectAllAssets has to bound its search to the current attempt — a mock that
 * returns a fixed array cannot express that.
 */
let errorLog: PipelineError[] = [];

/** An error left behind by an EARLIER attempt, already on disk before this run. */
function seedPriorError(message: string): void {
  errorLog.push({
    timestamp: '2026-07-06T00:00:00.000Z',
    agent: 'asset-collector',
    message,
    productId: 'shop-1',
  });
}

/** Every image download fails, so the listing supplies enough images but none land. */
function failAllDownloads(): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) })));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  mockExistsSync.mockReturnValue(true); // dirs "exist" → no mkdir needed
  errorLog = [];
  mockReadErrors.mockImplementation(() => errorLog);
  mockAppendError.mockImplementation((error: PipelineError) => {
    errorLog.push(error);
  });
  mockGetProductDetails.mockResolvedValue(makeDetails());
  // Default fetch: a successful binary download.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// collectAssets — detail fetch failures
// ---------------------------------------------------------------------------

describe('collectAssets — detail fetch', () => {
  it('returns null and logs a productId-tagged error when the detail fetch throws', async () => {
    mockGetProductDetails.mockRejectedValue(new Error('detail 500'));
    const result = await collectAssets(makeProduct());
    expect(result.ok).toBe(false);
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'asset-collector', productId: 'shop-1' }),
    );
  });

  it('returns null when the API responds success: false', async () => {
    mockGetProductDetails.mockResolvedValue(makeDetails({ success: false }));
    const result = await collectAssets(makeProduct());
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// collectAssets — image gate
// ---------------------------------------------------------------------------

describe('collectAssets — image gate', () => {
  it('returns null and logs an insufficient-images error when fewer than 3 images exist', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin', images: makeImages(2) },
      } as Partial<SCProductDetailResponse>),
    );
    const result = await collectAssets(makeProduct());
    expect(result.ok).toBe(false);
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Insufficient images') }),
    );
  });

  it('returns null when downloads leave fewer than 3 saved images', async () => {
    failAllDownloads();
    const result = await collectAssets(makeProduct());
    expect(result.ok).toBe(false);
  });

  it('records the download shortfall rather than leaving the reason to be guessed', async () => {
    failAllDownloads();
    await collectAssets(makeProduct());
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('Image downloads fell short') }),
    );
  });
});

// ---------------------------------------------------------------------------
// collectAssets — happy path + manifest shape
// ---------------------------------------------------------------------------

describe('collectAssets — manifest', () => {
  it('returns a manifest keyed to the product tiktokShopId', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).productId).toBe('shop-1');
  });

  it('writes the manifest to a meta.json path', async () => {
    await collectAssets(makeProduct());
    const wroteMeta = mockWriteFileSync.mock.calls.some((c) => String(c[0]).endsWith('meta.json'));
    expect(wroteMeta).toBe(true);
  });

  it('saves all downloaded images into the manifest', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).images).toHaveLength(5);
  });

  it('sets hasVideo true and a video path when a product video downloads', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).hasVideo).toBe(true);
  });

  it('sets hasVideo false when the product has no desc_video', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin 500mg 60 Capsules', images: makeImages(5) },
      } as Partial<SCProductDetailResponse>),
    );
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).hasVideo).toBe(false);
  });

  it('derives price from the first SKU when present', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).price).toBe('$19.99');
  });

  it('falls back to the product price when no SKU price exists', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({ skus: undefined } as Partial<SCProductDetailResponse>),
    );
    const result = await collectAssets(makeProduct({ price: '$9.99' }));
    expect(manifestOf(result).price).toBe('$9.99');
  });

  it('keeps only reviews rated 4+ in topReviews (real extractReviews)', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).topReviews).toHaveLength(1);
  });

  it('extracts title-derived benefit keywords (real extractBenefits)', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).keyBenefits).toContain('sleep');
  });

  it('caps assetQualityScore at 100', async () => {
    const result = await collectAssets(makeProduct());
    expect(manifestOf(result).assetQualityScore).toBeLessThanOrEqual(100);
  });
});

// ---------------------------------------------------------------------------
// collectAssets — the reason it reports to its CALLER (TD7)
//
// collectAllAssets can read a reason back off errors.json behind a high-water
// mark, but `scripts/run-retry.ts` calls collectAssets directly, so no
// FailRecord is ever written for its attempt and it used to substitute the
// literal 'Retry failed'. That matches none of the §6 structural signatures in
// shared/retry-policy.ts, so a listing that genuinely cannot supply 3 images was
// retried to maxAttempts instead of being recognised structural on retry 1.
//
// These assert the reason the RETURN VALUE carries, which is the half
// run-retry.ts depends on and the half nothing covered before.
// ---------------------------------------------------------------------------

describe('collectAssets — reported failure reason', () => {
  it('reports the structural signature when the listing cannot supply enough images', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin', images: makeImages(2) },
      } as Partial<SCProductDetailResponse>),
    );

    const result = await collectAssets(makeProduct());

    // The whole point of TD7: this is what run-retry.ts now records, and the
    // retry policy has to recognise it without any further derivation.
    expect(isStructuralFailure('assets_failed', errorOf(result))).toBe(true);
  });

  it('reports a transient reason when the downloads fall short of the same threshold', async () => {
    // Same shortfall count, opposite classification — the distinction the two
    // exits exist to preserve, now visible to a direct caller.
    failAllDownloads();

    const result = await collectAssets(makeProduct());

    expect(isStructuralFailure('assets_failed', errorOf(result))).toBe(false);
  });

  it('names the download shortfall, so a thin listing and a bad network read differently', async () => {
    failAllDownloads();

    const result = await collectAssets(makeProduct());

    expect(errorOf(result)).toContain('Image downloads fell short');
  });

  it('carries the underlying cause when the detail fetch throws', async () => {
    mockGetProductDetails.mockRejectedValue(new Error('detail 500'));

    const result = await collectAssets(makeProduct());

    expect(errorOf(result)).toBe('Detail fetch failed: detail 500');
  });

  it('reports the same string it appended to the error log, so the two cannot drift', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin', images: makeImages(2) },
      } as Partial<SCProductDetailResponse>),
    );

    const result = await collectAssets(makeProduct());

    const appended = mockAppendError.mock.calls
      .map((call) => (call[0] as PipelineError).message)
      .filter((message) => message.includes('Insufficient images'));
    expect(appended).toEqual([errorOf(result)]);
  });
});

// ---------------------------------------------------------------------------
// collectAllAssets — queue orchestration
// ---------------------------------------------------------------------------

describe('collectAllAssets — orchestration', () => {
  it('returns early without fetching when no products are queued', async () => {
    mockReadProductQueue.mockReturnValue([]);
    await collectAllAssets();
    expect(mockGetProductDetails).not.toHaveBeenCalled();
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });

  it('skips products whose status is not "queued"', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct({ status: 'assets_ready' })]);
    await collectAllAssets();
    expect(mockGetProductDetails).not.toHaveBeenCalled();
  });

  it('marks a product assets_ready after a successful collection', async () => {
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await collectAllAssets();
    expect(lastWrittenQueue()[0]?.status).toBe('assets_ready');
  });

  it('marks a product assets_failed with an incremented fail attempt on failure', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin', images: makeImages(2) },
      } as Partial<SCProductDetailResponse>),
    );
    mockReadProductQueue.mockReturnValue([
      makeProduct({
        failHistory: [
          { status: 'assets_failed', error: 'prior', timestamp: '2026-07-06T00:00:00.000Z', attempt: 1 },
        ],
      }),
    ]);
    await collectAllAssets();
    expect(lastFailRecord().attempt).toBe(2);
  });

  it('carries the latest asset-collector error message into the fail record', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin', images: makeImages(2) },
      } as Partial<SCProductDetailResponse>),
    );
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await collectAllAssets();
    expect(lastFailRecord().error).toBe('Insufficient images: 2/3');
  });

  it('does not write the queue when the product is gone from the re-read queue', async () => {
    mockReadProductQueue.mockReturnValueOnce([makeProduct()]).mockReturnValue([]);
    await collectAllAssets();
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// collectAllAssets — the failure reason must come from THIS attempt
//
// The reason string is not cosmetic: getRetryableProducts feeds the latest
// FailRecord's `error` to isStructuralFailure, which decides whether the product
// is ever retried. errors.json is retained for 7 days, so attributing a failure
// from an unbounded search of it can copy an old attempt's reason onto a new
// failure and flip that decision.
// ---------------------------------------------------------------------------

describe('collectAllAssets — failure attribution', () => {
  it('records why the image downloads fell short', async () => {
    failAllDownloads();
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await collectAllAssets();
    expect(lastFailRecord().error).toBe('Image downloads fell short: 0/3 of 5 available');
  });

  it('does not inherit an earlier attempt’s failure reason', async () => {
    seedPriorError('Insufficient images: 2/3');
    failAllDownloads();
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await collectAllAssets();
    expect(lastFailRecord().error).not.toContain('Insufficient images');
  });

  it('leaves a failed download retryable rather than structural', async () => {
    seedPriorError('Insufficient images: 2/3');
    failAllDownloads();
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await collectAllAssets();
    expect(isStructuralFailure('assets_failed', lastFailRecord().error)).toBe(false);
  });

  it('still classifies a listing that cannot supply enough images as structural', async () => {
    mockGetProductDetails.mockResolvedValue(
      makeDetails({
        product_base: { title: 'Sleep Support Melatonin', images: makeImages(2) },
      } as Partial<SCProductDetailResponse>),
    );
    mockReadProductQueue.mockReturnValue([makeProduct()]);
    await collectAllAssets();
    expect(isStructuralFailure('assets_failed', lastFailRecord().error)).toBe(true);
  });

  it('records the real reason even when nothing reached the error log at all', async () => {
    // Replaces a test that pinned an 'Asset collection failed (unknown reason)'
    // fallback for a failure exit that forgot to appendError. That fallback is
    // gone, and so is what it insured against: the reason now travels on the
    // return value, which `AssetCollectionOutcome` makes non-optional, so a
    // failure exit CANNOT omit it without failing to compile.
    //
    // Same setup as the deleted test — a stale log entry plus an appendError that
    // records nothing — and the assertion is now the opposite: the reason is
    // exact, not a fallback, because errors.json is no longer the source of it.
    seedPriorError('Insufficient images: 2/3');
    mockAppendError.mockImplementation(() => undefined);
    failAllDownloads();
    mockReadProductQueue.mockReturnValue([makeProduct()]);

    await collectAllAssets();

    expect(lastFailRecord().error).toContain('Image downloads fell short');
  });
});
