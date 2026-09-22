/**
 * @vitest-environment jsdom
 *
 * PerformanceTable is the only place engagement rate and CTR are computed
 * anywhere in the repo — there is no lib module behind it — and both divide by
 * a view count that is zero for every video the moment it is posted.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PostedVideo } from '@/lib/state-reader';
import { PerformanceTable } from '@/components/performance-table';

function video(
  perf: Partial<PostedVideo['performance']> = {},
  overrides: Partial<PostedVideo> = {},
): PostedVideo {
  return {
    productId: 'prod-1',
    productName: 'Magnesium Glycinate 400mg',
    postedAt: '2026-09-20T12:00:00.000Z',
    tiktokVideoUrl: 'https://tiktok.com/@hiw/video/1',
    caption: 'caption',
    performance: {
      views: 1000,
      likes: 40,
      comments: 10,
      shares: 10,
      clicks: 15,
      conversions: 2,
      commissionEarned: 1.5,
      ...perf,
    },
    ...overrides,
  };
}

/** The totals row, cell by cell: label, views, likes, comments, shares, clicks, conversions, revenue. */
function footerCells(container: HTMLElement): string[] {
  return Array.from(container.querySelector('tfoot tr')!.children).map(
    (cell) => cell.textContent!,
  );
}

describe('PerformanceTable', () => {
  it('says nothing has been posted when the list is empty', () => {
    render(<PerformanceTable posted={[]} />);

    expect(screen.getByText('No posted videos yet.')).toBeDefined();
  });

  // ─── Header totals ─────────────────────────────────────────────────────────

  it('groups thousands in the header view total', () => {
    render(
      <PerformanceTable
        posted={[video({ views: 1_200_000 }), video({ views: 34_567 }, { productId: 'p2' })]}
      />,
    );

    expect(screen.getByText('1,234,567 views')).toBeDefined();
  });

  it('shows the header revenue total to the cent', () => {
    render(
      <PerformanceTable
        posted={[
          video({ commissionEarned: 1.5 }),
          video({ commissionEarned: 2.25 }, { productId: 'p2' }),
        ]}
      />,
    );

    expect(screen.getByText('$3.75 earned')).toBeDefined();
  });

  // ─── Per-row rates ─────────────────────────────────────────────────────────

  it('reports engagement as likes, comments and shares over views', () => {
    render(
      <PerformanceTable
        posted={[video({ views: 1000, likes: 40, comments: 10, shares: 10 })]}
      />,
    );

    expect(screen.getByText('Eng: 6.0%')).toBeDefined();
  });

  it('reports click-through as clicks over views', () => {
    render(<PerformanceTable posted={[video({ views: 1000, clicks: 15 })]} />);

    expect(screen.getByText('CTR: 1.50%')).toBeDefined();
  });

  it('reports zero engagement rather than NaN for a video with no views', () => {
    render(
      <PerformanceTable posted={[video({ views: 0, likes: 5, comments: 1, shares: 1 })]} />,
    );

    expect(screen.getByText('Eng: 0.0%')).toBeDefined();
  });

  it('reports zero click-through rather than NaN for a video with no views', () => {
    render(<PerformanceTable posted={[video({ views: 0, clicks: 3 })]} />);

    expect(screen.getByText('CTR: 0.00%')).toBeDefined();
  });

  // ─── Totals row ────────────────────────────────────────────────────────────

  it('sums views across every posted video', () => {
    const { container } = render(
      <PerformanceTable
        posted={[video({ views: 1500 }), video({ views: 2500 }, { productId: 'p2' })]}
      />,
    );

    expect(footerCells(container)[1]).toBe('4,000');
  });

  it('sums likes across every posted video', () => {
    const { container } = render(
      <PerformanceTable
        posted={[video({ likes: 40 }), video({ likes: 60 }, { productId: 'p2' })]}
      />,
    );

    expect(footerCells(container)[2]).toBe('100');
  });

  it('sums conversions across every posted video', () => {
    const { container } = render(
      <PerformanceTable
        posted={[video({ conversions: 2 }), video({ conversions: 5 }, { productId: 'p2' })]}
      />,
    );

    expect(footerCells(container)[6]).toBe('7');
  });

  it('sums revenue across every posted video to the cent', () => {
    const { container } = render(
      <PerformanceTable
        posted={[
          video({ commissionEarned: 10.1 }),
          video({ commissionEarned: 0.4 }, { productId: 'p2' }),
        ]}
      />,
    );

    expect(footerCells(container)[7]).toBe('$10.50');
  });

  it('counts the posted videos in the totals label', () => {
    const { container } = render(
      <PerformanceTable posted={[video(), video({}, { productId: 'p2' })]} />,
    );

    expect(footerCells(container)[0]).toBe('Totals (2 videos)');
  });
});
