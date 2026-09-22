/**
 * @vitest-environment jsdom
 *
 * `lib/signals.ts` is fully covered, but the panel owns one decision the lib
 * does not: whether to show the influences at all. `getActiveInfluences` reads
 * the signals as given and says so in its docblock — the freshness gate lives
 * here. If it inverted, an operator would be told that scoring rules are
 * shaping the queue when the scorer has already fallen back to base weights.
 *
 * The chip and banner copy are also the panel's own — the lib returns a
 * discriminated state, not a string.
 */

import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalystSignals } from '@/lib/state-reader';
import { SignalsPanel } from '@/components/signals-panel';

const NOW = new Date('2026-09-22T12:00:00.000Z');

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

/** Fresh by default: recent, and over the three-video contribution floor. */
function signals(overrides: Partial<AnalystSignals> = {}): AnalystSignals {
  return {
    updatedAt: daysAgo(1),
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

const NOT_INFLUENCING = 'None — signals are not currently influencing scoring.';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SignalsPanel', () => {
  it('explains the absence when no analysis has run', () => {
    render(<SignalsPanel signals={null} />);

    expect(
      screen.getByText(
        'No analyst data yet — signals generate after videos are posted with performance data.',
      ),
    ).toBeDefined();
  });

  // ─── The freshness gate ────────────────────────────────────────────────────

  it('lists a configured rule as active while the signals are fresh', () => {
    render(<SignalsPanel signals={signals({ avoidCategories: ['recovery'] })} />);

    expect(screen.getByText('Avoid Categories')).toBeDefined();
  });

  it('hides the rules once the signals are too old to influence scoring', () => {
    render(
      <SignalsPanel
        signals={signals({ updatedAt: daysAgo(20), avoidCategories: ['recovery'] })}
      />,
    );

    expect(screen.getByText(NOT_INFLUENCING)).toBeDefined();
  });

  it('hides the rules when too few videos contributed to the analysis', () => {
    render(
      <SignalsPanel
        signals={signals({ contributingVideoCount: 2, avoidCategories: ['recovery'] })}
      />,
    );

    expect(screen.getByText(NOT_INFLUENCING)).toBeDefined();
  });

  it('distinguishes fresh signals with no configured rules from stale ones', () => {
    render(<SignalsPanel signals={signals()} />);

    expect(
      screen.getByText('No active adjustments — all products scored on base weights.'),
    ).toBeDefined();
  });

  it('names the boost rule when high-performing categories are set', () => {
    render(<SignalsPanel signals={signals({ highPerformingCategories: ['sleep-wellness'] })} />);

    expect(screen.getByText('High-Perf Boost')).toBeDefined();
  });

  it('names the commission rule when a floor is set', () => {
    render(<SignalsPanel signals={signals({ minCommissionRateThreshold: 0.15 })} />);

    expect(screen.getByText('Commission Floor')).toBeDefined();
  });

  // ─── Freshness chip ────────────────────────────────────────────────────────

  it('marks recent, well-sampled signals as fresh', () => {
    render(<SignalsPanel signals={signals()} />);

    expect(screen.getByRole('status').textContent).toBe('Fresh');
  });

  it('puts the age on the chip when signals have gone stale', () => {
    render(<SignalsPanel signals={signals({ updatedAt: daysAgo(20) })} />);

    expect(screen.getByRole('status').textContent).toBe('Stale · 20d ago');
  });

  it('says outright when no videos contributed', () => {
    render(<SignalsPanel signals={signals({ contributingVideoCount: 0 })} />);

    expect(screen.getByRole('status').textContent).toBe('No contributing videos');
  });

  it('keeps the chip singular for a single contributing video', () => {
    render(<SignalsPanel signals={signals({ contributingVideoCount: 1 })} />);

    expect(screen.getByRole('status').textContent).toBe('Only 1 video');
  });

  it('pluralises the chip for two contributing videos', () => {
    render(<SignalsPanel signals={signals({ contributingVideoCount: 2 })} />);

    expect(screen.getByRole('status').textContent).toBe('Only 2 videos');
  });

  // ─── Stale banner ──────────────────────────────────────────────────────────

  it('warns that an aged analysis has fallen back to base weights', () => {
    render(<SignalsPanel signals={signals({ updatedAt: daysAgo(20) })} />);

    expect(screen.getByRole('alert').textContent).toBe(
      'Signals are 20 days old — exceeds the 14-day freshness window. Scoring is using neutral base weights.',
    );
  });

  it('warns that an undersampled analysis has fallen back to base weights', () => {
    render(<SignalsPanel signals={signals({ contributingVideoCount: 2 })} />);

    expect(screen.getByRole('alert').textContent).toBe(
      'Fewer than 3 contributing videos (2 recorded) — sample too small. Scoring is using neutral base weights.',
    );
  });

  it('raises no banner while the signals are fresh', () => {
    render(<SignalsPanel signals={signals()} />);

    expect(screen.queryByRole('alert')).toBeNull();
  });

  // ─── Last analysis line ────────────────────────────────────────────────────

  it('counts the contributing videos in the last-analysis line', () => {
    render(<SignalsPanel signals={signals({ contributingVideoCount: 5 })} />);

    expect(screen.getByLabelText('Based on 5 videos')).toBeDefined();
  });

  it('keeps the contributing-video count singular at one', () => {
    render(<SignalsPanel signals={signals({ contributingVideoCount: 1 })} />);

    expect(screen.getByLabelText('Based on 1 video')).toBeDefined();
  });

  it('treats a missing contributing-video count as zero', () => {
    render(
      <SignalsPanel
        signals={signals({ contributingVideoCount: undefined as unknown as number })}
      />,
    );

    expect(screen.getByLabelText('Based on 0 videos')).toBeDefined();
  });

  // ─── Category lists ────────────────────────────────────────────────────────

  it('calls an empty high-performing list insufficient data', () => {
    render(<SignalsPanel signals={signals({ highPerformingCategories: [] })} />);

    expect(screen.getByText('Insufficient data')).toBeDefined();
  });

  it('calls an empty avoid list nothing flagged', () => {
    render(<SignalsPanel signals={signals({ avoidCategories: [] })} />);

    expect(screen.getByText('None flagged')).toBeDefined();
  });

  it('lists the high-performing categories as pills', () => {
    render(<SignalsPanel signals={signals({ highPerformingCategories: ['recovery'] })} />);

    expect(screen.getByText('recovery')).toBeDefined();
  });

  it('shows the analyst notes when there are any', () => {
    render(<SignalsPanel signals={signals({ notes: 'Bottom quartile below $0.40' })} />);

    expect(screen.getByText('Bottom quartile below $0.40')).toBeDefined();
  });
});
