import { describe, it, expect, vi } from 'vitest';

// Mock config so scorer doesn't try to read config.json from disk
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
    },
    video: {
      fontPath: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    },
  }),
}));

import { scoreProduct, meetsMinimumCriteria, applySignalAdjustments, isSignalsFresh } from '../scorer.js';
import type { SCSearchProduct, SCProductDetailResponse } from '../../shared/scrape-creators-client.js';
import type { AnalystSignals, QueuedProduct, ProductCategory } from '../../shared/types.js';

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
    rate_info: { score: 4.5, review_count: 150 },
    sold_info: { sold_count: 5000 },
    seller_info: {
      seller_id: 'seller-001',
      shop_name: 'HealthShop',
      shop_logo: null,
    },
    seo_url: { canonical_url: 'https://tiktokshop.com/product/test' },
    ...overrides,
  };
}

function makeDetails(overrides: Partial<SCProductDetailResponse> = {}): SCProductDetailResponse {
  return {
    success: true,
    product_id: 'test-id-001',
    seller_id: 'seller-001',
    seller: { seller_id: 'seller-001', name: 'HealthShop' },
    product_base: {
      title: 'Test Health Supplement 500mg 60 Capsules',
      images: [{ height: 800, width: 800, url_list: ['https://example.com/img1.jpg'] }],
    },
    product_detail_review: {
      product_rating: 4.5,
      review_count: 150,
      review_items: [],
    },
    related_videos: [],
    ...overrides,
  };
}

describe('scoreProduct', () => {
  describe('salesVelocity scoring', () => {
    it('returns score of 100 for salesVelocity when sold_count >= 50000', () => {
      const product = makeSearchProduct({ sold_info: { sold_count: 60000 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.salesVelocity).toBe(100);
    });

    it('returns score of 70 for salesVelocity when sold_count is 5000', () => {
      const product = makeSearchProduct({ sold_info: { sold_count: 5000 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.salesVelocity).toBe(70);
    });

    it('returns score of 15 for salesVelocity when sold_count is 50 (>= 10, < 100)', () => {
      const product = makeSearchProduct({ sold_info: { sold_count: 50 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.salesVelocity).toBe(15);
    });

    it('returns score of 5 for salesVelocity when sold_count is 0', () => {
      const product = makeSearchProduct({ sold_info: { sold_count: 0 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.salesVelocity).toBe(5);
    });

    it('returns score of 5 for salesVelocity when sold_info is null', () => {
      const product = makeSearchProduct({ sold_info: null });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.salesVelocity).toBe(5);
    });
  });

  describe('shopPerformance scoring', () => {
    it('returns 0 shopPerformance when no rating exists', () => {
      const product = makeSearchProduct({ rate_info: null });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.shopPerformance).toBe(0);
    });

    it('returns 0 shopPerformance when review count is 0', () => {
      const product = makeSearchProduct({ rate_info: { score: 4.8, review_count: 0 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.shopPerformance).toBe(0);
    });

    it('returns 100 for rating 5.0 with 150 reviews (no penalty above 100 reviews)', () => {
      const product = makeSearchProduct({ rate_info: { score: 5.0, review_count: 150 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      // 5/5 * 100 = 100; review_count >= 100 means no multiplier is applied
      expect(breakdown.shopPerformance).toBe(100);
    });

    it('penalizes low review count below 10 by 0.6 multiplier', () => {
      const product = makeSearchProduct({ rate_info: { score: 5.0, review_count: 5 } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      // 100 * 0.6 = 60
      expect(breakdown.shopPerformance).toBe(60);
    });

    it('prefers detail rating over search product rating', () => {
      const product = makeSearchProduct({ rate_info: { score: 3.0, review_count: 50 } });
      const details = makeDetails({
        product_detail_review: {
          product_rating: 4.8,
          review_count: 200,
          review_items: [],
        },
      });
      const { breakdown } = scoreProduct({ searchProduct: product, details });
      // detail rating 4.8/5 * 100 = 96; review_count 200 >= 100 so no penalty multiplier
      expect(breakdown.shopPerformance).toBe(96);
    });
  });

  describe('videoEngagement scoring', () => {
    it('returns 0 when no related_videos in details', () => {
      const product = makeSearchProduct();
      const details = makeDetails({ related_videos: [] });
      const { breakdown } = scoreProduct({ searchProduct: product, details });
      expect(breakdown.videoEngagement).toBe(0);
    });

    it('returns 0 when details is null', () => {
      const product = makeSearchProduct();
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.videoEngagement).toBe(0);
    });

    it('scores high for videos with >= 1M plays and >= 10% engagement', () => {
      const product = makeSearchProduct();
      const details = makeDetails({
        related_videos: [
          { item_id: 'v1', play_count: 2000000, like_count: 300000, duration: 30, title: 'test', cover_image_url: '', author_id: 'a1' },
        ],
      });
      const { breakdown } = scoreProduct({ searchProduct: product, details });
      // playScore=100, engRate=0.15>=0.10 -> engScore=100; combined=100*0.6+100*0.4=100
      expect(breakdown.videoEngagement).toBe(100);
    });

    it('handles string play/like counts correctly', () => {
      const product = makeSearchProduct();
      const details = makeDetails({
        related_videos: [
          { item_id: 'v1', play_count: '500000', like_count: '25000', duration: 30, title: 'test', cover_image_url: '', author_id: 'a1' },
        ],
      });
      const { breakdown } = scoreProduct({ searchProduct: product, details });
      // playScore=85, engRate=0.05 -> engScore=75; 85*0.6+75*0.4=51+30=81
      expect(breakdown.videoEngagement).toBe(81);
    });
  });

  describe('assetAvailability scoring', () => {
    it('returns 30 when details is null', () => {
      const product = makeSearchProduct();
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.assetAvailability).toBe(30);
    });

    it('returns 50 for 5+ images with no video', () => {
      const imgs = Array.from({ length: 5 }, (_, i) => ({ height: 800, width: 800, url_list: [`https://ex.com/${i}.jpg`] }));
      const details = makeDetails({ product_base: { title: 'Test', images: imgs } });
      const { breakdown } = scoreProduct({ searchProduct: makeSearchProduct(), details });
      expect(breakdown.assetAvailability).toBe(50);
    });

    it('scores 100 for 5+ images, product video, and related videos', () => {
      const imgs = Array.from({ length: 5 }, (_, i) => ({ height: 800, width: 800, url_list: [`https://ex.com/${i}.jpg`] }));
      const details = makeDetails({
        product_base: {
          title: 'Test',
          images: imgs,
          desc_video: { video_infos: [{ main_url: 'https://example.com/vid.mp4' }] },
        },
        related_videos: [
          { item_id: 'v1', play_count: 100, like_count: 10, duration: 15, title: 't', cover_image_url: '', author_id: 'a' },
        ],
      });
      const { breakdown } = scoreProduct({ searchProduct: makeSearchProduct(), details });
      // 50 + 30 + 20 = 100
      expect(breakdown.assetAvailability).toBe(100);
    });
  });

  describe('composite score calculation', () => {
    it('applies correct weights to breakdown values', () => {
      const product = makeSearchProduct({ sold_info: { sold_count: 10000 }, rate_info: null });
      const details = makeDetails({ product_detail_review: undefined, related_videos: [] });
      const { score, breakdown } = scoreProduct({ searchProduct: product, details });

      // Manually verify: salesVelocity=80, shopPerf=0, videoEng=0, assetAvail=50 (5 images? no — details has 1 image)
      // assetAvail: 1 image = 20 score, no video = 0 + 0 => 20
      const expected = Math.round(
        breakdown.salesVelocity * 0.35 +
        breakdown.shopPerformance * 0.30 +
        breakdown.videoEngagement * 0.20 +
        breakdown.assetAvailability * 0.15,
      );
      expect(score).toBe(expected);
    });
  });
});

// ---------------------------------------------------------------------------
// Factories for signal-adjustment tests
// ---------------------------------------------------------------------------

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

function makeQueuedProduct(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'prod-001',
    productName: 'Test Product',
    productUrl: 'https://tiktok.com/shop/pdp/test',
    tiktokShopId: 'test-001',
    category: 'general-health' as ProductCategory,
    commissionRate: null,
    shopPerformanceScore: 90,
    score: 72,
    scoreBreakdown: { salesVelocity: 70, shopPerformance: 80, videoEngagement: 50, assetAvailability: 60 },
    researchedAt: new Date().toISOString(),
    status: 'queued',
    soldCount: 5000,
    price: '$19.99',
    rating: 4.5,
    reviewCount: 150,
    sellerName: 'TestShop',
    imageUrl: 'https://example.com/img.jpg',
    ...overrides,
  };
}

describe('applySignalAdjustments', () => {
  // -----------------------------------------------------------------------
  // Null / undefined signals — must fall through
  // -----------------------------------------------------------------------
  it('returns baseScore unchanged when signals is null', () => {
    const product = makeQueuedProduct({ category: 'recovery' });
    expect(applySignalAdjustments(72, product, null)).toBe(72);
  });

  it('returns baseScore unchanged when signals is undefined', () => {
    const product = makeQueuedProduct({ category: 'recovery' });
    expect(applySignalAdjustments(72, product, undefined)).toBe(72);
  });

  // -----------------------------------------------------------------------
  // Stale signals — older than 14 days
  // -----------------------------------------------------------------------
  it('returns baseScore unchanged when updatedAt is > 14 days ago', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    const signals = makeSignals({ updatedAt: fifteenDaysAgo, contributingVideoCount: 10 });
    const product = makeQueuedProduct({ category: 'recovery' });
    expect(applySignalAdjustments(72, product, signals)).toBe(72);
  });

  it('isSignalsFresh returns false for signals > 14 days old', () => {
    const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    const signals = makeSignals({ updatedAt: fifteenDaysAgo, contributingVideoCount: 10 });
    expect(isSignalsFresh(signals)).toBe(false);
  });

  // -----------------------------------------------------------------------
  // Insufficient sample — contributingVideoCount < 3
  // -----------------------------------------------------------------------
  it('returns baseScore unchanged when contributingVideoCount < 3 (even if fresh)', () => {
    const signals = makeSignals({ updatedAt: new Date().toISOString(), contributingVideoCount: 2 });
    const product = makeQueuedProduct({ category: 'recovery' });
    expect(applySignalAdjustments(72, product, signals)).toBe(72);
  });

  it('isSignalsFresh returns false when contributingVideoCount is 0', () => {
    const signals = makeSignals({ contributingVideoCount: 0 });
    expect(isSignalsFresh(signals)).toBe(false);
  });

  // -----------------------------------------------------------------------
  // Category boost — +10 flat, clamped at 100
  // -----------------------------------------------------------------------
  it('adds +10 when product.category is in highPerformingCategories (base 72 → 82)', () => {
    const signals = makeSignals({ highPerformingCategories: ['recovery'] });
    const product = makeQueuedProduct({ category: 'recovery' });
    expect(applySignalAdjustments(72, product, signals)).toBe(82);
  });

  it('clamps boost at 100 — base 95 + 10 → 100, not 105', () => {
    const signals = makeSignals({ highPerformingCategories: ['recovery'] });
    const product = makeQueuedProduct({ category: 'recovery' });
    expect(applySignalAdjustments(95, product, signals)).toBe(100);
  });

  it('does not boost when category is not in highPerformingCategories', () => {
    const signals = makeSignals({ highPerformingCategories: ['recovery'] });
    const product = makeQueuedProduct({ category: 'supplements' });
    expect(applySignalAdjustments(72, product, signals)).toBe(72);
  });

  // -----------------------------------------------------------------------
  // Category penalty — cap at 50
  // -----------------------------------------------------------------------
  it('caps score at 50 when product.category is in avoidCategories (base 88 → 50)', () => {
    const signals = makeSignals({ avoidCategories: ['supplements'] });
    const product = makeQueuedProduct({ category: 'supplements' });
    expect(applySignalAdjustments(88, product, signals)).toBe(50);
  });

  it('leaves score unchanged when base is already <= 50 and category is in avoidCategories', () => {
    const signals = makeSignals({ avoidCategories: ['supplements'] });
    const product = makeQueuedProduct({ category: 'supplements' });
    expect(applySignalAdjustments(40, product, signals)).toBe(40);
  });

  // -----------------------------------------------------------------------
  // Commission floor — gate returning 0
  // -----------------------------------------------------------------------
  it('returns 0 when commissionRate is below minCommissionRateThreshold', () => {
    const signals = makeSignals({ minCommissionRateThreshold: 0.15 });
    const product = makeQueuedProduct({ commissionRate: 0.08 });
    expect(applySignalAdjustments(70, product, signals)).toBe(0);
  });

  it('does NOT filter when commissionRate equals threshold (at-boundary pass)', () => {
    const signals = makeSignals({ minCommissionRateThreshold: 0.15 });
    const product = makeQueuedProduct({ commissionRate: 0.15 });
    // 0.15 is NOT < 0.15 → gate does not fire → base score returned
    expect(applySignalAdjustments(70, product, signals)).toBe(70);
  });

  it('does NOT filter when commissionRate is above threshold', () => {
    const signals = makeSignals({ minCommissionRateThreshold: 0.15 });
    const product = makeQueuedProduct({ commissionRate: 0.20 });
    expect(applySignalAdjustments(70, product, signals)).toBe(70);
  });

  it('skips commission floor when product.commissionRate is null (no false filter on missing data)', () => {
    // null commissionRate + in highPerformingCategories → should boost, not filter
    const signals = makeSignals({
      minCommissionRateThreshold: 0.15,
      highPerformingCategories: ['recovery'],
    });
    const product = makeQueuedProduct({ commissionRate: null, category: 'recovery' });
    expect(applySignalAdjustments(70, product, signals)).toBe(80);
  });

  it('skips commission floor when threshold is 0 (analyst default)', () => {
    const signals = makeSignals({ minCommissionRateThreshold: 0 });
    const product = makeQueuedProduct({ commissionRate: 0.01 });
    expect(applySignalAdjustments(70, product, signals)).toBe(70);
  });

  // -----------------------------------------------------------------------
  // Disjoint sets — avoid-category takes precedence, boost is not applied
  // -----------------------------------------------------------------------
  it('applies penalty cap and skips boost when product is in both lists (defensive)', () => {
    // By analyst construction these sets are disjoint, but this locks in
    // the documented rule order: penalty (§4.2) runs before boost (§4.3).
    const signals = makeSignals({
      avoidCategories: ['recovery'],
      highPerformingCategories: ['recovery'],
    });
    const product = makeQueuedProduct({ category: 'recovery' });
    // Penalty caps at 50; boost is skipped (early return after penalty)
    expect(applySignalAdjustments(88, product, signals)).toBe(50);
  });

  // -----------------------------------------------------------------------
  // No mutation of frozen inputs
  // -----------------------------------------------------------------------
  it('does not throw when signals and product are frozen (no mutation)', () => {
    const signals = Object.freeze(makeSignals({ highPerformingCategories: ['recovery'] }));
    const product = Object.freeze(makeQueuedProduct({ category: 'recovery' }));
    expect(() => applySignalAdjustments(72, product as QueuedProduct, signals as AnalystSignals)).not.toThrow();
    expect(applySignalAdjustments(72, product as QueuedProduct, signals as AnalystSignals)).toBe(82);
  });
});

describe('meetsMinimumCriteria', () => {
  it('returns true when score and shopPerformance both meet thresholds', () => {
    // pilotProgramActive=true, minShopPerf=80, minScore=65
    expect(meetsMinimumCriteria(85, 70)).toBe(true);
  });

  it('returns false when score is below minScoreToQueue', () => {
    expect(meetsMinimumCriteria(90, 60)).toBe(false);
  });

  it('returns false when shopPerformanceScore is below 80 in pilot mode', () => {
    expect(meetsMinimumCriteria(75, 70)).toBe(false);
  });

  it('returns false when both score and shopPerformance are below thresholds', () => {
    expect(meetsMinimumCriteria(50, 40)).toBe(false);
  });

  it('returns true at exact threshold boundaries', () => {
    // shopPerf=80, score=65 => exactly on the line
    expect(meetsMinimumCriteria(80, 65)).toBe(true);
  });

  it('returns false when shopPerformance is exactly 79 (one below threshold)', () => {
    expect(meetsMinimumCriteria(79, 70)).toBe(false);
  });
});

/**
 * `scorer.ts` was the measured branch floor in this repo (75.5%, 80/106 —
 * instrumented, not grepped). The uncovered region was not scattered: it was
 * almost every rung of the four threshold ladders plus the freshness gate, and
 * a real defect was living in the gate.
 */
describe('isSignalsFresh — freshness gate', () => {
  it('trusts signals updated just now', () => {
    expect(isSignalsFresh(makeSignals())).toBe(true);
  });

  it('rejects null signals', () => {
    expect(isSignalsFresh(null)).toBe(false);
  });

  it('rejects undefined signals', () => {
    expect(isSignalsFresh(undefined)).toBe(false);
  });

  it('rejects signals older than the 14-day staleness window', () => {
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    expect(isSignalsFresh(makeSignals({ updatedAt: old }))).toBe(false);
  });

  it('rejects signals exactly at the staleness boundary', () => {
    const at = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    expect(isSignalsFresh(makeSignals({ updatedAt: at }))).toBe(false);
  });

  it('trusts signals just inside the staleness boundary', () => {
    const inside = new Date(Date.now() - (14 * 24 * 60 * 60 * 1000 - 60_000)).toISOString();
    expect(isSignalsFresh(makeSignals({ updatedAt: inside }))).toBe(true);
  });

  it('rejects signals with fewer than 3 contributing videos', () => {
    expect(isSignalsFresh(makeSignals({ contributingVideoCount: 2 }))).toBe(false);
  });

  it('trusts signals at exactly 3 contributing videos', () => {
    expect(isSignalsFresh(makeSignals({ contributingVideoCount: 3 }))).toBe(true);
  });

  // `updatedAt` is read straight off analyst-signals.json with no validation.
  // `new Date('garbage').getTime()` is NaN, and `NaN >= STALENESS_MS` is false,
  // so the staleness check used to pass these through as FRESH.
  it('rejects signals whose updatedAt cannot be parsed', () => {
    expect(isSignalsFresh(makeSignals({ updatedAt: 'not-a-date' }))).toBe(false);
  });

  it('rejects signals whose updatedAt is an empty string', () => {
    expect(isSignalsFresh(makeSignals({ updatedAt: '' }))).toBe(false);
  });

  // The likeliest real shape: an older-format file that has no `updatedAt` at
  // all. The caller already defends individual fields against exactly this.
  it('rejects signals with no updatedAt field at all', () => {
    expect(
      isSignalsFresh(makeSignals({ updatedAt: undefined as unknown as string })),
    ).toBe(false);
  });

  // An unparseable date must not be rescued by a healthy video count — the two
  // conditions are independent and the gate needs both.
  it('rejects an unparseable updatedAt even with a healthy contributing count', () => {
    expect(
      isSignalsFresh(makeSignals({ updatedAt: 'garbage', contributingVideoCount: 99 })),
    ).toBe(false);
  });
});

describe('applySignalAdjustments — with an unparseable updatedAt', () => {
  // The gate is shared: scoring reads it here, and the script prompt reads it in
  // scriptwriter/prompt-builder.ts. Both trusted corrupt signals before the fix.
  it('leaves the base score untouched rather than applying a category cap', () => {
    const signals = makeSignals({
      updatedAt: 'not-a-date',
      avoidCategories: ['health' as ProductCategory],
    });
    const product = makeQueuedProduct({ category: 'health' as ProductCategory });

    expect(applySignalAdjustments(90, product, signals)).toBe(90);
  });

  it('leaves the base score untouched rather than applying a commission floor', () => {
    const signals = makeSignals({ updatedAt: '', minCommissionRateThreshold: 0.5 });
    const product = makeQueuedProduct({ commissionRate: 0.01 });

    expect(applySignalAdjustments(80, product, signals)).toBe(80);
  });

  it('leaves the base score untouched rather than applying a category boost', () => {
    const signals = makeSignals({
      updatedAt: 'garbage',
      highPerformingCategories: ['health' as ProductCategory],
    });
    const product = makeQueuedProduct({ category: 'health' as ProductCategory });

    expect(applySignalAdjustments(70, product, signals)).toBe(70);
  });
});

describe('scoreProduct — threshold ladders', () => {
  const velocity: Array<[number, number]> = [
    [50_000, 100],
    [20_000, 90],
    [10_000, 80],
    [5_000, 70],
    [2_000, 60],
    [1_000, 50],
    [500, 40],
    [100, 25],
    [10, 15],
    [0, 5],
  ];

  it.each(velocity)('scores sold_count %i as velocity %i', (sold, expected) => {
    const product = makeSearchProduct({ sold_info: { sold_count: sold } });
    const { breakdown } = scoreProduct({ searchProduct: product, details: null });
    expect(breakdown.salesVelocity).toBe(expected);
  });

  // Review count is a confidence multiplier on the rating, so each tier has to
  // be pinned separately — a 5.0 rating with 4 reviews is not a 100.
  const confidence: Array<[number, number]> = [
    [5, 60],
    [25, 80],
    [75, 90],
    [150, 100],
  ];

  it.each(confidence)(
    'scales a perfect rating with %i reviews to %i',
    (reviewCount, expected) => {
      const product = makeSearchProduct({ rate_info: { score: 5, review_count: reviewCount } });
      const { breakdown } = scoreProduct({ searchProduct: product, details: null });
      expect(breakdown.shopPerformance).toBe(expected);
    },
  );

  it('scores shop performance 0 when there is a rating but no reviews', () => {
    const product = makeSearchProduct({ rate_info: { score: 4.8, review_count: 0 } });
    const { breakdown } = scoreProduct({ searchProduct: product, details: null });
    expect(breakdown.shopPerformance).toBe(0);
  });

  it('scores shop performance 0 when there are reviews but no rating', () => {
    const product = makeSearchProduct({ rate_info: { score: 0, review_count: 500 } });
    const { breakdown } = scoreProduct({ searchProduct: product, details: null });
    expect(breakdown.shopPerformance).toBe(0);
  });

  it('prefers the detail rating over the search rating', () => {
    const product = makeSearchProduct({ rate_info: { score: 1, review_count: 500 } });
    const details = makeDetails({
      product_detail_review: { product_rating: 5, review_count: 500, review_items: [] },
    });
    const { breakdown } = scoreProduct({ searchProduct: product, details });
    expect(breakdown.shopPerformance).toBe(100);
  });
});

describe('scoreProduct — asset availability', () => {
  function withImages(n: number): SCProductDetailResponse {
    return makeDetails({
      product_base: {
        title: 'Test',
        images: Array.from({ length: n }, () => ({
          height: 800,
          width: 800,
          url_list: ['https://example.com/i.jpg'],
        })),
      },
    });
  }

  const tiers: Array<[number, number]> = [
    [0, 0],
    [1, 20],
    [3, 40],
    [5, 50],
    [9, 50],
  ];

  it.each(tiers)('scores %i images as %i', (imageCount, expected) => {
    const { breakdown } = scoreProduct({
      searchProduct: makeSearchProduct(),
      details: withImages(imageCount),
    });
    expect(breakdown.assetAvailability).toBe(expected);
  });

  it('adds 20 for the presence of related videos', () => {
    const details = withImages(5);
    details.related_videos = [{ play_count: '1000', like_count: '10' } as never];
    const { breakdown } = scoreProduct({ searchProduct: makeSearchProduct(), details });
    expect(breakdown.assetAvailability).toBe(70);
  });

  // Absent details score 30 — higher than details that confirm zero assets.
  // Pinned because it is a deliberate benefit-of-the-doubt, easy to "fix" by
  // accident into a 0 and change which products get queued.
  it('scores 30 when details are absent entirely', () => {
    const { breakdown } = scoreProduct({ searchProduct: makeSearchProduct(), details: null });
    expect(breakdown.assetAvailability).toBe(30);
  });
});

describe('scoreProduct — video engagement', () => {
  function withVideos(plays: number, likes: number): SCProductDetailResponse {
    return makeDetails({
      related_videos: [
        { play_count: String(plays), like_count: String(likes) } as never,
      ],
    });
  }

  it('scores 0 when there are no related videos', () => {
    const { breakdown } = scoreProduct({
      searchProduct: makeSearchProduct(),
      details: makeDetails({ related_videos: [] }),
    });
    expect(breakdown.videoEngagement).toBe(0);
  });

  // playScore ladder at 60% weight, engagement ladder at 40%.
  const plays: Array<[number, number]> = [
    [1_000_000, 100],
    [500_000, 85],
    [100_000, 70],
    [50_000, 55],
    [10_000, 40],
    [1_000, 25],
    [100, 10],
  ];

  it.each(plays)('weights %i average plays as play-score %i', (play, playScore) => {
    // 10% engagement rate pins the engagement half at 100, isolating the ladder.
    const { breakdown } = scoreProduct({
      searchProduct: makeSearchProduct(),
      details: withVideos(play, Math.round(play * 0.1)),
    });
    expect(breakdown.videoEngagement).toBe(Math.round(playScore * 0.6 + 100 * 0.4));
  });

  const engagement: Array<[number, number]> = [
    [0.10, 100],
    [0.05, 75],
    [0.03, 50],
    [0.01, 30],
    [0.001, 10],
  ];

  it.each(engagement)('weights a %f engagement rate as %i', (rate, engScore) => {
    const play = 1_000_000;
    const { breakdown } = scoreProduct({
      searchProduct: makeSearchProduct(),
      details: withVideos(play, Math.round(play * rate)),
    });
    expect(breakdown.videoEngagement).toBe(Math.round(100 * 0.6 + engScore * 0.4));
  });

  it('treats zero plays as zero engagement rather than dividing by zero', () => {
    const { breakdown } = scoreProduct({
      searchProduct: makeSearchProduct(),
      details: withVideos(0, 50),
    });
    expect(breakdown.videoEngagement).toBe(Math.round(10 * 0.6 + 10 * 0.4));
  });
});
