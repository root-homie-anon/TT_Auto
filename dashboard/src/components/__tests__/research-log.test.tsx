/**
 * @vitest-environment jsdom
 *
 * ResearchLog divides by `entries.length` to average the score, so its empty
 * guard is the only thing standing between the operator and a NaN. It also
 * owns the accepted/rejected split and the newest-first ordering — neither
 * lives in a lib module.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ResearchLogEntry } from '@/lib/state-reader';
import { ResearchLog } from '@/components/research-log';

function entry(overrides: Partial<ResearchLogEntry> = {}): ResearchLogEntry {
  return {
    productName: 'Magnesium Glycinate 400mg',
    tiktokShopId: 'shop-1',
    score: 70,
    scoreBreakdown: {
      salesVelocity: 20,
      shopPerformance: 20,
      videoEngagement: 20,
      assetAvailability: 10,
    },
    accepted: true,
    researchedAt: '2026-09-20T12:00:00.000Z',
    ...overrides,
  };
}

/** Product names in render order. */
function renderedNames(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('p.text-sm.text-gray-300')).map(
    (p) => p.textContent!,
  );
}

describe('ResearchLog', () => {
  it('says there is no history when no products have been researched', () => {
    render(<ResearchLog entries={[]} />);

    expect(
      screen.getByText('No research history. Run the researcher to start discovering products.'),
    ).toBeDefined();
  });

  it('counts the accepted entries', () => {
    render(
      <ResearchLog
        entries={[
          entry({ accepted: true }),
          entry({ accepted: true, tiktokShopId: 'shop-2' }),
          entry({ accepted: false, tiktokShopId: 'shop-3' }),
        ]}
      />,
    );

    expect(screen.getByText('2 accepted')).toBeDefined();
  });

  it('counts the rejected entries', () => {
    render(
      <ResearchLog
        entries={[
          entry({ accepted: true }),
          entry({ accepted: false, tiktokShopId: 'shop-2' }),
          entry({ accepted: false, tiktokShopId: 'shop-3' }),
        ]}
      />,
    );

    expect(screen.getByText('2 rejected')).toBeDefined();
  });

  it('averages the scores across every entry', () => {
    render(
      <ResearchLog
        entries={[
          entry({ score: 60 }),
          entry({ score: 70, tiktokShopId: 'shop-2' }),
          entry({ score: 80, tiktokShopId: 'shop-3' }),
        ]}
      />,
    );

    expect(screen.getByText('avg score: 70')).toBeDefined();
  });

  it('rounds a fractional average to the nearest whole score', () => {
    render(
      <ResearchLog
        entries={[entry({ score: 70 }), entry({ score: 71, tiktokShopId: 'shop-2' })]}
      />,
    );

    expect(screen.getByText('avg score: 71')).toBeDefined();
  });

  it('reports the lone entry score as the average for a single entry', () => {
    render(<ResearchLog entries={[entry({ score: 83 })]} />);

    expect(screen.getByText('avg score: 83')).toBeDefined();
  });

  it('lists the most recently researched product first', () => {
    const { container } = render(
      <ResearchLog
        entries={[
          entry({ productName: 'Older', tiktokShopId: 'shop-1' }),
          entry({ productName: 'Newer', tiktokShopId: 'shop-2' }),
        ]}
      />,
    );

    expect(renderedNames(container)).toEqual(['Newer', 'Older']);
  });

  it('shows why a rejected product was skipped', () => {
    render(
      <ResearchLog
        entries={[entry({ accepted: false, rejectReason: 'Score below threshold' })]}
      />,
    );

    expect(screen.getByText('Score below threshold')).toBeDefined();
  });

  it('shows no reason line for an entry that carries none', () => {
    const { container } = render(<ResearchLog entries={[entry({ accepted: false })]} />);

    expect(container.querySelector('.overflow-y-auto span.text-rose-400')).toBeNull();
  });
});
