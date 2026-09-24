import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { QueuedProduct } from '../../shared/types.js';
import type { SCSearchProduct, SCProductDetailResponse } from '../../shared/scrape-creators-client.js';

// ---------------------------------------------------------------------------
// Boundary mocks — config, the ScrapeCreators HTTP client, and state
// persistence. The pure collaborators (scorer.ts, search-keywords.ts, and the
// client's getSoldCount/getRating/getReviewCount/getImageUrl helpers) are kept
// REAL so the orchestration is exercised against genuine scoring + parsing.
// ---------------------------------------------------------------------------

const {
  mockLoadConfig,
  mockSearchProducts,
  mockGetProductDetails,
  mockReadProductQueue,
  mockWriteProductQueue,
  mockReadPosted,
  mockReadResearchLog,
  mockWriteResearchLog,
  mockReadAnalystSignals,
  mockAppendError,
} = vi.hoisted(() => ({
  mockLoadConfig: vi.fn(),
  mockSearchProducts: vi.fn(),
  mockGetProductDetails: vi.fn(),
  mockReadProductQueue: vi.fn(),
  mockWriteProductQueue: vi.fn(),
  mockReadPosted: vi.fn(),
  mockReadResearchLog: vi.fn(),
  mockWriteResearchLog: vi.fn(),
  mockReadAnalystSignals: vi.fn(),
  mockAppendError: vi.fn(),
}));

vi.mock('../../shared/config.js', () => ({
  loadConfig: mockLoadConfig,
  getProjectRoot: () => '/tmp/tt-auto-test',
}));

// Keep the pure extractor helpers (getSoldCount/getRating/…) real; only replace
// the network-touching ScrapeCreatorsClient class with a mock-method double.
vi.mock('../../shared/scrape-creators-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/scrape-creators-client.js')>();
  return {
    ...actual,
    ScrapeCreatorsClient: class {
      searchProducts = mockSearchProducts;
      getProductDetails = mockGetProductDetails;
    },
  };
});

vi.mock('../../shared/state.js', () => ({
  readProductQueue: mockReadProductQueue,
  writeProductQueue: mockWriteProductQueue,
  readPosted: mockReadPosted,
  readResearchLog: mockReadResearchLog,
  writeResearchLog: mockWriteResearchLog,
  readAnalystSignals: mockReadAnalystSignals,
  appendError: mockAppendError,
}));

import { runResearcher, logSignalStatus } from '../index.js';
import { getCategoryForKeyword, HEALTH_SEARCH_KEYWORDS } from '../search-keywords.js';

// ---------------------------------------------------------------------------
// Factories — mirror the SCSearchProduct / details shapes from scorer.test.ts.
// ---------------------------------------------------------------------------

function makeConfig(overrides: { productsPerRun?: number; minScoreToQueue?: number } = {}) {
  return {
    pipeline: { productsPerRun: overrides.productsPerRun ?? 5 },
    scoring: {
      minScoreToQueue: overrides.minScoreToQueue ?? 65,
      weights: {
        salesVelocity: 0.35,
        shopPerformance: 0.3,
        videoEngagement: 0.2,
        assetAvailability: 0.15,
      },
    },
    channel: { pilotProgramActive: true },
  };
}

function makeSearchProduct(overrides: Partial<SCSearchProduct> = {}): SCSearchProduct {
  return {
    product_id: 'test-id-001',
    title: 'Test Health Supplement',
    image: null,
    product_price_info: {
      sale_price_format: '$9.99',
      sale_price_decimal: '9.99',
      origin_price_format: '$12.99',
      origin_price_decimal: '12.99',
      discount_format: '23%',
      currency_symbol: '$',
    },
    rate_info: { score: 4.8, review_count: 150 },
    sold_info: { sold_count: 60000 },
    seller_info: { seller_id: 'seller-001', shop_name: 'HealthShop', shop_logo: null },
    seo_url: { canonical_url: 'https://tiktokshop.com/product/test' },
    ...overrides,
  } as SCSearchProduct;
}

/** Details that make scoreProduct accept: high rating, 5 images. */
function makeDetails(overrides: Partial<SCProductDetailResponse> = {}): SCProductDetailResponse {
  return {
    success: true,
    product_id: 'test-id-001',
    seller_id: 'seller-001',
    seller: { seller_id: 'seller-001', name: 'HealthShop' },
    product_base: {
      title: 'Test Health Supplement 500mg 60 Capsules',
      images: Array.from({ length: 5 }, (_, i) => ({
        height: 800,
        width: 800,
        url_list: [`https://example.com/img${i}.jpg`],
      })),
    },
    product_detail_review: { product_rating: 4.8, review_count: 150, review_items: [] },
    related_videos: [],
    ...overrides,
  } as SCProductDetailResponse;
}

/** A minimal QueuedProduct for seeding the existing queue / posted log. */
function makeQueued(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'existing-1',
    productName: 'Existing Product',
    productUrl: 'https://tiktokshop.com/product/existing',
    tiktokShopId: 'existing-shop-id',
    category: 'supplements',
    commissionRate: null,
    shopPerformanceScore: 90,
    score: 80,
    scoreBreakdown: { salesVelocity: 70, shopPerformance: 90, videoEngagement: 0, assetAvailability: 50 },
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

/** The queue array from the most recent writeProductQueue(...) call. */
function lastWrittenQueue(): QueuedProduct[] {
  const call = mockWriteProductQueue.mock.calls.at(-1);
  if (!call) throw new Error('writeProductQueue was never called');
  return call[0] as QueuedProduct[];
}

beforeEach(() => {
  vi.clearAllMocks();
  // Deterministic keyword shuffle (selectKeywordsForRun uses Math.random).
  vi.spyOn(Math, 'random').mockReturnValue(0);
  mockLoadConfig.mockReturnValue(makeConfig());
  mockReadProductQueue.mockReturnValue([]);
  mockReadPosted.mockReturnValue([]);
  mockReadResearchLog.mockReturnValue([]);
  mockReadAnalystSignals.mockReturnValue(null);
  mockSearchProducts.mockResolvedValue({ success: true, products: [makeSearchProduct()] });
  mockGetProductDetails.mockResolvedValue(makeDetails());
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// runResearcher — the search → dedup → score → queue orchestration shell
// ---------------------------------------------------------------------------

describe('runResearcher — happy path', () => {
  it('queues an accepted product and returns it', async () => {
    const result = await runResearcher();
    expect(result).toHaveLength(1);
    expect(result[0]?.tiktokShopId).toBe('test-id-001');
    expect(result[0]?.status).toBe('queued');
  });

  it('derives the queued product category from the searched keyword', async () => {
    const result = await runResearcher();
    const keyword = mockSearchProducts.mock.calls[0]?.[0] as string;
    expect(result[0]?.category).toBe(getCategoryForKeyword(keyword));
  });

  it('appends queued products onto the existing queue when writing', async () => {
    mockReadProductQueue.mockReturnValue([makeQueued()]);
    await runResearcher();
    const written = lastWrittenQueue();
    expect(written).toHaveLength(2);
    expect(written.map((p) => p.tiktokShopId)).toContain('existing-shop-id');
    expect(written.map((p) => p.tiktokShopId)).toContain('test-id-001');
  });

  it('always writes the research log', async () => {
    await runResearcher();
    expect(mockWriteResearchLog).toHaveBeenCalledTimes(1);
  });
});

describe('runResearcher — deduplication', () => {
  it('skips a product already present in the existing queue', async () => {
    mockReadProductQueue.mockReturnValue([makeQueued({ tiktokShopId: 'test-id-001' })]);
    const result = await runResearcher();
    expect(result).toHaveLength(0);
    expect(mockGetProductDetails).not.toHaveBeenCalled();
  });

  it('skips a product posted within the 30-day dedup window', async () => {
    mockReadPosted.mockReturnValue([
      { productId: 'test-id-001', postedAt: new Date().toISOString() },
    ]);
    const result = await runResearcher();
    expect(result).toHaveLength(0);
    expect(mockGetProductDetails).not.toHaveBeenCalled();
  });

  it('re-processes a product posted before the 30-day window', async () => {
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
    mockReadPosted.mockReturnValue([{ productId: 'test-id-001', postedAt: fortyDaysAgo }]);
    const result = await runResearcher();
    expect(result).toHaveLength(1);
    expect(mockGetProductDetails).toHaveBeenCalled();
  });
});

describe('runResearcher — scoring gate', () => {
  it('does not queue a product that fails the minimum shop-quality gate', async () => {
    // Low rating → shopPerformance proxy below the 80 pilot floor.
    mockSearchProducts.mockResolvedValue({
      success: true,
      products: [makeSearchProduct({ rate_info: { score: 3.0, review_count: 150 } })],
    });
    mockGetProductDetails.mockResolvedValue(
      makeDetails({ product_detail_review: { product_rating: 3.0, review_count: 150, review_items: [] } }),
    );
    const result = await runResearcher();
    expect(result).toHaveLength(0);
    expect(mockWriteProductQueue).not.toHaveBeenCalled();
    // The rejected candidate is still recorded in the research log.
    expect(mockWriteResearchLog).toHaveBeenCalledTimes(1);
    expect((mockWriteResearchLog.mock.calls[0]?.[0] as unknown[])).toHaveLength(1);
  });

  it('caps queued products at pipeline.productsPerRun', async () => {
    mockLoadConfig.mockReturnValue(makeConfig({ productsPerRun: 2 }));
    mockSearchProducts.mockResolvedValue({
      success: true,
      products: Array.from({ length: 6 }, (_, i) =>
        makeSearchProduct({ product_id: `bulk-${i}` }),
      ),
    });
    mockGetProductDetails.mockImplementation(async (url: string) => {
      const id = url.split('/').pop() as string;
      return makeDetails({ product_id: id });
    });
    const result = await runResearcher();
    expect(result).toHaveLength(2);
  });
});

describe('runResearcher — failure isolation', () => {
  it('continues past an empty/failed search result without crashing', async () => {
    mockSearchProducts.mockResolvedValue({ success: false, products: [] });
    const result = await runResearcher();
    expect(result).toHaveLength(0);
    expect(mockGetProductDetails).not.toHaveBeenCalled();
  });

  it('logs a researcher error and continues when a search throws', async () => {
    mockSearchProducts.mockRejectedValue(new Error('network down'));
    const result = await runResearcher();
    expect(result).toHaveLength(0);
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'researcher' }),
    );
  });

  it('skips a candidate whose detail fetch is unsuccessful', async () => {
    mockGetProductDetails.mockResolvedValue({ success: false });
    const result = await runResearcher();
    expect(result).toHaveLength(0);
  });

  it('logs a researcher error with productId when a detail fetch throws', async () => {
    mockGetProductDetails.mockRejectedValue(new Error('detail 500'));
    const result = await runResearcher();
    expect(result).toHaveLength(0);
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'researcher', productId: 'test-id-001' }),
    );
  });
});

// ---------------------------------------------------------------------------
// logSignalStatus — once-per-run stale-signal warning
// ---------------------------------------------------------------------------

describe('logSignalStatus', () => {
  it('warns via appendError when signals are missing', () => {
    logSignalStatus(null);
    expect(mockAppendError).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'researcher', level: 'warn' }),
    );
  });

  it('stays silent when signals are fresh', () => {
    const fresh = {
      updatedAt: new Date().toISOString(),
      contributingVideoCount: 10,
      highPerformingCategories: [],
      avoidCategories: [],
    } as unknown as import('../../shared/types.js').AnalystSignals;
    logSignalStatus(fresh);
    expect(mockAppendError).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Keyword selection from analyst signals.
//
// selectKeywordsForRun is private, so these drive it the way the pipeline does
// — through runResearcher — and read back which keywords reached the search
// client. Two keywords are taken per category and the loop stops at ten, so
// only the first five prioritised categories are ever searched; that is what
// makes "was it searched" and "was it searched first" both observable.
// ---------------------------------------------------------------------------

/** Every category whose keywords reached the search client, in first-seen order. */
function searchedCategories(): string[] {
  const seen: string[] = [];
  for (const [keyword] of mockSearchProducts.mock.calls as [string][]) {
    const category = getCategoryForKeyword(keyword);
    if (!seen.includes(category)) seen.push(category);
  }
  return seen;
}

function makeSignals(
  overrides: Partial<import('../../shared/types.js').AnalystSignals> = {},
): import('../../shared/types.js').AnalystSignals {
  return {
    updatedAt: new Date().toISOString(),
    contributingVideoCount: 10,
    highPerformingCategories: [],
    avoidCategories: [],
    winningFormats: [],
    winningHookPatterns: [],
    minCommissionRateThreshold: 0,
    notes: '',
    ...overrides,
  } as unknown as import('../../shared/types.js').AnalystSignals;
}

describe('keyword selection from analyst signals', () => {
  it('searches a high-performing category before the rest', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({ highPerformingCategories: ['sleep-wellness'] as never }),
    );

    await runResearcher();

    expect(searchedCategories()[0]).toBe('sleep-wellness');
  });

  it('leaves an avoided category out of a run that also named a high performer', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({
        highPerformingCategories: ['sleep-wellness'] as never,
        avoidCategories: ['supplements'] as never,
      }),
    );

    await runResearcher();

    expect(searchedCategories()).not.toContain('supplements');
  });

  // The avoid list used to be read only inside the branch guarded by
  // `highPerformingCategories.length > 0`, so an analyst run that found
  // something to stay away from but nothing outstanding was ignored entirely.
  it('leaves an avoided category out of a run that named no high performer', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({ avoidCategories: ['supplements'] as never }),
    );

    await runResearcher();

    expect(searchedCategories()).not.toContain('supplements');
  });

  it('still searches the categories the analyst did not flag', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({ avoidCategories: ['supplements'] as never }),
    );

    await runResearcher();

    expect(searchedCategories().length).toBeGreaterThan(0);
  });

  // Signals are a JSON file, so a category name is whatever is written there.
  // `HEALTH_SEARCH_KEYWORDS['constructor']` is a function, which the truthiness
  // guard on the lookup accepts and the spread that follows cannot iterate.
  it('ignores a high-performing category that is an Object.prototype member', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({ highPerformingCategories: ['constructor'] as never }),
    );

    await expect(runResearcher()).resolves.toBeDefined();
  });

  it('ignores an avoided category that is an Object.prototype member', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({ avoidCategories: ['__proto__'] as never }),
    );

    await expect(runResearcher()).resolves.toBeDefined();
  });

  it('searches every real category when the only named one is not real', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({ highPerformingCategories: ['toString'] as never }),
    );

    await runResearcher();

    expect(searchedCategories()).toContain('supplements');
  });

  // Avoiding everything is a signal to re-weight, not an instruction to idle.
  it('falls back to every category when the analyst avoids all of them', async () => {
    mockReadAnalystSignals.mockReturnValue(
      makeSignals({
        avoidCategories: Object.keys(HEALTH_SEARCH_KEYWORDS) as never,
      }),
    );

    await runResearcher();

    expect(mockSearchProducts).toHaveBeenCalled();
  });
});
