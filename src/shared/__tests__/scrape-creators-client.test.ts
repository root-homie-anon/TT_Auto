import { describe, it, expect } from 'vitest';

import {
  getSoldCount,
  getRating,
  getReviewCount,
  getImageUrl,
  getDetailImageUrl,
  parseCount,
} from '../scrape-creators-client.js';
import type { SCSearchProduct, SCProductImage } from '../scrape-creators-client.js';

// The API returns null for these nested objects on sparse listings; the extractors
// exist to keep the researcher's scoring path (sales velocity, engagement, asset
// availability) null-safe. Fixtures mirror the shapes scorer.ts / asset-collector
// actually receive.
function makeSearchProduct(overrides: Partial<SCSearchProduct> = {}): SCSearchProduct {
  return {
    product_id: 'test-id-001',
    title: 'Test Health Supplement',
    image: { height: 800, width: 800, uri: 'img/1', url_list: ['https://example.com/a.jpg'] },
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
    seller_info: { seller_id: 'seller-001', shop_name: 'HealthShop', shop_logo: null },
    seo_url: { canonical_url: 'https://tiktokshop.com/product/test' },
    ...overrides,
  };
}

describe('getSoldCount', () => {
  it('returns the sold_count when sold_info is present', () => {
    expect(getSoldCount(makeSearchProduct({ sold_info: { sold_count: 5000 } }))).toBe(5000);
  });

  it('returns 0 when sold_info is null', () => {
    expect(getSoldCount(makeSearchProduct({ sold_info: null }))).toBe(0);
  });

  it('returns 0 for a genuine zero-sales product', () => {
    expect(getSoldCount(makeSearchProduct({ sold_info: { sold_count: 0 } }))).toBe(0);
  });
});

describe('getRating', () => {
  it('returns the score when rate_info is present', () => {
    expect(getRating(makeSearchProduct({ rate_info: { score: 4.5, review_count: 10 } }))).toBe(4.5);
  });

  it('returns 0 when rate_info is null', () => {
    expect(getRating(makeSearchProduct({ rate_info: null }))).toBe(0);
  });
});

describe('getReviewCount', () => {
  it('returns the review_count when rate_info is present', () => {
    expect(
      getReviewCount(makeSearchProduct({ rate_info: { score: 4.5, review_count: 150 } })),
    ).toBe(150);
  });

  it('returns 0 when rate_info is null', () => {
    expect(getReviewCount(makeSearchProduct({ rate_info: null }))).toBe(0);
  });
});

describe('getImageUrl', () => {
  it('returns the first url from the image url_list', () => {
    const product = makeSearchProduct({
      image: { height: 1, width: 1, uri: 'u', url_list: ['first.jpg', 'second.jpg'] },
    });
    expect(getImageUrl(product)).toBe('first.jpg');
  });

  it('returns an empty string when image is null', () => {
    expect(getImageUrl(makeSearchProduct({ image: null }))).toBe('');
  });

  it('returns an empty string when the url_list is empty', () => {
    const product = makeSearchProduct({ image: { height: 1, width: 1, uri: 'u', url_list: [] } });
    expect(getImageUrl(product)).toBe('');
  });
});

describe('getDetailImageUrl', () => {
  it('prefers the first thumb_url_list entry when present', () => {
    const image: SCProductImage = {
      height: 1,
      width: 1,
      thumb_url_list: ['thumb.jpg'],
      url_list: ['full.jpg'],
    };
    expect(getDetailImageUrl(image)).toBe('thumb.jpg');
  });

  it('falls back to url_list when thumb_url_list is absent', () => {
    const image: SCProductImage = { height: 1, width: 1, url_list: ['full.jpg'] };
    expect(getDetailImageUrl(image)).toBe('full.jpg');
  });

  it('falls back to url_list when thumb_url_list is an empty array', () => {
    const image: SCProductImage = {
      height: 1,
      width: 1,
      thumb_url_list: [],
      url_list: ['full.jpg'],
    };
    expect(getDetailImageUrl(image)).toBe('full.jpg');
  });

  it('returns an empty string when neither list is present', () => {
    const image: SCProductImage = { height: 1, width: 1 };
    expect(getDetailImageUrl(image)).toBe('');
  });

  it('returns an empty string when both lists are empty', () => {
    const image: SCProductImage = { height: 1, width: 1, thumb_url_list: [], url_list: [] };
    expect(getDetailImageUrl(image)).toBe('');
  });
});

describe('parseCount', () => {
  it('returns a numeric value unchanged', () => {
    expect(parseCount(1234)).toBe(1234);
  });

  it('preserves a zero number rather than coercing it', () => {
    expect(parseCount(0)).toBe(0);
  });

  it('preserves a fractional number', () => {
    expect(parseCount(12.5)).toBe(12.5);
  });

  it('preserves a negative number', () => {
    expect(parseCount(-5)).toBe(-5);
  });

  it('parses a plain numeric string in base 10', () => {
    expect(parseCount('1200')).toBe(1200);
  });

  it('parses the leading integer of a decimal string', () => {
    expect(parseCount('1234.56')).toBe(1234);
  });

  it('parses the leading digits of a suffixed count string', () => {
    expect(parseCount('1200 plays')).toBe(1200);
  });

  it('tolerates leading whitespace', () => {
    expect(parseCount('  42')).toBe(42);
  });

  it('returns 0 for a non-numeric string', () => {
    expect(parseCount('abc')).toBe(0);
  });

  it('returns 0 for an empty string', () => {
    expect(parseCount('')).toBe(0);
  });

  it('returns 0 for the string "0" via the || fallback', () => {
    expect(parseCount('0')).toBe(0);
  });
});
