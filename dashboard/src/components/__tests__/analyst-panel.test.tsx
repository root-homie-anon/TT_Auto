/**
 * @vitest-environment jsdom
 *
 * AnalystPanel has three independent empty states — no signals at all, no high
 * performers, no avoid list — and they say different things on purpose: "no
 * data yet" is a pipeline that has not run long enough, "Insufficient data" is
 * a pipeline that ran and could not conclude, and "None flagged" is a positive
 * result. Collapsing any two of them would tell the operator the wrong story,
 * and nothing but this component distinguishes them.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AnalystSignals } from '@/lib/state-reader';
import { AnalystPanel } from '@/components/analyst-panel';

function signals(overrides: Partial<AnalystSignals> = {}): AnalystSignals {
  return {
    updatedAt: '2026-09-20T12:00:00.000Z',
    highPerformingCategories: ['supplements'],
    avoidCategories: ['electronics'],
    winningFormats: [],
    winningHookPatterns: [],
    minCommissionRateThreshold: 0,
    contributingVideoCount: 3,
    notes: '',
    ...overrides,
  };
}

/** Category chips in render order. */
function chips(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('span.rounded-full')).map((s) => s.textContent!);
}

describe('no signals at all', () => {
  it('explains that signals arrive after posting rather than showing an empty panel', () => {
    render(<AnalystPanel signals={null} />);

    expect(screen.getByText(/No analyst data yet/)).toBeTruthy();
  });

  it('renders no category chips', () => {
    const { container } = render(<AnalystPanel signals={null} />);

    expect(chips(container)).toEqual([]);
  });

  it('still renders the heading so the panel keeps its place in the layout', () => {
    render(<AnalystPanel signals={null} />);

    expect(screen.getByText('Analyst Signals')).toBeTruthy();
  });
});

describe('high performing categories', () => {
  it('renders one chip per category', () => {
    const { container } = render(
      <AnalystPanel
        signals={signals({ highPerformingCategories: ['a', 'b'], avoidCategories: [] })}
      />,
    );

    expect(chips(container)).toEqual(['a', 'b']);
  });

  // Distinct from "None flagged": the analyst ran and could not conclude.
  it('says Insufficient data when the list is empty', () => {
    render(<AnalystPanel signals={signals({ highPerformingCategories: [] })} />);

    expect(screen.getByText('Insufficient data')).toBeTruthy();
  });
});

describe('avoid categories', () => {
  it('renders one chip per category', () => {
    const { container } = render(
      <AnalystPanel
        signals={signals({ highPerformingCategories: [], avoidCategories: ['x', 'y'] })}
      />,
    );

    expect(chips(container)).toEqual(['x', 'y']);
  });

  // Distinct from "Insufficient data": nothing is wrong, so the wording is not
  // an absence of information but a clean result.
  it('says None flagged when the list is empty', () => {
    render(<AnalystPanel signals={signals({ avoidCategories: [] })} />);

    expect(screen.getByText('None flagged')).toBeTruthy();
  });
});

describe('notes', () => {
  it('renders notes when present', () => {
    render(<AnalystPanel signals={signals({ notes: 'watch Q4 seasonality' })} />);

    expect(screen.getByText('watch Q4 seasonality')).toBeTruthy();
  });

  // `notes` is a required `string`, so the empty string is the only falsy value
  // the type allows. The alternative — an empty grey box — is what a
  // truthiness bug here would look like.
  it('omits the notes block for an empty string', () => {
    const { container } = render(<AnalystPanel signals={signals({ notes: '' })} />);

    expect(container.querySelector('div.bg-gray-800\\/50')).toBeNull();
  });

  /*
   * Not type-reachable but runtime-reachable: `state-reader` reads signals with
   * `JSON.parse(...) as T`, so a `signals.json` written before `notes` existed
   * delivers `undefined` to a field typed as required. The cast is the point of
   * the test, not an oversight.
   */
  it('omits the notes block when the field is absent from the JSON', () => {
    const withoutNotes = { ...signals(), notes: undefined } as unknown as AnalystSignals;

    const { container } = render(<AnalystPanel signals={withoutNotes} />);

    expect(container.querySelector('div.bg-gray-800\\/50')).toBeNull();
  });
});
