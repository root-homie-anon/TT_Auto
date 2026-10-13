/**
 * @vitest-environment jsdom
 *
 * ProductTable owns the status-badge lookup, the empty guard, and `ScoreBar`'s
 * percentage clamp — none of which live in a lib module.
 *
 * The badge lookup is the reason this file exists. `QueuedProduct.status` is
 * typed plain `string` rather than the pipeline's status union, and
 * `state-reader` reads the queue with `JSON.parse(...) as T` — a cast, not a
 * validator — so any string that reaches `state/queue.json` reaches this
 * lookup. An object literal indexed with a prototype key answers with a truthy
 * function, which a `?? fallback` cannot catch; the Map cannot.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { QueuedProduct } from '@/lib/state-reader';
import { ProductTable } from '@/components/product-table';

function product(overrides: Partial<QueuedProduct> = {}): QueuedProduct {
  return {
    id: 'shop-1',
    productName: 'Magnesium Glycinate 400mg',
    productUrl: 'https://example.invalid/p/1',
    tiktokShopId: 'shop-1',
    category: 'supplements',
    commissionRate: 0.12,
    shopPerformanceScore: 80,
    score: 70,
    scoreBreakdown: {
      salesVelocity: 20,
      shopPerformance: 20,
      videoEngagement: 20,
      assetAvailability: 10,
    },
    researchedAt: '2026-09-20T12:00:00.000Z',
    status: 'queued',
    soldCount: 1234,
    price: '$24.99',
    rating: 4.6,
    reviewCount: 310,
    sellerName: 'WellnessCo',
    imageUrl: 'https://example.invalid/a.jpg',
    ...overrides,
  };
}

/** The badge element for the single rendered product. */
function badge(container: HTMLElement): HTMLElement {
  const el = container.querySelector('span.rounded-full');
  if (!el) throw new Error('no status badge rendered');
  return el as HTMLElement;
}

describe('the empty guard', () => {
  it('tells the operator what to run instead of rendering an empty table', () => {
    render(<ProductTable products={[]} />);

    expect(screen.getByText(/Run the researcher to discover products/)).toBeTruthy();
  });

  it('renders no product rows when the queue is empty', () => {
    const { container } = render(<ProductTable products={[]} />);

    expect(container.querySelector('span.rounded-full')).toBeNull();
  });
});

describe('the status badge', () => {
  it('styles a known status', () => {
    const { container } = render(<ProductTable products={[product({ status: 'posted' })]} />);

    expect(badge(container).className).toContain('bg-green-500/20');
  });

  it('falls back to the neutral badge for an unrecognised status', () => {
    const { container } = render(<ProductTable products={[product({ status: 'wat' })]} />);

    expect(badge(container).className).toContain('bg-gray-700');
  });

  /*
   * The silent half, and the whole point of the Map. With an object literal
   * `statusBadge['constructor']` is `Object`'s constructor — truthy, so `??`
   * does not fire — and the stringified function lands in `className`. The
   * assertion is on the absence of `function`, because that is the artefact a
   * prototype hit leaves behind whichever property it resolves to.
   */
  it.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])(
    'does not resolve the prototype key %s to a style',
    (status) => {
      const { container } = render(<ProductTable products={[product({ status })]} />);

      expect(badge(container).className).not.toContain('function');
    },
  );

  it('uses the neutral badge for a prototype key rather than some other style', () => {
    const { container } = render(<ProductTable products={[product({ status: 'constructor' })]} />);

    expect(badge(container).className).toContain('bg-gray-700');
  });

  it('renders the status with underscores replaced for display', () => {
    const { container } = render(<ProductTable products={[product({ status: 'assets_ready' })]} />);

    expect(badge(container).textContent).toBe('assets ready');
  });
});

describe('the product row', () => {
  it('formats the sold count with thousands separators', () => {
    render(<ProductTable products={[product({ soldCount: 1234 })]} />);

    expect(screen.getByText(/1,234 sold/)).toBeTruthy();
  });

  it('omits the image when the product has no imageUrl', () => {
    const { container } = render(<ProductTable products={[product({ imageUrl: undefined })]} />);

    expect(container.querySelector('img')).toBeNull();
  });

  it('renders one row per product', () => {
    const { container } = render(
      <ProductTable products={[product({ id: 'a' }), product({ id: 'b' })]} />,
    );

    expect(container.querySelectorAll('span.rounded-full').length).toBe(2);
  });
});

describe('ScoreBar', () => {
  /** Rendered bar widths, in breakdown order. */
  function widths(container: HTMLElement): string[] {
    return Array.from(container.querySelectorAll('div.bg-emerald-500\\/70')).map(
      (d) => (d as HTMLElement).style.width,
    );
  }

  it('scales a sub-score to a percentage of the 100 default max', () => {
    const { container } = render(
      <ProductTable
        products={[
          product({
            scoreBreakdown: {
              salesVelocity: 25,
              shopPerformance: 0,
              videoEngagement: 0,
              assetAvailability: 0,
            },
          }),
        ]}
      />,
    );

    expect(widths(container)[0]).toBe('25%');
  });

  // The clamp exists because the breakdown fields are not bounded at their
  // nominal maxima anywhere upstream; without it the inner bar overflows its
  // track.
  it('clamps a sub-score above the max to 100%', () => {
    const { container } = render(
      <ProductTable
        products={[
          product({
            scoreBreakdown: {
              salesVelocity: 250,
              shopPerformance: 0,
              videoEngagement: 0,
              assetAvailability: 0,
            },
          }),
        ]}
      />,
    );

    expect(widths(container)[0]).toBe('100%');
  });

  it('renders one bar per breakdown field', () => {
    const { container } = render(<ProductTable products={[product()]} />);

    expect(widths(container).length).toBe(4);
  });
});
