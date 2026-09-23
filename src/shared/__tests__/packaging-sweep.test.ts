import { describe, it, expect } from 'vitest';
import { runPackagingSweep } from '../packaging-sweep.js';
import type { ProductStatus, QueuedProduct, VideoQueueItem } from '../types.js';

function product(id: string, overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id,
    productName: `Product ${id}`,
    tiktokShopId: `shop-${id}`,
    soldCount: 0,
    price: '19.99',
    commissionRate: 0.2,
    score: 80,
    status: 'video_ready' as ProductStatus,
    queuedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  } as QueuedProduct;
}

function packaged(id: string): VideoQueueItem {
  return { productId: id, status: 'post_ready' } as VideoQueueItem;
}

const never = (): boolean => false;
const always = (): boolean => true;

describe('runPackagingSweep', () => {
  it('packages every product when nothing goes wrong', () => {
    const result = runPackagingSweep({
      products: [product('a'), product('b'), product('c')],
      isAtLimit: never,
      packageOne: (p) => packaged(p.id),
    });

    expect(result.packagedCount).toBe(3);
  });

  it('reports no skips on a clean run', () => {
    const result = runPackagingSweep({
      products: [product('a'), product('b')],
      isAtLimit: never,
      packageOne: (p) => packaged(p.id),
    });

    expect(result.skipped).toEqual([]);
  });

  it('packages nothing when there is nothing ready', () => {
    const result = runPackagingSweep({
      products: [],
      isAtLimit: never,
      packageOne: () => packaged('unused'),
    });

    expect(result.packagedCount).toBe(0);
  });

  it('does not ask about the limit when there is nothing ready', () => {
    let asked = 0;
    runPackagingSweep({
      products: [],
      isAtLimit: () => {
        asked++;
        return false;
      },
      packageOne: () => packaged('unused'),
    });

    expect(asked).toBe(0);
  });

  // The defect this function exists to fix: run-pipeline.ts used to `break` on
  // any null, so one product with a missing video file stopped packaging for
  // every product behind it in the queue.
  describe('a product that cannot be packaged', () => {
    it('does not stop the products behind it', () => {
      const result = runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: never,
        packageOne: (p) => (p.id === 'a' ? null : packaged(p.id)),
      });

      expect(result.packagedCount).toBe(2);
    });

    it('is reported by name rather than silently dropped', () => {
      const result = runPackagingSweep({
        products: [product('a'), product('b')],
        isAtLimit: never,
        packageOne: (p) => (p.id === 'a' ? null : packaged(p.id)),
      });

      expect(result.skipped).toEqual([{ productId: 'a', productName: 'Product a' }]);
    });

    it('is not mistaken for the run-wide stop', () => {
      const result = runPackagingSweep({
        products: [product('a'), product('b')],
        isAtLimit: never,
        packageOne: () => null,
      });

      expect(result.stoppedAtLimit).toBe(false);
    });

    it('still offers every product to the packager', () => {
      const offered: string[] = [];
      runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: never,
        packageOne: (p) => {
          offered.push(p.id);
          return null;
        },
      });

      expect(offered).toEqual(['a', 'b', 'c']);
    });
  });

  describe('the weekly posting limit', () => {
    it('stops the sweep rather than skipping one product', () => {
      const result = runPackagingSweep({
        products: [product('a'), product('b')],
        isAtLimit: always,
        packageOne: (p) => packaged(p.id),
      });

      expect(result.stoppedAtLimit).toBe(true);
    });

    it('never offers a product to the packager once reached', () => {
      const offered: string[] = [];
      runPackagingSweep({
        products: [product('a'), product('b')],
        isAtLimit: always,
        packageOne: (p) => {
          offered.push(p.id);
          return packaged(p.id);
        },
      });

      expect(offered).toEqual([]);
    });

    it('keeps the products it packaged before reaching the limit', () => {
      let packagedSoFar = 0;
      const result = runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: () => packagedSoFar >= 2,
        packageOne: (p) => {
          packagedSoFar++;
          return packaged(p.id);
        },
      });

      expect(result.packagedCount).toBe(2);
    });

    it('names the products left waiting rather than reporting them as failures', () => {
      let packagedSoFar = 0;
      const result = runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: () => packagedSoFar >= 1,
        packageOne: (p) => {
          packagedSoFar++;
          return packaged(p.id);
        },
      });

      expect(result.held).toEqual([
        { productId: 'b', productName: 'Product b' },
        { productId: 'c', productName: 'Product c' },
      ]);
    });

    it('does not count a held product as skipped', () => {
      const result = runPackagingSweep({
        products: [product('a'), product('b')],
        isAtLimit: always,
        packageOne: (p) => packaged(p.id),
      });

      expect(result.skipped).toEqual([]);
    });

    // The limit is measured against the same weekly window packaging posts
    // into, so a sweep that starts under it can reach it partway through.
    it('is re-checked before each product, not once up front', () => {
      let asked = 0;
      runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: () => {
          asked++;
          return false;
        },
        packageOne: (p) => packaged(p.id),
      });

      expect(asked).toBe(3);
    });
  });

  describe('a skip and the limit in the same run', () => {
    it('reports the skip that happened before the stop', () => {
      let seen = 0;
      const result = runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: () => seen >= 2,
        packageOne: (p) => {
          seen++;
          return p.id === 'a' ? null : packaged(p.id);
        },
      });

      expect(result.skipped).toEqual([{ productId: 'a', productName: 'Product a' }]);
    });

    it('reports the stop alongside the skip', () => {
      let seen = 0;
      const result = runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: () => seen >= 2,
        packageOne: (p) => {
          seen++;
          return p.id === 'a' ? null : packaged(p.id);
        },
      });

      expect(result.stoppedAtLimit).toBe(true);
    });

    it('counts only the product that actually packaged', () => {
      let seen = 0;
      const result = runPackagingSweep({
        products: [product('a'), product('b'), product('c')],
        isAtLimit: () => seen >= 2,
        packageOne: (p) => {
          seen++;
          return p.id === 'a' ? null : packaged(p.id);
        },
      });

      expect(result.packagedCount).toBe(1);
    });
  });
});
